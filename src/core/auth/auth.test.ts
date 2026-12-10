import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ShreyXDatabase } from '../db';
import { DeviceManager } from '../device/deviceManager';
import { AuthError, AuthService } from './authService';

function createAuthFixture() {
  const db = new ShreyXDatabase(':memory:');
  const device = new DeviceManager({ memoryOnly: true, osUserProfile: 'dev-user' });
  const auth = new AuthService(db.getRawDb(), device);
  return { db, device, auth };
}

describe('Phase 1 — ShreyX Account Authentication', () => {
  it('completes signup, rejects unverified login, rejects invalid verification code, and verifies email cleanly', () => {
    const { auth } = createAuthFixture();

    const signup = auth.signUp({
      email: 'Alice@Example.com',
      password: 'Password123!',
      displayName: 'Alice Chen',
    });

    assert.equal(signup.account.email, 'alice@example.com');
    assert.equal(signup.account.emailVerified, false);
    assert.ok(signup.verification.devCodePreview, 'expected local dev outbox verification code');

    // Unverified login must be blocked
    assert.throws(
      () => auth.signInWithPassword({ email: 'alice@example.com', password: 'Password123!' }),
      (err: unknown) => err instanceof AuthError && err.code === 'EMAIL_NOT_VERIFIED'
    );

    // Invalid verification code must fail
    assert.throws(
      () => auth.verifyEmail({ email: 'alice@example.com', code: '000000' }),
      (err: unknown) => err instanceof AuthError && err.statusCode === 400
    );

    // Valid verification code activates account and returns valid access + refresh tokens
    const verified = auth.verifyEmail({
      email: 'alice@example.com',
      code: signup.verification.devCodePreview!,
    });
    assert.equal(verified.account.emailVerified, true);
    assert.ok(verified.accessToken.length > 20);
    assert.ok(verified.refreshToken.length > 20);

    const validated = auth.validateAccessToken(verified.accessToken);
    assert.ok(validated);
    assert.equal(validated.account.id, signup.account.id);
  });

  it('enforces lockout after repeated failed passwords, supports refresh rotation, OTP login, password reset, and session revocation', () => {
    const { auth } = createAuthFixture();

    const s = auth.signUp({
      email: 'bob@example.com',
      password: 'InitialPass99',
      displayName: 'Bob Dev',
    });
    const firstBundle = auth.verifyEmail({ email: 'bob@example.com', code: s.verification.devCodePreview! });

    // Refresh token rotation invalidates old refresh token
    const rotated = auth.refreshSession(firstBundle.refreshToken, 'test-agent');
    assert.notEqual(rotated.refreshToken, firstBundle.refreshToken);
    assert.throws(() => auth.refreshSession(firstBundle.refreshToken, 'test-agent'));

    // Passwordless OTP sign-in creates a second active session
    const otpChallenge = auth.requestLoginOtp('bob@example.com');
    assert.ok(otpChallenge.devCodePreview);
    const secondBundle = auth.verifyLoginOtp({
      email: 'bob@example.com',
      code: otpChallenge.devCodePreview!,
    });

    const sessions = auth.listAccountSessions(s.account.id, secondBundle.session.id);
    assert.equal(sessions.length, 2);

    // Changing password revokes other sessions
    const changed = auth.changePassword(s.account.id, secondBundle.session.id, {
      currentPassword: 'InitialPass99',
      newPassword: 'UpdatedPass456',
    });
    assert.equal(changed.revokedOtherSessions, 1);
    assert.equal(auth.validateAccessToken(rotated.accessToken), null);
    assert.ok(auth.validateAccessToken(secondBundle.accessToken));

    // Repeated wrong password triggers temporary lockout
    for (let i = 0; i < 5; i++) {
      assert.throws(() => auth.signInWithPassword({ email: 'bob@example.com', password: 'WrongPassword1' }));
    }
    assert.throws(
      () => auth.signInWithPassword({ email: 'bob@example.com', password: 'UpdatedPass456' }),
      (err: unknown) => err instanceof AuthError && err.code === 'ACCOUNT_LOCKED'
    );

    // Password reset clears lockout and allows login with new password
    const resetChallenge = auth.requestPasswordReset('bob@example.com');
    auth.resetPassword({
      email: 'bob@example.com',
      code: resetChallenge.devCodePreview!,
      newPassword: 'ResetPassword789',
    });
    const afterReset = auth.signInWithPassword({ email: 'bob@example.com', password: 'ResetPassword789' });
    assert.equal(afterReset.account.email, 'bob@example.com');
  });

  it('deletes ShreyX account cleanly while leaving device identity untouched', () => {
    const { auth, device } = createAuthFixture();
    const s = auth.signUp({ email: 'carol@example.com', password: 'CarolPass123', displayName: 'Carol' });
    const verified = auth.verifyEmail({ email: 'carol@example.com', code: s.verification.devCodePreview! });

    const devIdBefore = device.getIdentity().deviceId;
    const del = auth.deleteAccount(verified.account.id, 'CarolPass123');
    assert.equal(del.ok, true);
    assert.equal(auth.validateAccessToken(verified.accessToken), null);
    assert.equal(device.getIdentity().deviceId, devIdBefore);
  });
});
