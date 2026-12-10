import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { ShreyXDatabase } from '../db';
import { CredentialVault } from '../freeFinder/vault';
import { DeviceManager } from '../device/deviceManager';
import { AuthService } from '../auth/authService';
import { DeviceGitHubService } from '../github/githubService';
import { GitHubCapabilityLayer } from '../github/githubCapabilities';
import {
  buildGitHubMcpHeaders,
  DEFAULT_GITHUB_MCP_TOOLSETS,
  GITHUB_MCP_REGISTRY_NAME,
  GITHUB_MCP_TOOLSETS,
  normalizeGitHubToolsets,
} from '../github/githubMcpConfig';
import { McpService } from '../mcp/mcpService';
import { CURATED_MCP_SERVERS, McpRegistryClient } from '../mcp/registryClient';
import { MCP_MARKETPLACE_CATEGORIES } from '../mcp/types';
import { PluginService } from '../plugins/pluginService';
import { ConnectionManager } from './connectionManager';
import { ToolEngine } from '../toolEngine';

function createTestEnv() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shreyx-conn-test-'));
  const db = new ShreyXDatabase(path.join(tmpDir, 'shreyx.db'));
  const vault = new CredentialVault({ dataDir: tmpDir });
  const deviceManager = new DeviceManager({ dataDir: tmpDir });
  const rawDb = db.getRawDb();
  const authService = new AuthService(rawDb, deviceManager);
  const pluginService = new PluginService(rawDb);
  return { tmpDir, db, rawDb, vault, deviceManager, authService, pluginService };
}

function startMockMcpHttpServer(expectedToken?: string): Promise<{
  server: http.Server;
  url: string;
  receivedHeaders: Array<Record<string, string | string[] | undefined>>;
}> {
  const receivedHeaders: Array<Record<string, string | string[] | undefined>> = [];

  const server = http.createServer((req, res) => {
    receivedHeaders.push(req.headers);

    if (expectedToken) {
      const auth = req.headers.authorization;
      if (auth !== `Bearer ${expectedToken}`) {
        res.statusCode = 401;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ error: 'Unauthorized' }));
        return;
      }
    }

    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const bodyStr = Buffer.concat(chunks).toString('utf8');
      let rpc: { id?: number | string; method?: string; params?: Record<string, unknown> } = {};
      try {
        rpc = bodyStr ? JSON.parse(bodyStr) : {};
      } catch {
        res.statusCode = 400;
        res.end();
        return;
      }

      res.setHeader('Content-Type', 'application/json');
      if (rpc.method === 'initialize') {
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: rpc.id ?? 1,
            result: {
              protocolVersion: '2025-03-26',
              serverInfo: { name: 'mock-github-mcp', version: '1.0.0' },
              capabilities: { tools: {} },
            },
          })
        );
        return;
      }

      if (rpc.method === 'notifications/initialized') {
        res.statusCode = 202;
        res.end();
        return;
      }

      if (rpc.method === 'tools/list') {
        const toolsetsHeader = String(req.headers['x-mcp-toolsets'] || '');
        const readOnly = req.headers['x-mcp-readonly'] === 'true';
        const tools: Array<{ name: string; description: string; inputSchema: Record<string, unknown> }> = [
          {
            name: 'list_issues',
            description: 'List issues in a GitHub repository',
            inputSchema: { type: 'object', properties: { owner: { type: 'string' }, repo: { type: 'string' } } },
          },
          {
            name: 'get_file_contents',
            description: 'Read a file from GitHub',
            inputSchema: { type: 'object', properties: { owner: { type: 'string' }, repo: { type: 'string' }, path: { type: 'string' } } },
          },
        ];
        if (!readOnly && toolsetsHeader.includes('pull_requests')) {
          tools.push({
            name: 'create_pull_request',
            description: 'Create a pull request',
            inputSchema: { type: 'object', properties: { title: { type: 'string' } } },
          });
        }
        res.end(JSON.stringify({ jsonrpc: '2.0', id: rpc.id ?? 2, result: { tools } }));
        return;
      }

      if (rpc.method === 'resources/list') {
        res.end(JSON.stringify({ jsonrpc: '2.0', id: rpc.id ?? 3, result: { resources: [] } }));
        return;
      }

      if (rpc.method === 'tools/call') {
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: rpc.id ?? 4,
            result: {
              content: [{ type: 'text', text: JSON.stringify({ invoked: rpc.params?.name ?? 'unknown', ok: true }) }],
            },
          })
        );
        return;
      }

      res.statusCode = 404;
      res.end(JSON.stringify({ error: 'Unknown RPC method' }));
    });
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      assert.ok(addr && typeof addr === 'object');
      resolve({ server, url: `http://127.0.0.1:${addr.port}/mcp`, receivedHeaders });
    });
  });
}

test('GitHub MCP toolset config covers all official toolsets and builds X-MCP headers cleanly', () => {
  assert.ok(GITHUB_MCP_TOOLSETS.length >= 20, 'Expected at least 20 official GitHub MCP toolsets');
  assert.ok(DEFAULT_GITHUB_MCP_TOOLSETS.includes('repos'));
  assert.ok(DEFAULT_GITHUB_MCP_TOOLSETS.includes('pull_requests'));
  assert.ok(DEFAULT_GITHUB_MCP_TOOLSETS.includes('actions'));
  assert.ok(DEFAULT_GITHUB_MCP_TOOLSETS.includes('code_security'));

  const normalized = normalizeGitHubToolsets(['repos', 'issues', 'invalid_toolset', 'repos']);
  assert.deepEqual(normalized, ['repos', 'issues']);

  const headers = buildGitHubMcpHeaders({ toolsets: ['repos', 'issues'], readOnly: true, insiders: true });
  assert.equal(headers['X-MCP-Toolsets'], 'repos,issues');
  assert.equal(headers['X-MCP-Readonly'], 'true');
  assert.equal(headers['X-MCP-Insiders'], 'true');
});

test('GitHub OAuth PKCE + token refresh + auto GitHub MCP provisioning + device persistence across logout & account switch', async () => {
  const prevClientId = process.env.GITHUB_CLIENT_ID;
  const prevClientSecret = process.env.GITHUB_CLIENT_SECRET;
  process.env.GITHUB_CLIENT_ID = 'gh_test_client_id';
  process.env.GITHUB_CLIENT_SECRET = 'gh_test_client_secret';

  const { tmpDir, db, rawDb, vault, deviceManager, authService, pluginService } = createTestEnv();
  const mockMcp = await startMockMcpHttpServer('gho_initial_token');
  let capturedTokenBody = '';
  let capturedRefreshBody = '';
  let revokedToken = false;

  const mockFetch: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;

    // Pass through local mock MCP HTTP server calls
    if (url.startsWith('http://127.0.0.1:')) {
      return fetch(input, init);
    }

    if (url === 'https://github.com/login/oauth/access_token') {
      const bodyStr = String(init?.body ?? '');
      const parsed = JSON.parse(bodyStr) as Record<string, string>;
      if (parsed.grant_type === 'refresh_token') {
        capturedRefreshBody = bodyStr;
        return new Response(
          JSON.stringify({
            access_token: 'gho_refreshed_token',
            refresh_token: 'ghr_rotated_refresh',
            expires_in: 28800,
            scope: 'repo,read:user,user:email,read:org,workflow',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      capturedTokenBody = bodyStr;
      return new Response(
        JSON.stringify({
          access_token: 'gho_initial_token',
          refresh_token: 'ghr_initial_refresh',
          expires_in: 3600,
          scope: 'repo,read:user,user:email,read:org,workflow',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    if (url === 'https://api.github.com/user') {
      return new Response(
        JSON.stringify({
          id: 4242,
          login: 'octodev',
          name: 'Octo Developer',
          email: 'octo@example.com',
          avatar_url: 'https://avatars.githubusercontent.com/u/4242',
          html_url: 'https://github.com/octodev',
        }),
        {
          status: 200,
          headers: {
            'Content-Type': 'application/json',
            'x-oauth-scopes': 'repo, read:user, read:org, workflow',
          },
        }
      );
    }

    if (url === 'https://api.github.com/user/orgs') {
      return new Response(
        JSON.stringify([{ id: 99, login: 'shreyx-labs', avatar_url: '' }]),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    if (url.startsWith('https://api.github.com/user/repos')) {
      return new Response(
        JSON.stringify([
          {
            id: 1001,
            name: 'shreyx-code',
            full_name: 'octodev/shreyx-code',
            private: true,
            default_branch: 'main',
            description: 'AI coding agent',
            html_url: 'https://github.com/octodev/shreyx-code',
            clone_url: 'https://github.com/octodev/shreyx-code.git',
            ssh_url: 'git@github.com:octodev/shreyx-code.git',
            language: 'TypeScript',
            stargazers_count: 120,
            open_issues_count: 3,
            updated_at: new Date().toISOString(),
            owner: { login: 'octodev', type: 'User' },
            permissions: { admin: true, push: true, pull: true },
          },
        ]),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    if (url === 'https://api.github.com/applications/gh_test_client_id/token' && init?.method === 'DELETE') {
      revokedToken = true;
      return new Response(null, { status: 204 });
    }

    return new Response(JSON.stringify({ message: `Unhandled URL ${url}` }), { status: 404 });
  };

  try {
    const githubService = new DeviceGitHubService(rawDb, vault, deviceManager, { fetchImpl: mockFetch });
    const mcpService = new McpService(rawDb, vault, deviceManager, { fetchImpl: mockFetch });
    const manager = new ConnectionManager(db, vault, githubService, mcpService, pluginService);

    // Sign up & verify Account A
    const accA = authService.signUp({
      email: 'alice@shreyx.dev',
      password: 'StrongPassword!123',
      displayName: 'Alice',
    });
    const sessionA = authService.verifyEmail({
      email: 'alice@shreyx.dev',
      code: accA.verification.devCodePreview,
      userAgent: 'TestAgent',
    });

    // 1. Start OAuth flow with PKCE
    const started = githubService.startOAuthFlow({
      origin: 'https://example.shreyx.app',
      ownerAccountId: accA.account.id,
      sharedAcrossAccounts: true,
    });
    const authUrl = new URL(started.authorizeUrl);
    assert.equal(authUrl.searchParams.get('code_challenge_method'), 'S256');
    assert.ok(authUrl.searchParams.get('code_challenge'), 'PKCE code_challenge must be present');
    assert.equal(authUrl.searchParams.get('redirect_uri'), 'https://example.shreyx.app/auth/github/callback');

    // 2. Complete OAuth callback and verify PKCE code_verifier was sent
    const completed = await githubService.completeOAuthCallback('oauth_code_123', started.state);
    assert.equal(completed.login, 'octodev');
    assert.equal(completed.hasRefreshToken, true);
    const tokenReq = JSON.parse(capturedTokenBody) as Record<string, string>;
    assert.ok(tokenReq.code_verifier, 'code_verifier must be submitted in token exchange');
    const expectedChallenge = crypto.createHash('sha256').update(tokenReq.code_verifier).digest('base64url');
    assert.equal(expectedChallenge, authUrl.searchParams.get('code_challenge'));

    // 3. Finalize connection -> discovers repos + auto-provisions official GitHub MCP at device scope
    const summary = await manager.finalizeGitHubConnection(completed.id, accA.account.id, {
      remoteUrlOverride: mockMcp.url,
      allowLocalhost: true,
    });
    assert.equal(summary.discoveredRepoCount, 1);
    assert.equal(summary.mcp.status, 'connected');
    assert.equal(summary.mcp.toolCount, 3); // list_issues, get_file_contents, create_pull_request
    assert.ok(mockMcp.receivedHeaders.some((h) => String(h['x-mcp-toolsets'] || '').includes('pull_requests')));

    // 4. Configure GitHub MCP toolsets to read-only via ConnectionManager
    assert.ok(summary.mcp.serverId);
    const updatedMcp = await manager.configure(
      'mcp',
      summary.mcp.serverId,
      { toolsets: ['repos', 'issues'], readOnly: true },
      { currentAccountId: accA.account.id }
    );
    assert.equal(updatedMcp.ok, true);
    assert.ok(mockMcp.receivedHeaders.some((h) => h['x-mcp-readonly'] === 'true'));

    // 5. Device-level persistence across logout & switching to Account B
    authService.signOut(sessionA.session.id);
    const accB = await authService.signUp({
      email: 'bob@shreyx.dev',
      password: 'AnotherStrongPassword!123',
      displayName: 'Bob',
    });

    const ghSeenByB = githubService.listConnections(accB.account.id);
    assert.equal(ghSeenByB.length, 1);
    assert.equal(ghSeenByB[0].login, 'octodev');

    const mcpSeenByB = mcpService.listInstalled({ accountId: accB.account.id });
    assert.ok(mcpSeenByB.some((s) => s.registryName === GITHUB_MCP_REGISTRY_NAME && s.scope === 'device'));

    // 6. Token refresh via ConnectionManager
    const refreshed = await manager.refresh('github', completed.id, { currentAccountId: accB.account.id });
    assert.equal(refreshed.ok, true);
    assert.ok(capturedRefreshBody.includes('ghr_initial_refresh'));
    const activeTokenAfterRefresh = await githubService.getActiveToken(accB.account.id);
    assert.equal(activeTokenAfterRefresh?.token, 'gho_refreshed_token');

    // 7. Unified health inspection
    const health = manager.inspectHealth({ currentAccountId: accB.account.id });
    assert.equal(health.countsByKind.github.connected, 1);
    assert.equal(health.countsByKind.mcp.total, 1);

    // 8. Revoke disconnects both GitHub & auto-provisioned GitHub MCP and calls GitHub revocation API
    const revoked = await manager.revoke('github', completed.id, { currentAccountId: accB.account.id });
    assert.equal(revoked.ok, true);
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(revokedToken, true, 'Best-effort GitHub OAuth revocation endpoint should be invoked');
    assert.equal(githubService.listConnections(accB.account.id).length, 0);
  } finally {
    mockMcp.server.close();
    if (prevClientId === undefined) delete process.env.GITHUB_CLIENT_ID;
    else process.env.GITHUB_CLIENT_ID = prevClientId;
    if (prevClientSecret === undefined) delete process.env.GITHUB_CLIENT_SECRET;
    else process.env.GITHUB_CLIENT_SECRET = prevClientSecret;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('GitHubCapabilityLayer executes REST & GraphQL, gates destructive ops, reports entitlements honestly, and integrates with ToolEngine', async () => {
  const { tmpDir, db, rawDb, vault, deviceManager } = createTestEnv();

  const mockFetch: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;

    if (url === 'https://api.github.com/user') {
      return new Response(
        JSON.stringify({ id: 7, login: 'shrey', name: 'Shrey', email: 'shrey@example.com', avatar_url: '', html_url: '' }),
        { status: 200, headers: { 'Content-Type': 'application/json', 'x-oauth-scopes': 'repo, workflow' } }
      );
    }
    if (url === 'https://api.github.com/user/orgs') {
      return new Response(JSON.stringify([]), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (url.startsWith('https://api.github.com/repos/shrey/demo/issues')) {
      return new Response(
        JSON.stringify([{ number: 12, title: 'Fix OAuth PKCE', state: 'open', labels: [], user: { login: 'shrey' } }]),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.startsWith('https://api.github.com/repos/shrey/demo/code-scanning/alerts')) {
      return new Response(
        JSON.stringify({ message: 'Advanced Security must be enabled for this repository to use code scanning.' }),
        { status: 403, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url === 'https://api.github.com/repos/shrey/demo/pulls/42/merge' && init?.method === 'PUT') {
      return new Response(JSON.stringify({ merged: true, sha: 'abc123' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url === 'https://api.github.com/graphql') {
      return new Response(
        JSON.stringify({
          data: {
            repository: {
              discussions: {
                nodes: [{ number: 5, title: 'Architecture RFC', category: { name: 'Ideas' } }],
              },
            },
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return new Response(JSON.stringify({ message: `Not found: ${url}` }), { status: 404 });
  };

  try {
    const githubService = new DeviceGitHubService(rawDb, vault, deviceManager, { fetchImpl: mockFetch });
    const mcpService = new McpService(rawDb, vault, deviceManager, { fetchImpl: mockFetch });
    const capabilities = new GitHubCapabilityLayer(githubService, mcpService, { fetchImpl: mockFetch });

    await githubService.connectWithToken({
      token: 'github_pat_mock_token_123456',
      authMethod: 'fine_grained_pat',
      sharedAcrossAccounts: true,
    });

    // Read-only REST action
    const issues = await capabilities.execute('list_issues', { owner: 'shrey', repo: 'demo' }, { currentAccountId: null });
    assert.equal(issues.ok, true);
    assert.equal(issues.via, 'github_rest');

    // GraphQL Discussions action
    const discussions = await capabilities.execute(
      'list_discussions',
      { owner: 'shrey', repo: 'demo' },
      { currentAccountId: null }
    );
    assert.equal(discussions.ok, true);
    assert.equal(discussions.via, 'github_graphql');

    // Entitlement-gated Code Scanning alert reports honestly
    const codeScan = await capabilities.execute(
      'list_code_scanning_alerts',
      { owner: 'shrey', repo: 'demo' },
      { currentAccountId: null }
    );
    assert.equal(codeScan.ok, false);
    assert.equal(codeScan.entitlementRequired, true);

    // Destructive merge blocked without explicit confirmation
    const blockedMerge = await capabilities.execute(
      'merge_pull_request',
      { owner: 'shrey', repo: 'demo', pullNumber: 42 },
      { currentAccountId: null }
    );
    assert.equal(blockedMerge.ok, false);
    assert.equal(blockedMerge.requiresConfirmation, true);

    // Destructive merge succeeds once confirmed
    const allowedMerge = await capabilities.execute(
      'merge_pull_request',
      { owner: 'shrey', repo: 'demo', pullNumber: 42 },
      { currentAccountId: null, confirmedDestructive: true }
    );
    assert.equal(allowedMerge.ok, true);

    // ToolEngine exposes github_capabilities & github_action on demand
    const toolEngine = new ToolEngine();
    toolEngine.setGitHubBridge(capabilities);
    const defs = toolEngine.getDynamicTools();
    assert.ok(defs.some((d) => d.name === 'github_capabilities'));
    assert.ok(defs.some((d) => d.name === 'github_action'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Official MCP Registry covers all 12 categories and ConnectionManager one-click connect handles auth, approval, and OAuth gates', async () => {
  const { tmpDir, db, rawDb, vault, deviceManager, pluginService } = createTestEnv();
  const mockMcp = await startMockMcpHttpServer();

  // Offline-safe fetch returning empty live registry so curated 12-category catalog is tested deterministically
  const mockFetch: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.startsWith('http://127.0.0.1:')) {
      return fetch(input, init);
    }
    return new Response(JSON.stringify({ servers: [], metadata: {} }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };

  try {
    const registry = new McpRegistryClient({ fetchImpl: mockFetch });
    const browse = await registry.browse({ forceRefresh: true });

    // Every one of the 12 requested categories must exist and contain at least one server
    assert.equal(MCP_MARKETPLACE_CATEGORIES.length, 12);
    assert.deepEqual(browse.categories, [...MCP_MARKETPLACE_CATEGORIES]);
    for (const cat of MCP_MARKETPLACE_CATEGORIES) {
      const count = CURATED_MCP_SERVERS.filter((s) => s.category === cat).length;
      assert.ok(count >= 1, `Expected at least 1 curated MCP server in category "${cat}"`);
    }

    // Pricing disclosure must be present on every server
    for (const srv of browse.servers) {
      assert.ok(
        [
          'FREE_OPEN_SOURCE',
          'FREE_HOSTED',
          'RECURRING_FREE_QUOTA',
          'USER_SUBSCRIPTION',
          'PAID_API',
          'TRIAL',
          'LOCAL_SELF_HOSTED',
          'UNVERIFIED_PRICING',
        ].includes(srv.pricingClass),
        `Invalid pricing on ${srv.title}`
      );
      assert.ok(srv.pricingNote.length > 0);
    }

    const githubService = new DeviceGitHubService(rawDb, vault, deviceManager, { fetchImpl: mockFetch });
    const mcpService = new McpService(rawDb, vault, deviceManager, { fetchImpl: mockFetch });
    const manager = new ConnectionManager(db, vault, githubService, mcpService, pluginService);

    // 1. Official GitHub MCP without GitHub connected -> prompts GitHub OAuth
    const ghItem = CURATED_MCP_SERVERS.find((s) => s.registryName === GITHUB_MCP_REGISTRY_NAME)!;
    const ghConnect = await manager.connect('mcp', { registryItem: ghItem, scope: 'device' });
    assert.equal(ghConnect.nextAction, 'oauth_popup');

    // 2. Credential-required remote server -> prompts for credential first
    const credItem = CURATED_MCP_SERVERS.find(
      (s) => s.transport !== 'stdio' && (s.authType === 'bearer' || s.authType === 'api_key')
    );
    assert.ok(credItem, 'Expected a credential-required remote MCP server in curated catalog');
    const credGate = await manager.connect('mcp', { registryItem: credItem, scope: 'device' });
    assert.equal(credGate.nextAction, 'credential_required');

    // 3. Local stdio server -> prompts for command approval first
    const stdioItem = CURATED_MCP_SERVERS.find((s) => s.transport === 'stdio' && s.authType === 'none');
    assert.ok(stdioItem, 'Expected a zero-auth local stdio MCP server in curated catalog');
    const cmdGate = await manager.connect('mcp', { registryItem: stdioItem, scope: 'device' });
    assert.equal(cmdGate.nextAction, 'command_approval_required');

    // 4. Zero-auth remote server -> connects immediately via Streamable HTTP
    const installedZeroAuth = mcpService.addServer({
      name: 'Local Mock Docs MCP',
      transport: 'streamable-http',
      remoteUrl: mockMcp.url,
      authType: 'none',
      scope: 'device',
      allowLocalhost: true,
    });
    const connected = await manager.connect('mcp', { id: installedZeroAuth.id });
    assert.equal(connected.ok, true);
    assert.equal(connected.status, 'connected');
  } finally {
    mockMcp.server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
