import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { DeviceManager } from '../device/deviceManager';
import type {
  AccountWorkspacePreferences,
  AuthSessionRecord,
  AuthTokenBundle,
  ShreyXAccount,
  VerificationChallengeResult,
} from './types';

const DEFAULT_WORKSPACE_PREFS: AccountWorkspacePreferences = {
  roleFocus: 'software_engineering',
  defaultRunMode: 'autonomous',
};

const ACCESS_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const REFRESH_SHORT_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const REFRESH_REMEMBER_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const VERIFY_TTL_MS = 15 * 60 * 1000; // 15 minutes
const OTP_TTL_MS = 10 * 60 * 1000; // 10 minutes
const RESET_TTL_MS = 20 * 60 * 1000; // 20 minutes
const MAX_FAILED_ATTEMPTS = 5;
const LOCKOUT_MS = 10 * 60 * 1000; // 10 minutes

const AVATAR_COLORS = ['#3b82f6', '#10b981', '#8b5cf6', '#f59e0b', '#ec4899', '#06b6d4', '#6366f1'];

function nowIso(): string {
  return new Date().toISOString();
}

function sha256(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function generateSixDigitCode(): string {
  return String(crypto.randomInt(100000, 1000000));
}

function generateOpaqueToken(): string {
  return crypto.randomBytes(32).toString('base64url');
}

function hashPassword(password: string): { saltHex: string; hashHex: string } {
  const salt = crypto.randomBytes(16);
  const derived = crypto.scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 });
  return {
    saltHex: salt.toString('hex'),
    hashHex: derived.toString('hex'),
  };
}

function verifyPassword(password: string, saltHex: string, hashHex: string): boolean {
  const salt = Buffer.from(saltHex, 'hex');
  const expected = Buffer.from(hashHex, 'hex');
  const actual = crypto.scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 });
  if (actual.length !== expected.length) return false;
  return crypto.timingSafeEqual(actual, expected);
}

export function normalizeEmail(raw: string): string {
  return raw.trim().toLowerCase();
}

export function validateEmailFormat(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email);
}

export function validatePasswordStrength(password: string): string | null {
  if (password.length < 8) {
    return 'Password must be at least 8 characters long.';
  }
  if (password.length > 128) {
    return 'Password must be 128 characters or fewer.';
  }
  if (!/[a-zA-Z]/.test(password) || !/[0-9]/.test(password)) {
    return 'Password must contain at least one letter and one number.';
  }
  return null;
}

export class AuthError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number = 400,
    public readonly code: string = 'AUTH_ERROR'
  ) {
    super(message);
    this.name = 'AuthError';
  }
}

export class AuthService {
  private onAudit?: (action: string, outcome: 'success' | 'error' | 'blocked', details: Record<string, unknown>) => void;
  private pendingGoogleOAuthStates = new Map<string, { redirectUri: string; expiresAt: number }>();

  constructor(
    private db: DatabaseSync,
    private deviceManager: DeviceManager,
    options?: {
      onAudit?: (action: string, outcome: 'success' | 'error' | 'blocked', details: Record<string, unknown>) => void;
    }
  ) {
    this.onAudit = options?.onAudit;
    this.migrate();
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS auth_users (
        id TEXT PRIMARY KEY,
        email TEXT NOT NULL UNIQUE,
        display_name TEXT NOT NULL,
        avatar_color TEXT NOT NULL DEFAULT '#3b82f6',
        bio TEXT NOT NULL DEFAULT '',
        password_salt TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        auth_provider TEXT NOT NULL DEFAULT 'password',
        google_sub TEXT,
        email_verified INTEGER NOT NULL DEFAULT 0,
        failed_attempts INTEGER NOT NULL DEFAULT 0,
        locked_until TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        last_login_at TEXT
      );

      CREATE TABLE IF NOT EXISTS auth_sessions (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
        access_token_hash TEXT NOT NULL UNIQUE,
        refresh_token_hash TEXT NOT NULL UNIQUE,
        device_id TEXT NOT NULL,
        device_label TEXT NOT NULL,
        user_agent TEXT NOT NULL DEFAULT '',
        remember_me INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        last_used_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        refresh_expires_at TEXT NOT NULL,
        revoked_at TEXT
      );

      CREATE TABLE IF NOT EXISTS auth_verification_tokens (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
        email TEXT NOT NULL,
        code_hash TEXT NOT NULL,
        token_hash TEXT NOT NULL UNIQUE,
        purpose TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        used_at TEXT,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_auth_sessions_account ON auth_sessions(account_id);
      CREATE INDEX IF NOT EXISTS idx_auth_tokens_account ON auth_verification_tokens(account_id, purpose);
    `);

    // Safe additive migrations for existing SQLite databases
    const cols = this.db.prepare('PRAGMA table_info(auth_users)').all() as Array<{ name: string }>;
    const colNames = new Set(cols.map((c) => c.name));
    if (!colNames.has('onboarding_completed')) {
      this.db.exec('ALTER TABLE auth_users ADD COLUMN onboarding_completed INTEGER NOT NULL DEFAULT 0');
    }
    if (!colNames.has('workspace_preferences_json')) {
      this.db.exec("ALTER TABLE auth_users ADD COLUMN workspace_preferences_json TEXT NOT NULL DEFAULT '{}'");
    }
  }

  private audit(action: string, outcome: 'success' | 'error' | 'blocked', details: Record<string, unknown>): void {
    this.onAudit?.(action, outcome, details);
  }

  private parsePreferences(raw: unknown): AccountWorkspacePreferences {
    if (typeof raw !== 'string' || !raw.trim()) return { ...DEFAULT_WORKSPACE_PREFS };
    try {
      const parsed = JSON.parse(raw) as Partial<AccountWorkspacePreferences>;
      const validRoles = ['software_engineering', 'fullstack_systems', 'devops_automation', 'research_prototyping'];
      const validThemes = ['graphite', 'midnight', 'charcoal', 'porcelain'];
      return {
        roleFocus: validRoles.includes(String(parsed.roleFocus))
          ? (parsed.roleFocus as AccountWorkspacePreferences['roleFocus'])
          : DEFAULT_WORKSPACE_PREFS.roleFocus,
        defaultRunMode: parsed.defaultRunMode === 'plan_only' ? 'plan_only' : 'autonomous',
        ...(parsed.preferredTheme && validThemes.includes(parsed.preferredTheme)
          ? { preferredTheme: parsed.preferredTheme }
          : {}),
      };
    } catch {
      return { ...DEFAULT_WORKSPACE_PREFS };
    }
  }

  private mapAccount(row: Record<string, unknown>): ShreyXAccount {
    return {
      id: String(row.id),
      email: String(row.email),
      displayName: String(row.display_name),
      avatarColor: String(row.avatar_color || '#3b82f6'),
      bio: String(row.bio || ''),
      emailVerified: Boolean(row.email_verified),
      onboardingCompleted: Boolean(row.onboarding_completed),
      workspacePreferences: this.parsePreferences(row.workspace_preferences_json),
      authProvider: (String(row.auth_provider || 'password') as ShreyXAccount['authProvider']),
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
      lastLoginAt: row.last_login_at ? String(row.last_login_at) : null,
    };
  }

  private mapSession(row: Record<string, unknown>, currentSessionId?: string): AuthSessionRecord {
    const id = String(row.id);
    return {
      id,
      accountId: String(row.account_id),
      deviceId: String(row.device_id),
      deviceLabel: String(row.device_label),
      userAgent: String(row.user_agent || ''),
      rememberMe: Boolean(row.remember_me),
      createdAt: String(row.created_at),
      lastUsedAt: String(row.last_used_at),
      expiresAt: String(row.expires_at),
      revokedAt: row.revoked_at ? String(row.revoked_at) : null,
      isCurrent: currentSessionId ? id === currentSessionId : undefined,
    };
  }

  isGoogleOAuthConfigured(): boolean {
    return Boolean(process.env.GOOGLE_OAUTH_CLIENT_ID?.trim() && process.env.GOOGLE_OAUTH_CLIENT_SECRET?.trim());
  }

  private createChallenge(
    accountId: string,
    email: string,
    purpose: 'email_verify' | 'password_reset' | 'login_otp',
    ttlMs: number
  ): VerificationChallengeResult {
    const id = `vtok_${crypto.randomBytes(6).toString('hex')}`;
    const code = generateSixDigitCode();
    const token = generateOpaqueToken();
    const createdAt = nowIso();
    const expiresAt = new Date(Date.now() + ttlMs).toISOString();

    // Invalidate previous unused tokens for the same purpose
    this.db
      .prepare('UPDATE auth_verification_tokens SET used_at = ? WHERE account_id = ? AND purpose = ? AND used_at IS NULL')
      .run(createdAt, accountId, purpose);

    this.db
      .prepare(
        `INSERT INTO auth_verification_tokens (id, account_id, email, code_hash, token_hash, purpose, expires_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(id, accountId, email, sha256(code), sha256(token), purpose, expiresAt, createdAt);

    const smtpConfigured = Boolean(process.env.SMTP_HOST?.trim());
    return {
      sent: true,
      deliveryChannel: smtpConfigured ? 'smtp' : 'local_outbox',
      expiresAt,
      ...(smtpConfigured
        ? {}
        : {
            devCodePreview: code,
            devTokenPreview: token,
          }),
      message: smtpConfigured
        ? `Verification code dispatched to ${email}.`
        : `SMTP is not configured on this local server. Use the 6-digit verification code from the local delivery preview to complete verification.`,
    };
  }

  private createSessionForAccount(
    account: ShreyXAccount,
    options: { rememberMe?: boolean; userAgent?: string } = {}
  ): AuthTokenBundle {
    const rememberMe = options.rememberMe !== false;
    const sessionId = `asess_${crypto.randomBytes(8).toString('hex')}`;
    const accessToken = `sxa_${generateOpaqueToken()}`;
    const refreshToken = `sxr_${generateOpaqueToken()}`;
    const ts = nowIso();
    const expiresAt = new Date(Date.now() + ACCESS_TTL_MS).toISOString();
    const refreshExpiresAt = new Date(
      Date.now() + (rememberMe ? REFRESH_REMEMBER_TTL_MS : REFRESH_SHORT_TTL_MS)
    ).toISOString();
    const identity = this.deviceManager.getIdentity();

    this.db
      .prepare(
        `INSERT INTO auth_sessions
         (id, account_id, access_token_hash, refresh_token_hash, device_id, device_label, user_agent, remember_me, created_at, last_used_at, expires_at, refresh_expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        sessionId,
        account.id,
        sha256(accessToken),
        sha256(refreshToken),
        identity.deviceId,
        `${identity.deviceName} (${identity.osPlatform})`,
        (options.userAgent ?? '').slice(0, 220),
        rememberMe ? 1 : 0,
        ts,
        ts,
        expiresAt,
        refreshExpiresAt
      );

    this.db
      .prepare('UPDATE auth_users SET last_login_at = ?, failed_attempts = 0, locked_until = NULL, updated_at = ? WHERE id = ?')
      .run(ts, ts, account.id);

    const freshAccount = this.getAccountById(account.id)!;
    const sessionRow = this.db.prepare('SELECT * FROM auth_sessions WHERE id = ?').get(sessionId) as Record<string, unknown>;

    return {
      accessToken,
      refreshToken,
      expiresAt,
      refreshExpiresAt,
      session: this.mapSession(sessionRow, sessionId),
      account: freshAccount,
    };
  }

  getAccountById(id: string): ShreyXAccount | null {
    const row = this.db.prepare('SELECT * FROM auth_users WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    return row ? this.mapAccount(row) : null;
  }

  getAccountByEmail(email: string): ShreyXAccount | null {
    const row = this.db.prepare('SELECT * FROM auth_users WHERE email = ?').get(normalizeEmail(email)) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapAccount(row) : null;
  }

  listDeviceKnownAccounts(): Array<{
    id: string;
    email: string;
    displayName: string;
    avatarColor: string;
    emailVerified: boolean;
    lastLoginAt: string | null;
  }> {
    const rows = this.db
      .prepare('SELECT id, email, display_name, avatar_color, email_verified, last_login_at FROM auth_users ORDER BY COALESCE(last_login_at, created_at) DESC')
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      email: String(r.email),
      displayName: String(r.display_name),
      avatarColor: String(r.avatar_color || '#3b82f6'),
      emailVerified: Boolean(r.email_verified),
      lastLoginAt: r.last_login_at ? String(r.last_login_at) : null,
    }));
  }

  signUp(input: {
    email: string;
    password: string;
    displayName: string;
  }): { account: ShreyXAccount; verification: VerificationChallengeResult } {
    const email = normalizeEmail(input.email || '');
    const displayName = (input.displayName || '').trim();
    if (!validateEmailFormat(email)) {
      throw new AuthError('Enter a valid email address.', 400, 'INVALID_EMAIL');
    }
    if (displayName.length < 2 || displayName.length > 80) {
      throw new AuthError('Display name must be between 2 and 80 characters.', 400, 'INVALID_NAME');
    }
    const pwdIssue = validatePasswordStrength(input.password || '');
    if (pwdIssue) {
      throw new AuthError(pwdIssue, 400, 'WEAK_PASSWORD');
    }

    const existing = this.db.prepare('SELECT id FROM auth_users WHERE email = ?').get(email);
    if (existing) {
      throw new AuthError('An account with this email already exists. Sign in or reset your password.', 409, 'EMAIL_EXISTS');
    }

    const id = `acc_${crypto.randomBytes(8).toString('hex')}`;
    const { saltHex, hashHex } = hashPassword(input.password);
    const ts = nowIso();
    const avatarColor = AVATAR_COLORS[crypto.randomInt(0, AVATAR_COLORS.length)];

    this.db
      .prepare(
        `INSERT INTO auth_users (id, email, display_name, avatar_color, bio, password_salt, password_hash, auth_provider, email_verified, created_at, updated_at)
         VALUES (?, ?, ?, ?, '', ?, ?, 'password', 0, ?, ?)`
      )
      .run(id, email, displayName, avatarColor, saltHex, hashHex, ts, ts);

    const account = this.getAccountById(id)!;
    const verification = this.createChallenge(id, email, 'email_verify', VERIFY_TTL_MS);
    this.audit('auth_signup', 'success', { accountId: id, email });
    return { account, verification };
  }

  resendVerification(emailInput: string): VerificationChallengeResult {
    const email = normalizeEmail(emailInput || '');
    const row = this.db.prepare('SELECT * FROM auth_users WHERE email = ?').get(email) as
      | Record<string, unknown>
      | undefined;
    if (!row) {
      throw new AuthError('No ShreyX account found for that email address.', 404, 'ACCOUNT_NOT_FOUND');
    }
    if (Boolean(row.email_verified)) {
      throw new AuthError('This email address is already verified. Sign in directly.', 400, 'ALREADY_VERIFIED');
    }
    const challenge = this.createChallenge(String(row.id), email, 'email_verify', VERIFY_TTL_MS);
    this.audit('auth_resend_verification', 'success', { accountId: String(row.id) });
    return challenge;
  }

  verifyEmail(input: {
    email?: string;
    code?: string;
    token?: string;
    rememberMe?: boolean;
    userAgent?: string;
  }): AuthTokenBundle {
    const now = nowIso();
    let tokenRow: Record<string, unknown> | undefined;

    if (input.token?.trim()) {
      tokenRow = this.db
        .prepare(
          `SELECT * FROM auth_verification_tokens
           WHERE token_hash = ? AND purpose = 'email_verify' AND used_at IS NULL`
        )
        .get(sha256(input.token.trim())) as Record<string, unknown> | undefined;
    } else if (input.email?.trim() && input.code?.trim()) {
      const email = normalizeEmail(input.email);
      tokenRow = this.db
        .prepare(
          `SELECT * FROM auth_verification_tokens
           WHERE email = ? AND code_hash = ? AND purpose = 'email_verify' AND used_at IS NULL
           ORDER BY created_at DESC LIMIT 1`
        )
        .get(email, sha256(input.code.trim())) as Record<string, unknown> | undefined;
    }

    if (!tokenRow) {
      throw new AuthError('Invalid verification code or link.', 400, 'INVALID_VERIFICATION_CODE');
    }
    if (new Date(String(tokenRow.expires_at)).getTime() <= Date.now()) {
      throw new AuthError('Verification code has expired. Request a new code.', 400, 'VERIFICATION_EXPIRED');
    }

    const accountId = String(tokenRow.account_id);
    this.db.prepare('UPDATE auth_verification_tokens SET used_at = ? WHERE id = ?').run(now, String(tokenRow.id));
    this.db.prepare('UPDATE auth_users SET email_verified = 1, updated_at = ? WHERE id = ?').run(now, accountId);

    const account = this.getAccountById(accountId)!;
    this.audit('auth_email_verified', 'success', { accountId });
    return this.createSessionForAccount(account, { rememberMe: input.rememberMe, userAgent: input.userAgent });
  }

  signInWithPassword(input: {
    email: string;
    password: string;
    rememberMe?: boolean;
    userAgent?: string;
  }): AuthTokenBundle {
    const email = normalizeEmail(input.email || '');
    const row = this.db.prepare('SELECT * FROM auth_users WHERE email = ?').get(email) as
      | Record<string, unknown>
      | undefined;
    if (!row) {
      this.audit('auth_signin_failed', 'blocked', { email, reason: 'not_found' });
      const countRow = this.db.prepare('SELECT COUNT(*) as cnt FROM auth_users').get() as { cnt?: number } | undefined;
      if (Number(countRow?.cnt ?? 0) === 0) {
        throw new AuthError(
          'No local account exists on this server instance (preview storage resets on restart). Use Continue with Google for a persistent account, or create a new local account.',
          401,
          'NO_LOCAL_ACCOUNTS'
        );
      }
      throw new AuthError('Invalid email or password.', 401, 'INVALID_CREDENTIALS');
    }

    if (row.locked_until && new Date(String(row.locked_until)).getTime() > Date.now()) {
      this.audit('auth_signin_locked', 'blocked', { accountId: String(row.id) });
      throw new AuthError(
        'Too many failed sign-in attempts. Wait 10 minutes or reset your password.',
        429,
        'ACCOUNT_LOCKED'
      );
    }

    const valid = verifyPassword(input.password || '', String(row.password_salt), String(row.password_hash));
    if (!valid) {
      const nextAttempts = Number(row.failed_attempts ?? 0) + 1;
      const lockedUntil = nextAttempts >= MAX_FAILED_ATTEMPTS ? new Date(Date.now() + LOCKOUT_MS).toISOString() : null;
      this.db
        .prepare('UPDATE auth_users SET failed_attempts = ?, locked_until = ?, updated_at = ? WHERE id = ?')
        .run(nextAttempts, lockedUntil, nowIso(), String(row.id));
      this.audit('auth_signin_failed', 'blocked', { accountId: String(row.id), attempts: nextAttempts });
      throw new AuthError('Invalid email or password.', 401, 'INVALID_CREDENTIALS');
    }

    if (!Boolean(row.email_verified)) {
      throw new AuthError(
        'Please verify your email address before signing in.',
        403,
        'EMAIL_NOT_VERIFIED'
      );
    }

    const account = this.mapAccount(row);
    const bundle = this.createSessionForAccount(account, {
      rememberMe: input.rememberMe,
      userAgent: input.userAgent,
    });
    this.audit('auth_signin', 'success', { accountId: account.id, method: 'password' });
    return bundle;
  }

  requestLoginOtp(emailInput: string): VerificationChallengeResult {
    const email = normalizeEmail(emailInput || '');
    const row = this.db.prepare('SELECT * FROM auth_users WHERE email = ?').get(email) as
      | Record<string, unknown>
      | undefined;
    if (!row) {
      throw new AuthError('No ShreyX account found for that email. Create an account first.', 404, 'ACCOUNT_NOT_FOUND');
    }
    const challenge = this.createChallenge(String(row.id), email, 'login_otp', OTP_TTL_MS);
    this.audit('auth_request_otp', 'success', { accountId: String(row.id) });
    return challenge;
  }

  verifyLoginOtp(input: {
    email: string;
    code: string;
    rememberMe?: boolean;
    userAgent?: string;
  }): AuthTokenBundle {
    const email = normalizeEmail(input.email || '');
    const tokenRow = this.db
      .prepare(
        `SELECT * FROM auth_verification_tokens
         WHERE email = ? AND code_hash = ? AND purpose = 'login_otp' AND used_at IS NULL
         ORDER BY created_at DESC LIMIT 1`
      )
      .get(email, sha256((input.code || '').trim())) as Record<string, unknown> | undefined;

    if (!tokenRow) {
      throw new AuthError('Invalid one-time sign-in code.', 401, 'INVALID_OTP');
    }
    if (new Date(String(tokenRow.expires_at)).getTime() <= Date.now()) {
      throw new AuthError('One-time code has expired. Request a new code.', 401, 'OTP_EXPIRED');
    }

    const now = nowIso();
    const accountId = String(tokenRow.account_id);
    this.db.prepare('UPDATE auth_verification_tokens SET used_at = ? WHERE id = ?').run(now, String(tokenRow.id));
    this.db.prepare('UPDATE auth_users SET email_verified = 1, updated_at = ? WHERE id = ?').run(now, accountId);

    const account = this.getAccountById(accountId)!;
    const bundle = this.createSessionForAccount(account, {
      rememberMe: input.rememberMe,
      userAgent: input.userAgent,
    });
    this.audit('auth_signin', 'success', { accountId: account.id, method: 'otp' });
    return bundle;
  }

  requestPasswordReset(emailInput: string): VerificationChallengeResult {
    const email = normalizeEmail(emailInput || '');
    const row = this.db.prepare('SELECT * FROM auth_users WHERE email = ?').get(email) as
      | Record<string, unknown>
      | undefined;
    if (!row) {
      // Avoid disclosing account existence when SMTP is configured; in local mode report clearly
      if (process.env.SMTP_HOST?.trim()) {
        return {
          sent: true,
          deliveryChannel: 'smtp',
          expiresAt: new Date(Date.now() + RESET_TTL_MS).toISOString(),
          message: 'If an account matches that email, a password reset code has been sent.',
        };
      }
      throw new AuthError('No ShreyX account exists with that email address.', 404, 'ACCOUNT_NOT_FOUND');
    }

    const challenge = this.createChallenge(String(row.id), email, 'password_reset', RESET_TTL_MS);
    this.audit('auth_password_reset_requested', 'success', { accountId: String(row.id) });
    return challenge;
  }

  resetPassword(input: { email: string; code: string; newPassword: string }): { ok: boolean } {
    const email = normalizeEmail(input.email || '');
    const pwdIssue = validatePasswordStrength(input.newPassword || '');
    if (pwdIssue) {
      throw new AuthError(pwdIssue, 400, 'WEAK_PASSWORD');
    }

    const tokenRow = this.db
      .prepare(
        `SELECT * FROM auth_verification_tokens
         WHERE email = ? AND code_hash = ? AND purpose = 'password_reset' AND used_at IS NULL
         ORDER BY created_at DESC LIMIT 1`
      )
      .get(email, sha256((input.code || '').trim())) as Record<string, unknown> | undefined;

    if (!tokenRow) {
      throw new AuthError('Invalid password reset code.', 400, 'INVALID_RESET_CODE');
    }
    if (new Date(String(tokenRow.expires_at)).getTime() <= Date.now()) {
      throw new AuthError('Password reset code has expired.', 400, 'RESET_EXPIRED');
    }

    const now = nowIso();
    const accountId = String(tokenRow.account_id);
    const { saltHex, hashHex } = hashPassword(input.newPassword);

    this.db.prepare('UPDATE auth_verification_tokens SET used_at = ? WHERE id = ?').run(now, String(tokenRow.id));
    this.db
      .prepare(
        'UPDATE auth_users SET password_salt = ?, password_hash = ?, failed_attempts = 0, locked_until = NULL, updated_at = ? WHERE id = ?'
      )
      .run(saltHex, hashHex, now, accountId);

    // Revoke all existing sessions on password reset
    this.db
      .prepare('UPDATE auth_sessions SET revoked_at = ? WHERE account_id = ? AND revoked_at IS NULL')
      .run(now, accountId);

    this.audit('auth_password_reset_completed', 'success', { accountId });
    return { ok: true };
  }

  validateAccessToken(accessToken: string): { account: ShreyXAccount; session: AuthSessionRecord } | null {
    if (!accessToken || !accessToken.startsWith('sxa_')) return null;
    const row = this.db
      .prepare('SELECT * FROM auth_sessions WHERE access_token_hash = ? AND revoked_at IS NULL')
      .get(sha256(accessToken)) as Record<string, unknown> | undefined;
    if (!row) return null;

    if (new Date(String(row.expires_at)).getTime() <= Date.now()) {
      return null;
    }

    const account = this.getAccountById(String(row.account_id));
    if (!account) return null;

    this.db.prepare('UPDATE auth_sessions SET last_used_at = ? WHERE id = ?').run(nowIso(), String(row.id));
    return {
      account,
      session: this.mapSession(row, String(row.id)),
    };
  }

  refreshSession(refreshToken: string, userAgent?: string): AuthTokenBundle {
    if (!refreshToken || !refreshToken.startsWith('sxr_')) {
      throw new AuthError('Invalid refresh token.', 401, 'INVALID_REFRESH');
    }
    const row = this.db
      .prepare('SELECT * FROM auth_sessions WHERE refresh_token_hash = ? AND revoked_at IS NULL')
      .get(sha256(refreshToken)) as Record<string, unknown> | undefined;
    if (!row) {
      throw new AuthError('Session has been revoked or expired.', 401, 'SESSION_REVOKED');
    }
    if (new Date(String(row.refresh_expires_at)).getTime() <= Date.now()) {
      throw new AuthError('Refresh token has expired. Sign in again.', 401, 'REFRESH_EXPIRED');
    }

    const account = this.getAccountById(String(row.account_id));
    if (!account) {
      throw new AuthError('Account no longer exists.', 401, 'ACCOUNT_DELETED');
    }

    // Rotate tokens inside existing session record
    const nextAccess = `sxa_${generateOpaqueToken()}`;
    const nextRefresh = `sxr_${generateOpaqueToken()}`;
    const ts = nowIso();
    const expiresAt = new Date(Date.now() + ACCESS_TTL_MS).toISOString();
    const rememberMe = Boolean(row.remember_me);
    const refreshExpiresAt = new Date(
      Date.now() + (rememberMe ? REFRESH_REMEMBER_TTL_MS : REFRESH_SHORT_TTL_MS)
    ).toISOString();

    this.db
      .prepare(
        `UPDATE auth_sessions
         SET access_token_hash = ?, refresh_token_hash = ?, last_used_at = ?, expires_at = ?, refresh_expires_at = ?, user_agent = ?
         WHERE id = ?`
      )
      .run(
        sha256(nextAccess),
        sha256(nextRefresh),
        ts,
        expiresAt,
        refreshExpiresAt,
        (userAgent || String(row.user_agent || '')).slice(0, 220),
        String(row.id)
      );

    const updated = this.db.prepare('SELECT * FROM auth_sessions WHERE id = ?').get(String(row.id)) as Record<
      string,
      unknown
    >;

    return {
      accessToken: nextAccess,
      refreshToken: nextRefresh,
      expiresAt,
      refreshExpiresAt,
      session: this.mapSession(updated, String(row.id)),
      account,
    };
  }

  signOut(sessionId: string): boolean {
    const res = this.db
      .prepare('UPDATE auth_sessions SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL')
      .run(nowIso(), sessionId);
    this.audit('auth_signout', 'success', { sessionId });
    return Number(res.changes) > 0;
  }

  listAccountSessions(accountId: string, currentSessionId?: string): AuthSessionRecord[] {
    const rows = this.db
      .prepare(
        'SELECT * FROM auth_sessions WHERE account_id = ? AND revoked_at IS NULL ORDER BY last_used_at DESC'
      )
      .all(accountId) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapSession(r, currentSessionId));
  }

  revokeSession(accountId: string, sessionId: string): boolean {
    const res = this.db
      .prepare('UPDATE auth_sessions SET revoked_at = ? WHERE id = ? AND account_id = ? AND revoked_at IS NULL')
      .run(nowIso(), sessionId, accountId);
    this.audit('auth_revoke_session', 'success', { accountId, sessionId });
    return Number(res.changes) > 0;
  }

  revokeOtherSessions(accountId: string, keepSessionId: string): number {
    const res = this.db
      .prepare(
        'UPDATE auth_sessions SET revoked_at = ? WHERE account_id = ? AND id != ? AND revoked_at IS NULL'
      )
      .run(nowIso(), accountId, keepSessionId);
    const count = Number(res.changes);
    this.audit('auth_revoke_other_sessions', 'success', { accountId, revokedCount: count });
    return count;
  }

  updateProfile(
    accountId: string,
    patch: { displayName?: string; bio?: string; avatarColor?: string }
  ): ShreyXAccount {
    const existing = this.getAccountById(accountId);
    if (!existing) throw new AuthError('Account not found.', 404, 'ACCOUNT_NOT_FOUND');

    const nextName = patch.displayName !== undefined ? patch.displayName.trim() : existing.displayName;
    if (nextName.length < 2 || nextName.length > 80) {
      throw new AuthError('Display name must be between 2 and 80 characters.', 400, 'INVALID_NAME');
    }
    const nextBio = patch.bio !== undefined ? patch.bio.trim().slice(0, 240) : existing.bio;
    const nextColor =
      patch.avatarColor && /^#[0-9a-fA-F]{6}$/.test(patch.avatarColor) ? patch.avatarColor : existing.avatarColor;

    this.db
      .prepare('UPDATE auth_users SET display_name = ?, bio = ?, avatar_color = ?, updated_at = ? WHERE id = ?')
      .run(nextName, nextBio, nextColor, nowIso(), accountId);

    this.audit('auth_profile_updated', 'success', { accountId });
    return this.getAccountById(accountId)!;
  }

  completeOnboarding(
    accountId: string,
    input: {
      roleFocus?: AccountWorkspacePreferences['roleFocus'];
      defaultRunMode?: 'autonomous' | 'plan_only';
      preferredTheme?: AccountWorkspacePreferences['preferredTheme'];
      bio?: string;
    } = {}
  ): ShreyXAccount {
    const existing = this.getAccountById(accountId);
    if (!existing) throw new AuthError('Account not found.', 404, 'ACCOUNT_NOT_FOUND');

    const nextPrefs: AccountWorkspacePreferences = {
      roleFocus: input.roleFocus ?? existing.workspacePreferences.roleFocus,
      defaultRunMode: input.defaultRunMode ?? existing.workspacePreferences.defaultRunMode,
      ...(input.preferredTheme ?? existing.workspacePreferences.preferredTheme
        ? { preferredTheme: input.preferredTheme ?? existing.workspacePreferences.preferredTheme }
        : {}),
    };
    const nextBio = input.bio !== undefined ? input.bio.trim().slice(0, 240) : existing.bio;

    this.db
      .prepare(
        `UPDATE auth_users
         SET onboarding_completed = 1, workspace_preferences_json = ?, bio = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(JSON.stringify(nextPrefs), nextBio, nowIso(), accountId);

    this.audit('auth_onboarding_completed', 'success', {
      accountId,
      roleFocus: nextPrefs.roleFocus,
      defaultRunMode: nextPrefs.defaultRunMode,
    });
    return this.getAccountById(accountId)!;
  }

  startGoogleOAuth(origin: string): { authorizeUrl: string; state: string; callbackUrl: string } {
    const clientId = process.env.GOOGLE_OAUTH_CLIENT_ID?.trim();
    const clientSecret = process.env.GOOGLE_OAUTH_CLIENT_SECRET?.trim();
    if (!clientId || !clientSecret) {
      throw new AuthError(
        'Google OAuth is not configured. Set GOOGLE_OAUTH_CLIENT_ID and GOOGLE_OAUTH_CLIENT_SECRET.',
        503,
        'GOOGLE_OAUTH_UNCONFIGURED'
      );
    }
    const callbackUrl = `${origin.replace(/\/$/, '')}/auth/google/callback`;
    const state = crypto.randomBytes(24).toString('base64url');
    this.pendingGoogleOAuthStates.set(state, {
      redirectUri: callbackUrl,
      expiresAt: Date.now() + 10 * 60 * 1000,
    });
    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: callbackUrl,
      response_type: 'code',
      scope: 'openid email profile',
      state,
      access_type: 'offline',
      prompt: 'select_account',
    });
    return {
      authorizeUrl: `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`,
      state,
      callbackUrl,
    };
  }

  async completeGoogleOAuth(code: string, state: string, userAgent = ''): Promise<AuthTokenBundle> {
    const pending = this.pendingGoogleOAuthStates.get(state);
    this.pendingGoogleOAuthStates.delete(state);
    if (!pending || pending.expiresAt <= Date.now()) {
      throw new AuthError('Google sign-in state expired or is invalid. Try again.', 400, 'INVALID_OAUTH_STATE');
    }
    const clientId = process.env.GOOGLE_OAUTH_CLIENT_ID?.trim();
    const clientSecret = process.env.GOOGLE_OAUTH_CLIENT_SECRET?.trim();
    if (!clientId || !clientSecret) {
      throw new AuthError('Google OAuth is not configured on this server.', 503, 'GOOGLE_OAUTH_UNCONFIGURED');
    }

    const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code,
        client_id: clientId,
        client_secret: clientSecret,
        redirect_uri: pending.redirectUri,
        grant_type: 'authorization_code',
      }),
    });
    const tokenJson = (await tokenRes.json().catch(() => ({}))) as { access_token?: string; error_description?: string };
    if (!tokenRes.ok || !tokenJson.access_token) {
      throw new AuthError(tokenJson.error_description || 'Google token exchange failed.', 401, 'GOOGLE_OAUTH_FAILED');
    }

    const userRes = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
      headers: { Authorization: `Bearer ${tokenJson.access_token}` },
    });
    const profile = (await userRes.json().catch(() => ({}))) as {
      sub?: string;
      email?: string;
      email_verified?: boolean;
      name?: string;
    };
    if (!userRes.ok || !profile.email || !profile.sub) {
      throw new AuthError('Unable to retrieve verified Google account profile.', 401, 'GOOGLE_PROFILE_FAILED');
    }

    const email = normalizeEmail(profile.email);
    const existing = this.db.prepare('SELECT * FROM auth_users WHERE email = ? OR google_sub = ?').get(
      email,
      profile.sub
    ) as Record<string, unknown> | undefined;

    let account: ShreyXAccount;
    const ts = nowIso();
    if (existing) {
      this.db
        .prepare('UPDATE auth_users SET google_sub = ?, email_verified = 1, updated_at = ? WHERE id = ?')
        .run(profile.sub, ts, String(existing.id));
      account = this.getAccountById(String(existing.id))!;
    } else {
      const id = `acc_${crypto.randomBytes(8).toString('hex')}`;
      const randomSecret = crypto.randomBytes(32).toString('hex');
      const { saltHex, hashHex } = hashPassword(randomSecret);
      const avatarColor = AVATAR_COLORS[crypto.randomInt(0, AVATAR_COLORS.length)];
      const displayName = (profile.name || email.split('@')[0] || 'ShreyX User').slice(0, 80);
      this.db
        .prepare(
          `INSERT INTO auth_users (id, email, display_name, avatar_color, bio, password_salt, password_hash, auth_provider, google_sub, email_verified, onboarding_completed, created_at, updated_at)
           VALUES (?, ?, ?, ?, '', ?, ?, 'google', ?, 1, 0, ?, ?)`
        )
        .run(id, email, displayName, avatarColor, saltHex, hashHex, profile.sub, ts, ts);
      account = this.getAccountById(id)!;
    }

    const bundle = this.createSessionForAccount(account, { rememberMe: true, userAgent });
    this.audit('auth_signin', 'success', { accountId: account.id, method: 'google' });
    return bundle;
  }

  /**
   * Synchronizes a cryptographically verified Firebase Auth user into the local session store,
   * restoring Firestore profile/onboarding preferences when a container cold-starts fresh.
   */
  syncFirebaseUser(
    claims: {
      uid: string;
      email: string;
      emailVerified: boolean;
      displayName: string;
    },
    profileSync?: {
      displayName?: string;
      bio?: string;
      avatarColor?: string;
      onboardingCompleted?: boolean;
      roleFocus?: AccountWorkspacePreferences['roleFocus'];
      defaultRunMode?: AccountWorkspacePreferences['defaultRunMode'];
      preferredTheme?: AccountWorkspacePreferences['preferredTheme'];
    },
    options?: { userAgent?: string }
  ): AuthTokenBundle {
    const email = normalizeEmail(claims.email);
    const existing = this.db
      .prepare('SELECT * FROM auth_users WHERE google_sub = ? OR email = ?')
      .get(claims.uid, email) as Record<string, unknown> | undefined;

    const ts = nowIso();
    const cleanName = (profileSync?.displayName || claims.displayName || email.split('@')[0] || 'ShreyX User')
      .trim()
      .slice(0, 80);
    const safeName = cleanName.length >= 2 ? cleanName : 'ShreyX User';
    const cleanBio = typeof profileSync?.bio === 'string' ? profileSync.bio.trim().slice(0, 240) : undefined;
    const cleanColor =
      profileSync?.avatarColor && /^#[0-9a-fA-F]{6}$/.test(profileSync.avatarColor)
        ? profileSync.avatarColor
        : undefined;

    let account: ShreyXAccount;
    if (existing) {
      const existingPrefs = this.parsePreferences(existing.workspace_preferences_json);
      const nextPrefs: AccountWorkspacePreferences = {
        roleFocus: profileSync?.roleFocus ?? existingPrefs.roleFocus,
        defaultRunMode: profileSync?.defaultRunMode ?? existingPrefs.defaultRunMode,
        ...(profileSync?.preferredTheme ?? existingPrefs.preferredTheme
          ? { preferredTheme: profileSync?.preferredTheme ?? existingPrefs.preferredTheme }
          : {}),
      };
      const nextOnboarding =
        typeof profileSync?.onboardingCompleted === 'boolean'
          ? profileSync.onboardingCompleted || Boolean(existing.onboarding_completed)
            ? 1
            : 0
          : Boolean(existing.onboarding_completed)
            ? 1
            : 0;

      this.db
        .prepare(
          `UPDATE auth_users
           SET google_sub = ?, email = ?, display_name = ?, bio = ?, avatar_color = ?,
               email_verified = 1, onboarding_completed = ?, workspace_preferences_json = ?, updated_at = ?
           WHERE id = ?`
        )
        .run(
          claims.uid,
          email,
          profileSync?.displayName ? safeName : String(existing.display_name || safeName),
          cleanBio !== undefined ? cleanBio : String(existing.bio || ''),
          cleanColor ?? String(existing.avatar_color || '#3b82f6'),
          nextOnboarding,
          JSON.stringify(nextPrefs),
          ts,
          String(existing.id)
        );
      account = this.getAccountById(String(existing.id))!;
    } else {
      const id = `acc_${crypto.randomBytes(8).toString('hex')}`;
      const randomSecret = crypto.randomBytes(32).toString('hex');
      const { saltHex, hashHex } = hashPassword(randomSecret);
      const avatarColor = cleanColor ?? AVATAR_COLORS[crypto.randomInt(0, AVATAR_COLORS.length)];
      const initialPrefs: AccountWorkspacePreferences = {
        roleFocus: profileSync?.roleFocus ?? DEFAULT_WORKSPACE_PREFS.roleFocus,
        defaultRunMode: profileSync?.defaultRunMode ?? DEFAULT_WORKSPACE_PREFS.defaultRunMode,
        ...(profileSync?.preferredTheme ? { preferredTheme: profileSync.preferredTheme } : {}),
      };

      this.db
        .prepare(
          `INSERT INTO auth_users (
             id, email, display_name, avatar_color, bio, password_salt, password_hash,
             auth_provider, google_sub, email_verified, onboarding_completed, workspace_preferences_json,
             created_at, updated_at
           )
           VALUES (?, ?, ?, ?, ?, ?, ?, 'google', ?, 1, ?, ?, ?, ?)`
        )
        .run(
          id,
          email,
          safeName,
          avatarColor,
          cleanBio ?? '',
          saltHex,
          hashHex,
          claims.uid,
          profileSync?.onboardingCompleted ? 1 : 0,
          JSON.stringify(initialPrefs),
          ts,
          ts
        );
      account = this.getAccountById(id)!;
    }

    const bundle = this.createSessionForAccount(account, {
      rememberMe: true,
      userAgent: options?.userAgent,
    });
    this.audit('auth_signin', 'success', { accountId: account.id, method: 'firebase_google' });
    return bundle;
  }

  changeEmail(
    accountId: string,
    input: { newEmail: string; currentPassword: string }
  ): { account: ShreyXAccount; verification: VerificationChallengeResult } {
    const row = this.db.prepare('SELECT * FROM auth_users WHERE id = ?').get(accountId) as
      | Record<string, unknown>
      | undefined;
    if (!row) throw new AuthError('Account not found.', 404, 'ACCOUNT_NOT_FOUND');

    if (!verifyPassword(input.currentPassword || '', String(row.password_salt), String(row.password_hash))) {
      throw new AuthError('Current password is incorrect.', 401, 'INVALID_CREDENTIALS');
    }

    const nextEmail = normalizeEmail(input.newEmail || '');
    if (!validateEmailFormat(nextEmail)) {
      throw new AuthError('Enter a valid email address.', 400, 'INVALID_EMAIL');
    }
    const conflict = this.db.prepare('SELECT id FROM auth_users WHERE email = ? AND id != ?').get(nextEmail, accountId);
    if (conflict) {
      throw new AuthError('Another ShreyX account already uses that email.', 409, 'EMAIL_EXISTS');
    }

    this.db
      .prepare('UPDATE auth_users SET email = ?, email_verified = 0, updated_at = ? WHERE id = ?')
      .run(nextEmail, nowIso(), accountId);

    const verification = this.createChallenge(accountId, nextEmail, 'email_verify', VERIFY_TTL_MS);
    this.audit('auth_email_changed', 'success', { accountId, nextEmail });
    return { account: this.getAccountById(accountId)!, verification };
  }

  changePassword(
    accountId: string,
    currentSessionId: string,
    input: { currentPassword: string; newPassword: string }
  ): { ok: boolean; revokedOtherSessions: number } {
    const row = this.db.prepare('SELECT * FROM auth_users WHERE id = ?').get(accountId) as
      | Record<string, unknown>
      | undefined;
    if (!row) throw new AuthError('Account not found.', 404, 'ACCOUNT_NOT_FOUND');

    if (!verifyPassword(input.currentPassword || '', String(row.password_salt), String(row.password_hash))) {
      throw new AuthError('Current password is incorrect.', 401, 'INVALID_CREDENTIALS');
    }
    const pwdIssue = validatePasswordStrength(input.newPassword || '');
    if (pwdIssue) throw new AuthError(pwdIssue, 400, 'WEAK_PASSWORD');

    const { saltHex, hashHex } = hashPassword(input.newPassword);
    this.db
      .prepare('UPDATE auth_users SET password_salt = ?, password_hash = ?, updated_at = ? WHERE id = ?')
      .run(saltHex, hashHex, nowIso(), accountId);

    const revokedOtherSessions = this.revokeOtherSessions(accountId, currentSessionId);
    this.audit('auth_password_changed', 'success', { accountId, revokedOtherSessions });
    return { ok: true, revokedOtherSessions };
  }

  /**
   * Deletes the ShreyX account and all its sessions/tokens.
   * Crucially, this NEVER deletes device-scoped connections (GitHub, device MCP servers) or local workspaces.
   */
  deleteAccount(
    accountId: string,
    confirmation: string | { currentPassword?: string; confirmPhrase?: string }
  ): { ok: boolean } {
    const row = this.db.prepare('SELECT * FROM auth_users WHERE id = ?').get(accountId) as
      | Record<string, unknown>
      | undefined;
    if (!row) throw new AuthError('Account not found.', 404, 'ACCOUNT_NOT_FOUND');

    const currentPassword =
      typeof confirmation === 'string' ? confirmation : String(confirmation?.currentPassword ?? '');
    const confirmPhrase =
      typeof confirmation === 'string' ? '' : String(confirmation?.confirmPhrase ?? '').trim();

    const provider = String(row.auth_provider || 'password');
    const accountEmail = String(row.email || '').trim().toLowerCase();

    if (provider === 'password') {
      if (!verifyPassword(currentPassword || '', String(row.password_salt), String(row.password_hash))) {
        throw new AuthError('Current password is required to delete this account.', 401, 'INVALID_CREDENTIALS');
      }
    } else {
      const phraseMatches =
        confirmPhrase.toUpperCase() === 'DELETE' ||
        (accountEmail.length > 0 && confirmPhrase.toLowerCase() === accountEmail);
      const passwordMatches =
        currentPassword.length > 0 &&
        verifyPassword(currentPassword, String(row.password_salt), String(row.password_hash));
      if (!phraseMatches && !passwordMatches) {
        throw new AuthError('Type DELETE to confirm deleting this account.', 400, 'CONFIRMATION_REQUIRED');
      }
    }

    this.db.prepare('DELETE FROM auth_sessions WHERE account_id = ?').run(accountId);
    this.db.prepare('DELETE FROM auth_verification_tokens WHERE account_id = ?').run(accountId);
    this.db.prepare('DELETE FROM auth_users WHERE id = ?').run(accountId);
    this.audit('auth_account_deleted', 'success', { accountId, provider });
    return { ok: true };
  }
}
