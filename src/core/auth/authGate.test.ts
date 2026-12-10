import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import express from 'express';
import { ShreyXDatabase } from '../db';
import { CredentialVault } from '../freeFinder/vault';
import { DeviceManager } from '../device/deviceManager';
import { AuthService } from './authService';
import { DeviceGitHubService } from '../github/githubService';
import { McpService } from '../mcp/mcpService';
import { PluginService } from '../plugins/pluginService';
import { ConnectionManager } from '../connections/connectionManager';
import { GitHubCapabilityLayer } from '../github/githubCapabilities';
import { createApiAuthMiddleware, resolveRequestAuth } from '../../server/authMiddleware';
import { registerEcosystemRoutes } from '../../server/ecosystemRoutes';
import {
  buildWorkspacePath,
  resolveAppAuthPhase,
  resolveRouteForPhase,
} from '../../utils/authGate';

function extractCookieHeader(setCookies: string[]): string {
  return setCookies
    .map((c) => c.split(';')[0])
    .filter((pair) => {
      const idx = pair.indexOf('=');
      return idx > 0 && pair.slice(idx + 1).length > 0;
    })
    .join('; ');
}

test('authGate state machine & route guard redirects unauthenticated direct workspace URLs to /signin', () => {
  // Launching state never redirects prematurely
  assert.equal(resolveAppAuthPhase(true, null), 'launching');
  assert.deepEqual(resolveRouteForPhase('launching', '/sessions/abc'), {
    targetPath: '/sessions/abc',
    shouldRedirect: false,
  });

  // Unauthenticated direct navigation to any workspace URL must redirect to /signin
  assert.equal(resolveAppAuthPhase(false, null), 'unauthenticated');
  for (const protectedPath of ['/', '/workspace', '/projects', '/sessions/s1', '/connections', '/settings', '/models']) {
    const res = resolveRouteForPhase('unauthenticated', protectedPath);
    assert.equal(res.targetPath, '/signin', `Expected ${protectedPath} to redirect to /signin`);
    assert.equal(res.shouldRedirect, true);
  }
  assert.equal(resolveRouteForPhase('unauthenticated', '/signin').shouldRedirect, false);
  assert.equal(resolveRouteForPhase('unauthenticated', '/signup').shouldRedirect, false);

  // First-time authenticated user goes to /onboarding
  const baseAccount = {
    id: 'acc_1',
    email: 'dev@shreyx.local',
    displayName: 'Dev',
    avatarColor: '#3b82f6',
    bio: '',
    emailVerified: true,
    onboardingCompleted: false,
    workspacePreferences: { roleFocus: 'software_engineering' as const, defaultRunMode: 'autonomous' as const },
    authProvider: 'password' as const,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    lastLoginAt: new Date().toISOString(),
  };

  assert.equal(
    resolveAppAuthPhase(false, {
      authenticated: true,
      offlineLocalMode: false,
      account: baseAccount,
      sessionId: 'asess_1',
      onboardingCompleted: false,
      deviceAccounts: [],
      googleOAuthConfigured: false,
    }),
    'onboarding'
  );
  assert.equal(resolveRouteForPhase('onboarding', '/projects').targetPath, '/onboarding');

  // Fully authenticated user with onboarding complete lands on workspace and leaves /signin
  assert.equal(
    resolveAppAuthPhase(false, {
      authenticated: true,
      offlineLocalMode: false,
      account: { ...baseAccount, onboardingCompleted: true },
      sessionId: 'asess_1',
      onboardingCompleted: true,
      deviceAccounts: [],
      googleOAuthConfigured: false,
    }),
    'authenticated'
  );
  assert.equal(resolveRouteForPhase('authenticated', '/signin').targetPath, '/');
  assert.equal(resolveRouteForPhase('authenticated', '/sessions/s_42').section, 'session');
  assert.equal(resolveRouteForPhase('authenticated', '/sessions/s_42').sessionId, 's_42');
  assert.equal(buildWorkspacePath('connections'), '/connections');
});

test('backend auth middleware enforces mandatory login, transparent refresh, revocation, onboarding persistence, and preserves device GitHub + local files', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shreyx-authgate-'));
  const repoDir = path.join(tmpDir, 'local-repo');
  fs.mkdirSync(repoDir, { recursive: true });
  fs.writeFileSync(path.join(repoDir, 'README.md'), '# Preserved Repo\n', 'utf8');

  const db = new ShreyXDatabase(path.join(tmpDir, 'shreyx.db'));
  const vault = new CredentialVault({ dataDir: tmpDir });
  const deviceManager = new DeviceManager({ dataDir: tmpDir });
  const rawDb = db.getRawDb();
  const authService = new AuthService(rawDb, deviceManager);
  const githubService = new DeviceGitHubService(rawDb, vault, deviceManager);
  const mcpService = new McpService(rawDb, vault, deviceManager);
  const pluginService = new PluginService(rawDb);
  const connectionManager = new ConnectionManager(db, vault, githubService, mcpService, pluginService);
  const githubCapabilities = new GitHubCapabilityLayer(githubService, mcpService);

  const app = express();
  app.use(express.json());
  app.use('/api', createApiAuthMiddleware(authService));

  app.get('/api/health', (req, res) => {
    const auth = resolveRequestAuth(authService, req, res);
    if (!auth) {
      res.json({ status: 'ok', platform: 'ShreyX Code', version: '0.1.0' });
      return;
    }
    res.json({ status: 'ok', platform: 'ShreyX Code', version: '0.1.0', repoContext: { topLevelFiles: ['README.md'] } });
  });
  app.get('/api/projects', (_req, res) => res.json({ projects: db.listProjects() }));
  app.get('/api/sessions', (_req, res) => res.json({ sessions: db.listSessions() }));
  app.get('/api/workspace/files', (_req, res) => res.json({ entries: [] }));
  app.get('/api/providers', (_req, res) => res.json({ providers: db.listProviders() }));

  registerEcosystemRoutes(app, {
    db,
    vault,
    deviceManager,
    authService,
    githubService,
    mcpService,
    pluginService,
    connectionManager,
    githubCapabilities,
  });

  const server = await new Promise<http.Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    // 1. Direct unauthenticated API requests must be rejected with 401
    for (const endpoint of [
      '/api/projects',
      '/api/sessions',
      '/api/workspace/files',
      '/api/providers',
      '/api/github/status',
      '/api/mcp/servers',
      '/api/plugins/installed',
      '/api/device/summary',
    ]) {
      const res = await fetch(`${baseUrl}${endpoint}`);
      assert.equal(res.status, 401, `Expected 401 for unauthenticated GET ${endpoint}`);
      const body = (await res.json()) as { code?: string };
      assert.equal(body.code, 'AUTH_REQUIRED');
    }

    // 2. /api/health unauthenticated must NOT leak repoContext
    const healthUnauth = await fetch(`${baseUrl}/api/health`).then((r) => r.json() as Promise<Record<string, unknown>>);
    assert.equal(healthUnauth.status, 'ok');
    assert.equal('repoContext' in healthUnauth, false);

    // 3. /api/auth/state unauthenticated must NOT leak deviceAccounts
    const stateUnauth = await fetch(`${baseUrl}/api/auth/state`).then((r) => r.json() as Promise<Record<string, unknown>>);
    assert.equal(stateUnauth.authenticated, false);
    assert.deepEqual(stateUnauth.deviceAccounts, []);

    // 4. Sign up + verify email issues HttpOnly cookies and grants API access
    const signupRes = await fetch(`${baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'ShreyX-Client' },
      body: JSON.stringify({
        email: 'alice@shreyx.local',
        password: 'StrongPassword123!',
        displayName: 'Alice Architect',
      }),
    });
    assert.equal(signupRes.status, 201);
    const signupData = (await signupRes.json()) as { verification: { devCodePreview: string } };
    assert.ok(signupData.verification.devCodePreview);

    const verifyRes = await fetch(`${baseUrl}/api/auth/verify-email`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'ShreyX-Client' },
      body: JSON.stringify({
        email: 'alice@shreyx.local',
        code: signupData.verification.devCodePreview,
        rememberMe: true,
      }),
    });
    assert.equal(verifyRes.status, 200);
    const verifyBody = (await verifyRes.json()) as { account: { id: string; onboardingCompleted: boolean }; session: { id: string } };
    assert.equal(verifyBody.account.onboardingCompleted, false);

    let cookieHeader = extractCookieHeader(verifyRes.headers.getSetCookie());
    assert.ok(cookieHeader.includes('sx_access='));
    assert.ok(cookieHeader.includes('sx_refresh='));

    // Protected endpoints now succeed
    const projAuthRes = await fetch(`${baseUrl}/api/projects`, { headers: { Cookie: cookieHeader } });
    assert.equal(projAuthRes.status, 200);

    // Cross-origin CSRF mutation is blocked with 403
    const csrfRes = await fetch(`${baseUrl}/api/auth/onboarding`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookieHeader,
        Origin: 'https://evil-attacker.example',
      },
      body: JSON.stringify({ roleFocus: 'fullstack_systems' }),
    });
    assert.equal(csrfRes.status, 403);

    // 5. Complete onboarding and verify persistence across AuthService restart
    const onboardRes = await fetch(`${baseUrl}/api/auth/onboarding`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'ShreyX-Client', Cookie: cookieHeader },
      body: JSON.stringify({
        roleFocus: 'fullstack_systems',
        defaultRunMode: 'plan_only',
        preferredTheme: 'midnight',
      }),
    });
    assert.equal(onboardRes.status, 200);
    const restartedAuth = new AuthService(rawDb, deviceManager);
    const persistedAlice = restartedAuth.getAccountByEmail('alice@shreyx.local');
    assert.equal(persistedAlice?.onboardingCompleted, true);
    assert.equal(persistedAlice?.workspacePreferences.defaultRunMode, 'plan_only');

    // 6. Seed device-level GitHub connection (shared across accounts on this OS profile)
    const connId = 'gh_device_shared';
    const ts = new Date().toISOString();
    rawDb
      .prepare(
        `INSERT INTO device_github_connections
         (id, os_user_profile, github_user_id, login, name, email, avatar_url, profile_url, auth_method, scopes_json, orgs_json, shared_across_accounts, owner_account_id, is_active, status, last_verified_at, created_at, updated_at)
         VALUES (?, ?, '42', 'alice-gh', 'Alice GH', 'alice@gh.test', '', 'https://github.com/alice-gh', 'fine_grained_pat', '["repo"]', '[]', 1, ?, 1, 'connected', ?, ?, ?)`
      )
      .run(connId, deviceManager.getOsUserProfile(), verifyBody.account.id, ts, ts, ts);
    const ghVaultUser = `device:${deviceManager.getOsUserProfile()}`;
    vault.setSecret({
      providerId: 'github_conn_gh_device_shared',
      secret: 'github_pat_device_preserved_token',
      authMethod: 'manual_api_key',
      userId: ghVaultUser,
    });

    // 7. Expired access token + valid refresh cookie transparently rotates and succeeds
    rawDb
      .prepare('UPDATE auth_sessions SET expires_at = ? WHERE id = ?')
      .run(new Date(Date.now() - 60_000).toISOString(), verifyBody.session.id);

    const refreshTransparentRes = await fetch(`${baseUrl}/api/projects`, {
      headers: { Cookie: cookieHeader },
    });
    assert.equal(refreshTransparentRes.status, 200);
    const rotatedCookies = refreshTransparentRes.headers.getSetCookie();
    assert.ok(rotatedCookies.some((c) => c.startsWith('sx_access=')));
    cookieHeader = extractCookieHeader(rotatedCookies);

    // 8. Logout revokes session -> subsequent API calls rejected (401)
    const signoutRes = await fetch(`${baseUrl}/api/auth/signout`, {
      method: 'POST',
      headers: { 'X-Requested-With': 'ShreyX-Client', Cookie: cookieHeader },
    });
    assert.equal(signoutRes.status, 200);

    const afterLogoutRes = await fetch(`${baseUrl}/api/projects`, {
      headers: { Cookie: cookieHeader },
    });
    assert.equal(afterLogoutRes.status, 401);

    // 9. Device-level GitHub connection AND local repo files remain completely untouched after logout
    assert.equal(vault.hasSecret('github_conn_gh_device_shared', ghVaultUser), true);
    assert.equal(fs.readFileSync(path.join(repoDir, 'README.md'), 'utf8'), '# Preserved Repo\n');

    // 10. Second ShreyX account signs in -> sees shared device GitHub connection
    const bobSignup = authService.signUp({
      email: 'bob@shreyx.local',
      password: 'BobPassword999!',
      displayName: 'Bob Engineer',
    });
    const bobBundle = authService.verifyEmail({
      email: 'bob@shreyx.local',
      code: bobSignup.verification.devCodePreview,
    });
    const bobGhRes = await fetch(`${baseUrl}/api/github/status`, {
      headers: { Authorization: `Bearer ${bobBundle.accessToken}` },
    });
    assert.equal(bobGhRes.status, 200);
    const bobGhData = (await bobGhRes.json()) as { connections: Array<{ login: string }> };
    assert.equal(bobGhData.connections.length, 1);
    assert.equal(bobGhData.connections[0].login, 'alice-gh');

    // 11. Revoked session is rejected immediately
    authService.revokeSession(bobBundle.account.id, bobBundle.session.id);
    const revokedRes = await fetch(`${baseUrl}/api/projects`, {
      headers: { Authorization: `Bearer ${bobBundle.accessToken}` },
    });
    assert.equal(revokedRes.status, 401);

    // 12. POST /api/auth/firebase rejects forged/invalid ID tokens with 401
    const badFirebaseRes = await fetch(`${baseUrl}/api/auth/firebase`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'ShreyX-Client' },
      body: JSON.stringify({ idToken: 'not.a.valid.jwt' }),
    });
    assert.equal(badFirebaseRes.status, 401);
  } finally {
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('AuthService syncFirebaseUser restores user and Firestore preferences after a cold-start DB reset, and empty DB returns honest NO_LOCAL_ACCOUNTS error', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shreyx-fbsync-'));
  try {
    const db = new ShreyXDatabase(path.join(tmpDir, 'shreyx.db'));
    const deviceManager = new DeviceManager({ dataDir: tmpDir });
    const authService = new AuthService(db.getRawDb(), deviceManager);

    // Empty local DB reports NO_LOCAL_ACCOUNTS instead of confusing credential mismatch
    assert.throws(
      () => authService.signInWithPassword({ email: 'user@example.com', password: 'Password123!' }),
      (err: unknown) => {
        const e = err as { code?: string; message?: string };
        return e.code === 'NO_LOCAL_ACCOUNTS' && /Google/i.test(e.message || '');
      }
    );

    // Verified Firebase user sync on fresh DB restores onboarding + preferences seamlessly
    const bundle = authService.syncFirebaseUser(
      {
        uid: 'firebase_uid_abc123',
        email: 'patil@example.com',
        emailVerified: true,
        displayName: 'Shreyash',
      },
      {
        displayName: 'Shreyash Patil',
        bio: 'Full-stack engineer',
        avatarColor: '#10b981',
        onboardingCompleted: true,
        roleFocus: 'fullstack_systems',
        defaultRunMode: 'plan_only',
        preferredTheme: 'midnight',
      }
    );

    assert.equal(bundle.account.email, 'patil@example.com');
    assert.equal(bundle.account.displayName, 'Shreyash Patil');
    assert.equal(bundle.account.onboardingCompleted, true);
    assert.equal(bundle.account.workspacePreferences.roleFocus, 'fullstack_systems');
    assert.equal(bundle.account.workspacePreferences.defaultRunMode, 'plan_only');
    assert.equal(bundle.account.workspacePreferences.preferredTheme, 'midnight');

    // Subsequent sync updates existing account without duplicating
    const bundle2 = authService.syncFirebaseUser(
      {
        uid: 'firebase_uid_abc123',
        email: 'patil@example.com',
        emailVerified: true,
        displayName: 'Shreyash',
      },
      { bio: 'Staff engineer' }
    );
    assert.equal(bundle2.account.id, bundle.account.id);
    assert.equal(bundle2.account.bio, 'Staff engineer');
    assert.equal(bundle2.account.onboardingCompleted, true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

