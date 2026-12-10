import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ShreyXDatabase } from '../db';
import { CredentialVault } from '../freeFinder/vault';
import { DeviceManager } from '../device/deviceManager';
import { AuthService } from '../auth/authService';
import { DeviceGitHubService } from './githubService';

function createMockGitHubFetch(
  usersByToken: Record<string, { id: number; login: string; name: string }>
): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const authHeader = headers.Authorization || headers.authorization || '';
    const token = authHeader.replace(/^Bearer\s+/i, '').trim();
    const user = usersByToken[token];

    if (!user) {
      return new Response(JSON.stringify({ message: 'Bad credentials' }), { status: 401 });
    }
    if (url.endsWith('/user')) {
      return new Response(
        JSON.stringify({
          id: user.id,
          login: user.login,
          name: user.name,
          email: `${user.login}@users.noreply.github.com`,
          avatar_url: `https://avatars.githubusercontent.com/u/${user.id}`,
          html_url: `https://github.com/${user.login}`,
        }),
        { status: 200, headers: { 'x-oauth-scopes': 'repo, read:org' } }
      );
    }
    if (url.includes('/user/orgs')) {
      return new Response(JSON.stringify([{ login: 'shreyx-org', avatar_url: '', description: 'Org' }]), {
        status: 200,
      });
    }
    if (url.includes('/user/repos')) {
      return new Response(
        JSON.stringify([
          {
            id: 101,
            name: 'demo-repo',
            full_name: `${user.login}/demo-repo`,
            owner: { login: user.login },
            private: true,
            description: 'Demo repository',
            default_branch: 'main',
            html_url: `https://github.com/${user.login}/demo-repo`,
            clone_url: `https://github.com/${user.login}/demo-repo.git`,
            language: 'TypeScript',
            updated_at: new Date().toISOString(),
          },
        ]),
        { status: 200 }
      );
    }
    return new Response(JSON.stringify({}), { status: 200 });
  }) as typeof fetch;
}

describe('Phase 2 — Device-Level GitHub Persistence', () => {
  it('persists GitHub connection across ShreyX logout, account switching, and account deletion', async () => {
    const db = new ShreyXDatabase(':memory:');
    const rawDb = db.getRawDb();
    const vault = new CredentialVault({ memoryOnly: true });
    const device = new DeviceManager({ memoryOnly: true, osUserProfile: 'os-alice' });
    const auth = new AuthService(rawDb, device);

    const mockFetch = createMockGitHubFetch({
      ghp_valid_token_1: { id: 1001, login: 'octodev', name: 'Octo Dev' },
      ghp_valid_token_2: { id: 1002, login: 'work-octo', name: 'Work Octo' },
    });
    const gh = new DeviceGitHubService(rawDb, vault, device, { fetchImpl: mockFetch });

    // Create & verify User A and User B
    const upA = auth.signUp({ email: 'usera@example.com', password: 'PasswordA123', displayName: 'User A' });
    const sessA = auth.verifyEmail({ email: 'usera@example.com', code: upA.verification.devCodePreview! });

    const upB = auth.signUp({ email: 'userb@example.com', password: 'PasswordB123', displayName: 'User B' });
    const sessB = auth.verifyEmail({ email: 'userb@example.com', code: upB.verification.devCodePreview! });

    // User A connects GitHub on this device (default sharedAcrossAccounts = true)
    const conn = await gh.connectWithToken({
      token: 'ghp_valid_token_1',
      ownerAccountId: sessA.account.id,
      sharedAcrossAccounts: true,
    });
    assert.equal(conn.login, 'octodev');
    assert.equal(conn.osUserProfile, 'os-alice');
    assert.equal(conn.sharedAcrossAccounts, true);

    // Verify raw token is NEVER stored in SQLite table
    const rawRow = rawDb.prepare('SELECT * FROM device_github_connections WHERE id = ?').get(conn.id) as Record<
      string,
      unknown
    >;
    assert.ok(!JSON.stringify(rawRow).includes('ghp_valid_token_1'), 'raw GitHub token must never appear in SQLite');

    // User A signs out -> GitHub connection STILL exists at device scope!
    auth.signOut(sessA.session.id);
    assert.equal(gh.listConnections(null).length, 1);
    assert.equal(gh.getActiveConnection(null)?.login, 'octodev');

    // User B logs in -> GitHub connection is ALREADY connected and usable!
    const userBConnections = gh.listConnections(sessB.account.id);
    assert.equal(userBConnections.length, 1);
    assert.equal(userBConnections[0].login, 'octodev');
    const reposForB = await gh.listRepos(userBConnections[0].id, sessB.account.id);
    assert.equal(reposForB.activeIdentity, 'octodev');
    assert.equal(reposForB.repos[0].fullName, 'octodev/demo-repo');

    // User A deletes their ShreyX account -> device GitHub connection STILL survives!
    auth.deleteAccount(sessA.account.id, 'PasswordA123');
    assert.equal(gh.listConnections(sessB.account.id).length, 1);

    // Test multiple GitHub identities & private account restriction (sharedAcrossAccounts = false)
    const conn2 = await gh.connectWithToken({
      token: 'ghp_valid_token_2',
      ownerAccountId: sessB.account.id,
      sharedAcrossAccounts: false,
    });
    assert.equal(gh.listConnections(sessB.account.id).length, 2);
    // When signed out (null account), restricted connection conn2 is hidden while shared conn1 stays visible
    const signedOutVisible = gh.listConnections(null);
    assert.equal(signedOutVisible.length, 1);
    assert.equal(signedOutVisible[0].id, conn.id);

    // Explicit disconnect removes vault secret & connection cleanly
    assert.equal(gh.disconnectConnection(conn2.id, sessB.account.id), true);
    assert.equal(gh.listConnections(sessB.account.id).length, 1);
  });

  it('supports one-click OAuth for any GitHub account (multi-account, PKCE, APP_URL callback, no hardcoded user)', async () => {
    const prevId = process.env.GITHUB_CLIENT_ID;
    const prevSecret = process.env.GITHUB_CLIENT_SECRET;
    const prevAppUrl = process.env.APP_URL;
    process.env.GITHUB_CLIENT_ID = 'test_oauth_client_id';
    process.env.GITHUB_CLIENT_SECRET = 'test_oauth_client_secret';
    process.env.APP_URL = 'https://shreyx-demo.run.app';

    try {
      const db = new ShreyXDatabase(':memory:');
      const vault = new CredentialVault({ memoryOnly: true });
      const device = new DeviceManager({ memoryOnly: true, osUserProfile: 'os-multi' });

      const mockFetch = (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        if (url === 'https://github.com/login/oauth/access_token') {
          const body = JSON.parse(String(init?.body ?? '{}')) as { code?: string };
          const token = body.code === 'code_bob' ? 'gho_bob_token' : 'gho_alice_token';
          return new Response(JSON.stringify({ access_token: token }), { status: 200 });
        }
        const headers = (init?.headers ?? {}) as Record<string, string>;
        const token = (headers.Authorization || '').replace(/^Bearer\s+/i, '').trim();
        if (url.endsWith('/user')) {
          const user =
            token === 'gho_bob_token'
              ? { id: 2002, login: 'bob-dev', name: 'Bob Dev' }
              : { id: 2001, login: 'alice-dev', name: 'Alice Dev' };
          return new Response(JSON.stringify(user), {
            status: 200,
            headers: { 'x-oauth-scopes': 'repo, read:user' },
          });
        }
        if (url.includes('/user/orgs')) {
          return new Response(JSON.stringify([]), { status: 200 });
        }
        return new Response(JSON.stringify({}), { status: 200 });
      }) as typeof fetch;

      const gh = new DeviceGitHubService(db.getRawDb(), vault, device, { fetchImpl: mockFetch });

      const cfg = gh.getOAuthConfigStatus('http://localhost:3000');
      assert.equal(cfg.oauthWebFlowConfigured, true);
      assert.equal(cfg.callbackUrls[0], 'https://shreyx-demo.run.app/auth/github/callback');

      // First GitHub account connects via OAuth (empty origin resolves from APP_URL)
      const start1 = gh.startOAuthFlow({ origin: '', ownerAccountId: 'acc_1' });
      const u1 = new URL(start1.authorizeUrl);
      assert.equal(u1.searchParams.get('redirect_uri'), 'https://shreyx-demo.run.app/auth/github/callback');
      assert.equal(u1.searchParams.get('allow_signup'), 'true');
      assert.equal(u1.searchParams.get('code_challenge_method'), 'S256');
      const connAlice = await gh.completeOAuthCallback('code_alice', start1.state);
      assert.equal(connAlice.login, 'alice-dev');

      // Second completely different GitHub account connects via OAuth with selectAccount prompt
      const start2 = gh.startOAuthFlow({
        origin: '',
        ownerAccountId: 'acc_1',
        selectAccount: true,
      });
      const u2 = new URL(start2.authorizeUrl);
      assert.equal(u2.searchParams.get('prompt'), 'select_account');
      const connBob = await gh.completeOAuthCallback('code_bob', start2.state);
      assert.equal(connBob.login, 'bob-dev');

      // Both GitHub accounts exist simultaneously and can be switched freely
      const all = gh.listConnections('acc_1');
      assert.equal(all.length, 2);
      assert.ok(all.some((c) => c.login === 'alice-dev'));
      assert.ok(all.some((c) => c.login === 'bob-dev'));
    } finally {
      if (prevId === undefined) delete process.env.GITHUB_CLIENT_ID;
      else process.env.GITHUB_CLIENT_ID = prevId;
      if (prevSecret === undefined) delete process.env.GITHUB_CLIENT_SECRET;
      else process.env.GITHUB_CLIENT_SECRET = prevSecret;
      if (prevAppUrl === undefined) delete process.env.APP_URL;
      else process.env.APP_URL = prevAppUrl;
    }
  });

  it('auto-provisions public multi-account GitHub App via Manifest Flow with zero env secrets and hands off directly to OAuth', async () => {
    const prevId = process.env.GITHUB_CLIENT_ID;
    const prevSecret = process.env.GITHUB_CLIENT_SECRET;
    delete process.env.GITHUB_CLIENT_ID;
    delete process.env.GITHUB_CLIENT_SECRET;

    try {
      const db = new ShreyXDatabase(':memory:');
      const vault = new CredentialVault({ memoryOnly: true });
      const device = new DeviceManager({ memoryOnly: true, osUserProfile: 'os-manifest' });

      const mockFetch = (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        if (url === 'https://api.github.com/app-manifests/manifest_code_123/conversions') {
          return new Response(
            JSON.stringify({
              client_id: 'Iv1.manifestclient999',
              client_secret: 'manifest_secret_xyz',
              slug: 'shreyx-code-abc123',
              html_url: 'https://github.com/apps/shreyx-code-abc123',
            }),
            { status: 201 }
          );
        }
        if (url === 'https://github.com/login/oauth/access_token') {
          const body = JSON.parse(String(init?.body ?? '{}')) as { client_id?: string; code?: string };
          assert.equal(body.client_id, 'Iv1.manifestclient999');
          const token = body.code === 'oauth_code_2' ? 'ghu_user_two' : 'ghu_user_one';
          return new Response(JSON.stringify({ access_token: token }), { status: 200 });
        }
        const headers = (init?.headers ?? {}) as Record<string, string>;
        const token = (headers.Authorization || '').replace(/^Bearer\s+/i, '').trim();
        if (url.endsWith('/user')) {
          const user =
            token === 'ghu_user_two'
              ? { id: 3002, login: 'second-user', name: 'Second User' }
              : { id: 3001, login: 'first-user', name: 'First User' };
          return new Response(JSON.stringify(user), { status: 200 });
        }
        if (url.includes('/user/orgs')) {
          return new Response(JSON.stringify([]), { status: 200 });
        }
        return new Response(JSON.stringify({}), { status: 200 });
      }) as typeof fetch;

      const gh = new DeviceGitHubService(db.getRawDb(), vault, device, { fetchImpl: mockFetch });
      assert.equal(gh.isOAuthConfigured(), false);

      // 1. Start zero-setup manifest flow
      const manifestStart = gh.startManifestRegistrationFlow({
        origin: 'https://ais-dev-example.run.app',
        ownerAccountId: 'acc_1',
      });
      assert.ok(manifestStart.actionUrl.startsWith('https://github.com/settings/apps/new?state='));
      const parsedManifest = JSON.parse(manifestStart.manifestJson) as {
        public: boolean;
        request_oauth_on_install: boolean;
        callback_urls: string[];
        redirect_url: string;
      };
      assert.equal(parsedManifest.public, true);
      assert.equal(parsedManifest.request_oauth_on_install, true);
      assert.ok(parsedManifest.callback_urls.includes('https://ais-dev-example.run.app/auth/github/callback'));
      assert.ok(parsedManifest.callback_urls.includes('https://ais-pre-example.run.app/auth/github/callback'));
      assert.equal(parsedManifest.redirect_url, 'https://ais-dev-example.run.app/auth/github/manifest/callback');

      // 2. Complete manifest conversion -> persists encrypted credentials & immediately starts OAuth with same flowId
      assert.equal(gh.getOAuthFlowStatus(manifestStart.flowId)?.status, 'pending');
      const converted = await gh.completeManifestCallback('manifest_code_123', manifestStart.state);
      assert.equal(gh.isOAuthConfigured(), true);
      assert.equal(converted.appSlug, 'shreyx-code-abc123');
      assert.equal(converted.flowId, manifestStart.flowId);
      assert.equal(converted.oauth.flowId, manifestStart.flowId);
      assert.ok(converted.oauth.authorizeUrl.startsWith('https://github.com/login/oauth/authorize?'));

      // 3. First user completes OAuth & server marks flow connected for parent polling
      const flowIdForState = gh.getFlowIdForState(converted.oauth.state);
      assert.equal(flowIdForState, manifestStart.flowId);
      const conn1 = await gh.completeOAuthCallback('oauth_code_1', converted.oauth.state);
      assert.equal(conn1.login, 'first-user');
      gh.markOAuthFlowStatus(flowIdForState, { status: 'connected', login: conn1.login });
      assert.equal(gh.getOAuthFlowStatus(manifestStart.flowId)?.status, 'connected');
      assert.equal(gh.getOAuthFlowStatus(manifestStart.flowId)?.login, 'first-user');

      // 4. Second completely different user connects directly in 1 click using vault-stored app credentials
      const directOAuth = gh.startOAuthFlow({
        origin: 'https://ais-dev-example.run.app',
        ownerAccountId: 'acc_1',
        selectAccount: true,
      });
      const conn2 = await gh.completeOAuthCallback('oauth_code_2', directOAuth.state);
      assert.equal(conn2.login, 'second-user');
      assert.equal(gh.listConnections('acc_1').length, 2);
    } finally {
      if (prevId !== undefined) process.env.GITHUB_CLIENT_ID = prevId;
      if (prevSecret !== undefined) process.env.GITHUB_CLIENT_SECRET = prevSecret;
    }
  });
});
