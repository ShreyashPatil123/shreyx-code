import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { DatabaseSync } from 'node:sqlite';
import type { CredentialVault } from '../freeFinder/vault';
import { deviceVaultUserKey, type DeviceManager } from '../device/deviceManager';
import { getGitStatus } from '../gitManager';
import { redactSecrets } from '../sandbox';
import type {
  DeviceGitHubConnection,
  GitHubAuthMethod,
  GitHubDeviceFlowStart,
  GitHubIssueSummary,
  GitHubOAuthConfigStatus,
  GitHubOrganizationSummary,
  GitHubPullRequestSummary,
  GitHubReleaseSummary,
  GitHubRepoSummary,
  GitHubWorkflowRunSummary,
} from './types';

const execFileAsync = promisify(execFile);

const GITHUB_API_BASE = 'https://api.github.com';

function nowIso(): string {
  return new Date().toISOString();
}

interface PendingOAuthState {
  state: string;
  flowId: string;
  codeVerifier: string;
  createdAt: number;
  ownerAccountId: string | null;
  sharedAcrossAccounts: boolean;
  redirectUri: string;
}

interface PendingDeviceFlow {
  flowId: string;
  deviceCode: string;
  userCode: string;
  verificationUri: string;
  interval: number;
  expiresAt: number;
  ownerAccountId: string | null;
  sharedAcrossAccounts: boolean;
}

interface PendingManifestState {
  state: string;
  flowId: string;
  createdAt: number;
  origin: string;
  ownerAccountId: string | null;
  sharedAcrossAccounts: boolean;
  selectAccount: boolean;
}

export interface GitHubOAuthFlowStatus {
  flowId: string;
  status: 'pending' | 'connected' | 'error';
  login?: string;
  discoveredRepoCount?: number;
  mcpStatus?: string;
  mcpToolCount?: number;
  error?: string;
  updatedAt: number;
}

export class GitHubError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number = 400,
    public readonly code: string = 'GITHUB_ERROR',
    public readonly requiresConfirmation: boolean = false
  ) {
    super(message);
    this.name = 'GitHubError';
  }
}

export class DeviceGitHubService {
  private pendingStates = new Map<string, PendingOAuthState>();
  private pendingManifestStates = new Map<string, PendingManifestState>();
  private oauthFlowStatuses = new Map<string, GitHubOAuthFlowStatus>();
  private pendingDeviceFlows = new Map<string, PendingDeviceFlow>();
  private fetchImpl: typeof fetch;
  private onAudit?: (action: string, outcome: 'success' | 'error' | 'blocked', details: Record<string, unknown>) => void;

  constructor(
    private db: DatabaseSync,
    private vault: CredentialVault,
    private deviceManager: DeviceManager,
    options?: {
      fetchImpl?: typeof fetch;
      onAudit?: (action: string, outcome: 'success' | 'error' | 'blocked', details: Record<string, unknown>) => void;
    }
  ) {
    this.fetchImpl = options?.fetchImpl ?? fetch;
    this.onAudit = options?.onAudit;
    this.migrate();
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS device_github_connections (
        id TEXT PRIMARY KEY,
        os_user_profile TEXT NOT NULL,
        github_user_id TEXT NOT NULL,
        login TEXT NOT NULL,
        name TEXT NOT NULL DEFAULT '',
        email TEXT,
        avatar_url TEXT NOT NULL DEFAULT '',
        profile_url TEXT NOT NULL DEFAULT '',
        auth_method TEXT NOT NULL,
        scopes_json TEXT NOT NULL DEFAULT '[]',
        orgs_json TEXT NOT NULL DEFAULT '[]',
        shared_across_accounts INTEGER NOT NULL DEFAULT 1,
        owner_account_id TEXT,
        is_active INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'connected',
        last_error TEXT,
        last_verified_at TEXT NOT NULL,
        token_expires_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(os_user_profile, github_user_id)
      );

      CREATE INDEX IF NOT EXISTS idx_device_github_os_user ON device_github_connections(os_user_profile);
    `);

    const cols = this.db.prepare('PRAGMA table_info(device_github_connections)').all() as Array<{ name: string }>;
    if (!cols.some((c) => c.name === 'token_expires_at')) {
      this.db.exec('ALTER TABLE device_github_connections ADD COLUMN token_expires_at TEXT');
    }
  }

  private audit(action: string, outcome: 'success' | 'error' | 'blocked', details: Record<string, unknown>): void {
    this.onAudit?.(action, outcome, details);
  }

  private vaultUser(): string {
    return deviceVaultUserKey(this.deviceManager.getOsUserProfile());
  }

  private vaultProviderKey(connectionId: string): string {
    return `github::${connectionId}`;
  }

  private vaultRefreshKey(connectionId: string): string {
    return `github_refresh::${connectionId}`;
  }

  private mapRow(row: Record<string, unknown>): DeviceGitHubConnection {
    const id = String(row.id);
    const meta = this.vault.getMetadata(this.vaultProviderKey(id), this.vaultUser());
    const hasRefresh = this.vault.hasSecret(this.vaultRefreshKey(id), this.vaultUser());
    return {
      id,
      osUserProfile: String(row.os_user_profile),
      githubUserId: String(row.github_user_id),
      login: String(row.login),
      name: String(row.name || row.login),
      email: row.email ? String(row.email) : null,
      avatarUrl: String(row.avatar_url || ''),
      profileUrl: String(row.profile_url || `https://github.com/${String(row.login)}`),
      authMethod: String(row.auth_method) as GitHubAuthMethod,
      scopes: JSON.parse(String(row.scopes_json || '[]')),
      organizations: JSON.parse(String(row.orgs_json || '[]')),
      sharedAcrossAccounts: Boolean(row.shared_across_accounts),
      ownerAccountId: row.owner_account_id ? String(row.owner_account_id) : null,
      isActive: Boolean(row.is_active),
      status: String(row.status || 'connected') as DeviceGitHubConnection['status'],
      lastError: row.last_error ? String(row.last_error) : null,
      lastVerifiedAt: String(row.last_verified_at),
      tokenExpiresAt: row.token_expires_at ? String(row.token_expires_at) : null,
      hasRefreshToken: hasRefresh,
      maskedToken: meta?.maskedCredential ?? '••••••••',
      storageBackend: meta?.storageBackend ?? this.vault.getStorageBackend(),
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  private getOAuthClientCredentials(): {
    clientId: string;
    clientSecret: string;
    appSlug: string | null;
    source: 'env' | 'manifest';
  } | null {
    const envClientId = process.env.GITHUB_CLIENT_ID?.trim();
    const envClientSecret = process.env.GITHUB_CLIENT_SECRET?.trim();
    if (envClientId && envClientSecret) {
      return {
        clientId: envClientId,
        clientSecret: envClientSecret,
        appSlug: process.env.GITHUB_APP_SLUG?.trim() || null,
        source: 'env',
      };
    }

    const userKey = this.vaultUser();
    const storedClientId = this.vault.getSecret('github_oauth_app::client_id', userKey)?.secret?.trim();
    const storedClientSecret = this.vault.getSecret('github_oauth_app::client_secret', userKey)?.secret?.trim();
    if (storedClientId && storedClientSecret) {
      const storedSlug = this.vault.getSecret('github_oauth_app::slug', userKey)?.secret?.trim() || null;
      return {
        clientId: storedClientId,
        clientSecret: storedClientSecret,
        appSlug: storedSlug,
        source: 'manifest',
      };
    }

    return null;
  }

  isOAuthConfigured(): boolean {
    return this.getOAuthClientCredentials() !== null;
  }

  getOAuthConfigStatus(origin?: string): GitHubOAuthConfigStatus {
    const creds = this.getOAuthClientCredentials();
    const clientIdOnly = creds?.clientId || process.env.GITHUB_CLIENT_ID?.trim();
    const base = (process.env.APP_URL?.trim() || origin || 'http://localhost:3000').replace(/\/$/, '');
    return {
      oauthWebFlowConfigured: Boolean(creds),
      deviceFlowConfigured: Boolean(clientIdOnly),
      githubAppSlug: creds?.appSlug ?? (process.env.GITHUB_APP_SLUG?.trim() || null),
      callbackUrls: [`${base}/auth/github/callback`],
    };
  }

  /**
   * Lists device-level GitHub connections for the current OS user profile.
   * Crucially: connections with `sharedAcrossAccounts = true` are available across ALL
   * ShreyX accounts and local offline mode on this device without re-authenticating.
   * Connections with `sharedAcrossAccounts = false` are visible only to `ownerAccountId`.
   */
  listConnections(currentAccountId: string | null): DeviceGitHubConnection[] {
    const osUser = this.deviceManager.getOsUserProfile();
    const rows = this.db
      .prepare('SELECT * FROM device_github_connections WHERE os_user_profile = ? ORDER BY is_active DESC, updated_at DESC')
      .all(osUser) as Array<Record<string, unknown>>;

    return rows
      .map((r) => this.mapRow(r))
      .filter((conn) => {
        if (conn.sharedAcrossAccounts) return true;
        if (!conn.ownerAccountId) return true;
        return currentAccountId !== null && conn.ownerAccountId === currentAccountId;
      });
  }

  getConnectionById(connectionId: string, currentAccountId: string | null): DeviceGitHubConnection | null {
    const visible = this.listConnections(currentAccountId);
    return visible.find((c) => c.id === connectionId) ?? null;
  }

  getActiveConnection(currentAccountId: string | null): DeviceGitHubConnection | null {
    const visible = this.listConnections(currentAccountId);
    return visible.find((c) => c.isActive) ?? visible[0] ?? null;
  }

  setActiveConnection(connectionId: string, currentAccountId: string | null): DeviceGitHubConnection {
    const target = this.getConnectionById(connectionId, currentAccountId);
    if (!target) {
      throw new GitHubError('GitHub connection not found or not accessible on this account.', 404, 'NOT_FOUND');
    }
    const osUser = this.deviceManager.getOsUserProfile();
    this.db.prepare('UPDATE device_github_connections SET is_active = 0 WHERE os_user_profile = ?').run(osUser);
    this.db
      .prepare('UPDATE device_github_connections SET is_active = 1, updated_at = ? WHERE id = ?')
      .run(nowIso(), connectionId);
    this.audit('github_set_active_identity', 'success', { connectionId, login: target.login });
    return this.getConnectionById(connectionId, currentAccountId)!;
  }

  updateSharingPolicy(
    connectionId: string,
    sharedAcrossAccounts: boolean,
    currentAccountId: string | null
  ): DeviceGitHubConnection {
    const target = this.getConnectionById(connectionId, currentAccountId);
    if (!target) {
      throw new GitHubError('GitHub connection not found.', 404, 'NOT_FOUND');
    }
    const ownerAccountId = !sharedAcrossAccounts ? (target.ownerAccountId ?? currentAccountId) : target.ownerAccountId;
    this.db
      .prepare(
        'UPDATE device_github_connections SET shared_across_accounts = ?, owner_account_id = ?, updated_at = ? WHERE id = ?'
      )
      .run(sharedAcrossAccounts ? 1 : 0, ownerAccountId, nowIso(), connectionId);
    this.audit('github_sharing_updated', 'success', {
      connectionId,
      login: target.login,
      sharedAcrossAccounts,
    });
    return this.getConnectionById(connectionId, currentAccountId)!;
  }

  private getTokenForConnection(connectionId: string, currentAccountId: string | null): {
    connection: DeviceGitHubConnection;
    token: string;
  } {
    const conn = this.getConnectionById(connectionId, currentAccountId);
    if (!conn) {
      throw new GitHubError('No authorized GitHub connection selected on this device.', 401, 'NOT_CONNECTED');
    }
    const secretObj = this.vault.getSecret(this.vaultProviderKey(conn.id), this.vaultUser());
    if (!secretObj?.secret) {
      this.db
        .prepare("UPDATE device_github_connections SET status = 'expired', last_error = ?, updated_at = ? WHERE id = ?")
        .run('Stored GitHub credential is missing or expired. Reconnect GitHub.', nowIso(), conn.id);
      throw new GitHubError('Stored GitHub credential is missing or expired. Reconnect GitHub.', 401, 'TOKEN_MISSING');
    }
    return { connection: conn, token: secretObj.secret };
  }

  /**
   * Returns the active device GitHub connection + live token, automatically refreshing
   * expiring GitHub App user tokens when a refresh token is stored in the device vault.
   */
  async getActiveToken(currentAccountId: string | null): Promise<{
    connection: DeviceGitHubConnection;
    token: string;
  } | null> {
    const active = this.getActiveConnection(currentAccountId);
    if (!active) return null;
    if (
      active.tokenExpiresAt &&
      active.hasRefreshToken &&
      new Date(active.tokenExpiresAt).getTime() - Date.now() < 5 * 60 * 1000
    ) {
      await this.refreshOAuthToken(active.id, currentAccountId).catch(() => {});
    }
    try {
      return this.getTokenForConnection(active.id, currentAccountId);
    } catch {
      return null;
    }
  }

  async refreshOAuthToken(connectionId: string, currentAccountId: string | null): Promise<DeviceGitHubConnection> {
    const conn = this.getConnectionById(connectionId, currentAccountId);
    if (!conn) throw new GitHubError('GitHub connection not found.', 404, 'NOT_FOUND');

    const refreshObj = this.vault.getSecret(this.vaultRefreshKey(conn.id), this.vaultUser());
    if (!refreshObj?.secret) {
      throw new GitHubError('This GitHub connection does not have a refresh token.', 400, 'NO_REFRESH_TOKEN');
    }

    const creds = this.getOAuthClientCredentials();
    if (!creds) {
      throw new GitHubError('GitHub OAuth credentials missing on server.', 500, 'OAUTH_NOT_CONFIGURED');
    }
    const { clientId, clientSecret } = creds;

    const res = await this.fetchImpl('https://github.com/login/oauth/access_token', {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        client_id: clientId,
        client_secret: clientSecret,
        grant_type: 'refresh_token',
        refresh_token: refreshObj.secret,
      }),
      signal: AbortSignal.timeout(15000),
    });

    const payload = (await res.json()) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
      error?: string;
      error_description?: string;
    };

    if (!payload.access_token) {
      this.db
        .prepare("UPDATE device_github_connections SET status = 'expired', last_error = ?, updated_at = ? WHERE id = ?")
        .run(payload.error_description || payload.error || 'Token refresh failed.', nowIso(), conn.id);
      throw new GitHubError(
        payload.error_description || payload.error || 'GitHub token refresh failed. Reconnect GitHub.',
        401,
        'REFRESH_FAILED'
      );
    }

    const expiresAt =
      typeof payload.expires_in === 'number' && payload.expires_in > 0
        ? new Date(Date.now() + payload.expires_in * 1000).toISOString()
        : null;

    this.vault.setSecret({
      providerId: this.vaultProviderKey(conn.id),
      userId: this.vaultUser(),
      secret: payload.access_token,
      authMethod: 'oauth_pkce',
      accountId: conn.login,
    });
    if (payload.refresh_token) {
      this.vault.setSecret({
        providerId: this.vaultRefreshKey(conn.id),
        userId: this.vaultUser(),
        secret: payload.refresh_token,
        authMethod: 'oauth_pkce',
        accountId: `${conn.login}:refresh`,
      });
    }

    const ts = nowIso();
    this.db
      .prepare(
        `UPDATE device_github_connections
         SET status = 'connected', last_error = NULL, token_expires_at = ?, last_verified_at = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(expiresAt, ts, ts, conn.id);

    this.audit('github_token_refreshed', 'success', { connectionId: conn.id, login: conn.login });
    return this.getConnectionById(conn.id, currentAccountId)!;
  }

  private async githubFetch<T>(
    token: string,
    apiPath: string,
    init: RequestInit = {}
  ): Promise<{ data: T; headers: Headers }> {
    const url = apiPath.startsWith('http') ? apiPath : `${GITHUB_API_BASE}${apiPath}`;
    const res = await this.fetchImpl(url, {
      ...init,
      headers: {
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'ShreyX-Code/1.0',
        Authorization: `Bearer ${token}`,
        ...(init.body ? { 'Content-Type': 'application/json' } : {}),
        ...(init.headers as Record<string, string> | undefined),
      },
      signal: init.signal ?? AbortSignal.timeout(15000),
    });

    if (res.status === 204) {
      return { data: {} as T, headers: res.headers };
    }

    const text = await res.text();
    let parsed: unknown = null;
    try {
      parsed = text ? JSON.parse(text) : {};
    } catch {
      parsed = { message: text };
    }

    if (!res.ok) {
      const errMsg =
        (parsed as { message?: string } | null)?.message || `GitHub API returned HTTP ${res.status}`;
      if (res.status === 401) {
        throw new GitHubError(`GitHub authentication failed (401): ${redactSecrets(errMsg)}`, 401, 'GITHUB_UNAUTHORIZED');
      }
      if (res.status === 403) {
        throw new GitHubError(
          `GitHub permission denied or rate limited (403): ${redactSecrets(errMsg)}`,
          403,
          'GITHUB_FORBIDDEN'
        );
      }
      throw new GitHubError(redactSecrets(`GitHub API error (${res.status}): ${errMsg}`), res.status, 'GITHUB_API_ERROR');
    }

    return { data: parsed as T, headers: res.headers };
  }

  /**
   * Verifies a real GitHub token against api.github.com/user and persists the connection
   * strictly in device scope (OS user profile + encrypted CredentialVault).
   */
  async connectWithToken(input: {
    token: string;
    refreshToken?: string | null;
    expiresInSeconds?: number | null;
    authMethod?: GitHubAuthMethod;
    sharedAcrossAccounts?: boolean;
    ownerAccountId?: string | null;
  }): Promise<DeviceGitHubConnection> {
    const cleanToken = (input.token || '').trim();
    if (!cleanToken) {
      throw new GitHubError('GitHub access token cannot be empty.', 400, 'EMPTY_TOKEN');
    }

    const { data: user, headers } = await this.githubFetch<{
      id: number;
      login: string;
      name?: string | null;
      email?: string | null;
      avatar_url?: string;
      html_url?: string;
    }>(cleanToken, '/user');

    if (!user?.id || !user?.login) {
      throw new GitHubError('GitHub did not return a valid authenticated user profile.', 401, 'INVALID_PROFILE');
    }

    const rawScopes = headers.get('x-oauth-scopes') || '';
    const scopes = rawScopes
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (scopes.length === 0) {
      scopes.push(input.authMethod === 'github_app_oauth' ? 'github-app-user-token' : 'fine-grained-token');
    }

    let organizations: GitHubOrganizationSummary[] = [];
    try {
      const orgRes = await this.githubFetch<Array<{ login: string; avatar_url?: string; description?: string | null }>>(
        cleanToken,
        '/user/orgs?per_page=30'
      );
      organizations = (orgRes.data || []).map((o) => ({
        login: o.login,
        avatarUrl: o.avatar_url || '',
        description: o.description ?? null,
      }));
    } catch {
      organizations = [];
    }

    const osUser = this.deviceManager.getOsUserProfile();
    const ts = nowIso();
    const expiresAt =
      typeof input.expiresInSeconds === 'number' && input.expiresInSeconds > 0
        ? new Date(Date.now() + input.expiresInSeconds * 1000).toISOString()
        : null;
    const existing = this.db
      .prepare('SELECT * FROM device_github_connections WHERE os_user_profile = ? AND github_user_id = ?')
      .get(osUser, String(user.id)) as Record<string, unknown> | undefined;

    const connectionId = existing ? String(existing.id) : `gh_${crypto.randomBytes(6).toString('hex')}`;
    const sharedAcrossAccounts = input.sharedAcrossAccounts !== false;

    // Store raw token ONLY inside the device-scoped CredentialVault
    this.vault.setSecret({
      providerId: this.vaultProviderKey(connectionId),
      userId: this.vaultUser(),
      secret: cleanToken,
      authMethod: input.authMethod === 'github_app_oauth' ? 'oauth_pkce' : 'manual_api_key',
      accountId: user.login,
    });

    if (input.refreshToken && input.refreshToken.trim()) {
      this.vault.setSecret({
        providerId: this.vaultRefreshKey(connectionId),
        userId: this.vaultUser(),
        secret: input.refreshToken.trim(),
        authMethod: 'oauth_pkce',
        accountId: `${user.login}:refresh`,
      });
    }

    // Make this connection active on the device
    this.db.prepare('UPDATE device_github_connections SET is_active = 0 WHERE os_user_profile = ?').run(osUser);

    if (existing) {
      this.db
        .prepare(
          `UPDATE device_github_connections
           SET login = ?, name = ?, email = ?, avatar_url = ?, profile_url = ?, auth_method = ?,
               scopes_json = ?, orgs_json = ?, shared_across_accounts = ?, is_active = 1,
               status = 'connected', last_error = NULL, last_verified_at = ?, token_expires_at = ?, updated_at = ?
           WHERE id = ?`
        )
        .run(
          user.login,
          user.name || user.login,
          user.email ?? null,
          user.avatar_url || '',
          user.html_url || `https://github.com/${user.login}`,
          input.authMethod ?? 'fine_grained_pat',
          JSON.stringify(scopes),
          JSON.stringify(organizations),
          sharedAcrossAccounts ? 1 : 0,
          ts,
          expiresAt,
          ts,
          connectionId
        );
    } else {
      this.db
        .prepare(
          `INSERT INTO device_github_connections
           (id, os_user_profile, github_user_id, login, name, email, avatar_url, profile_url, auth_method, scopes_json, orgs_json, shared_across_accounts, owner_account_id, is_active, status, last_error, last_verified_at, token_expires_at, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 'connected', NULL, ?, ?, ?, ?)`
        )
        .run(
          connectionId,
          osUser,
          String(user.id),
          user.login,
          user.name || user.login,
          user.email ?? null,
          user.avatar_url || '',
          user.html_url || `https://github.com/${user.login}`,
          input.authMethod ?? 'fine_grained_pat',
          JSON.stringify(scopes),
          JSON.stringify(organizations),
          sharedAcrossAccounts ? 1 : 0,
          input.ownerAccountId ?? null,
          ts,
          expiresAt,
          ts,
          ts
        );
    }

    this.audit('github_connected_device', 'success', {
      connectionId,
      login: user.login,
      osUserProfile: osUser,
      sharedAcrossAccounts,
      authMethod: input.authMethod ?? 'fine_grained_pat',
    });

    const row = this.db.prepare('SELECT * FROM device_github_connections WHERE id = ?').get(connectionId) as Record<
      string,
      unknown
    >;
    return this.mapRow(row);
  }

  getOAuthFlowStatus(flowId: string): GitHubOAuthFlowStatus | null {
    const entry = this.oauthFlowStatuses.get(flowId);
    if (!entry) return null;
    if (Date.now() - entry.updatedAt > 15 * 60 * 1000) {
      this.oauthFlowStatuses.delete(flowId);
      return null;
    }
    return entry;
  }

  getFlowIdForState(state: string): string | null {
    return this.pendingStates.get(state)?.flowId ?? this.pendingManifestStates.get(state)?.flowId ?? null;
  }

  markOAuthFlowStatus(flowId: string | null, patch: Omit<GitHubOAuthFlowStatus, 'flowId' | 'updatedAt'>): void {
    if (!flowId) return;
    const prev = this.oauthFlowStatuses.get(flowId);
    this.oauthFlowStatuses.set(flowId, {
      ...(prev ?? { flowId, status: 'pending', updatedAt: Date.now() }),
      ...patch,
      flowId,
      updatedAt: Date.now(),
    });
  }

  // ---- Zero-Setup GitHub App Manifest Flow (auto-provisions public multi-account GitHub App) ----
  startManifestRegistrationFlow(input: {
    origin: string;
    ownerAccountId: string | null;
    sharedAcrossAccounts?: boolean;
    selectAccount?: boolean;
  }): { flowId: string; actionUrl: string; manifestJson: string; state: string; redirectUrl: string } {
    const flowId = `ghflow_${crypto.randomBytes(10).toString('hex')}`;
    const state = crypto.randomBytes(20).toString('hex');
    const base = (input.origin?.trim() || process.env.APP_URL?.trim() || 'http://localhost:3000').replace(/\/$/, '');
    const redirectUrl = `${base}/auth/github/manifest/callback`;

    const callbackUrls = [`${base}/auth/github/callback`];
    if (base.includes('ais-dev-')) {
      callbackUrls.push(`${base.replace('ais-dev-', 'ais-pre-')}/auth/github/callback`);
    } else if (base.includes('ais-pre-')) {
      callbackUrls.push(`${base.replace('ais-pre-', 'ais-dev-')}/auth/github/callback`);
    }

    const suffix = crypto.randomBytes(3).toString('hex');
    const manifest = {
      name: `ShreyX Code ${suffix}`,
      description: 'ShreyX Code autonomous coding workspace — multi-account GitHub integration.',
      url: base,
      redirect_url: redirectUrl,
      callback_urls: callbackUrls,
      request_oauth_on_install: true,
      public: true,
      hook_attributes: {
        url: `${base}/api/github/webhook`,
        active: false,
      },
      default_permissions: {
        contents: 'write',
        pull_requests: 'write',
        issues: 'write',
        actions: 'read',
        metadata: 'read',
        emails: 'read',
      },
      default_events: [],
    };

    this.pendingManifestStates.set(state, {
      state,
      flowId,
      createdAt: Date.now(),
      origin: base,
      ownerAccountId: input.ownerAccountId,
      sharedAcrossAccounts: input.sharedAcrossAccounts !== false,
      selectAccount: Boolean(input.selectAccount),
    });
    this.oauthFlowStatuses.set(flowId, { flowId, status: 'pending', updatedAt: Date.now() });

    return {
      flowId,
      actionUrl: `https://github.com/settings/apps/new?state=${encodeURIComponent(state)}`,
      manifestJson: JSON.stringify(manifest),
      state,
      redirectUrl,
    };
  }

  async completeManifestCallback(
    code: string,
    state: string
  ): Promise<{
    flowId: string;
    appSlug: string | null;
    htmlUrl: string | null;
    oauth: { flowId: string; authorizeUrl: string; state: string; redirectUri: string; codeChallenge: string };
  }> {
    const pending = this.pendingManifestStates.get(state);
    if (!pending) {
      throw new GitHubError('Invalid or expired GitHub App registration state.', 400, 'INVALID_MANIFEST_STATE');
    }
    this.pendingManifestStates.delete(state);
    if (Date.now() - pending.createdAt > 15 * 60 * 1000) {
      this.markOAuthFlowStatus(pending.flowId, {
        status: 'error',
        error: 'GitHub App registration session expired. Click Connect GitHub again.',
      });
      throw new GitHubError('GitHub App registration session expired. Click Connect GitHub again.', 400, 'MANIFEST_EXPIRED');
    }

    const res = await this.fetchImpl(
      `${GITHUB_API_BASE}/app-manifests/${encodeURIComponent(code.trim())}/conversions`,
      {
        method: 'POST',
        headers: {
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
          'User-Agent': 'ShreyX-Code/1.0',
        },
        signal: AbortSignal.timeout(15000),
      }
    );

    const payload = (await res.json().catch(() => ({}))) as {
      client_id?: string;
      client_secret?: string;
      slug?: string;
      html_url?: string;
      message?: string;
    };

    if (!res.ok || !payload.client_id || !payload.client_secret) {
      const errMsg = payload.message || 'GitHub did not return OAuth client credentials from app manifest conversion.';
      this.markOAuthFlowStatus(pending.flowId, { status: 'error', error: errMsg });
      throw new GitHubError(errMsg, res.status || 400, 'MANIFEST_CONVERSION_FAILED');
    }

    const userKey = this.vaultUser();
    this.vault.setSecret({
      providerId: 'github_oauth_app::client_id',
      userId: userKey,
      secret: payload.client_id.trim(),
      authMethod: 'oauth_pkce',
      accountId: payload.slug || 'shreyx-github-app',
    });
    this.vault.setSecret({
      providerId: 'github_oauth_app::client_secret',
      userId: userKey,
      secret: payload.client_secret.trim(),
      authMethod: 'oauth_pkce',
      accountId: payload.slug || 'shreyx-github-app',
    });
    if (payload.slug) {
      this.vault.setSecret({
        providerId: 'github_oauth_app::slug',
        userId: userKey,
        secret: payload.slug.trim(),
        authMethod: 'oauth_pkce',
        accountId: payload.slug.trim(),
      });
    }

    this.audit('github_manifest_app_provisioned', 'success', {
      appSlug: payload.slug ?? null,
      public: true,
    });

    const oauth = this.startOAuthFlow({
      origin: pending.origin,
      ownerAccountId: pending.ownerAccountId,
      sharedAcrossAccounts: pending.sharedAcrossAccounts,
      selectAccount: pending.selectAccount,
      flowId: pending.flowId,
    });

    return {
      flowId: pending.flowId,
      appSlug: payload.slug ?? null,
      htmlUrl: payload.html_url ?? null,
      oauth,
    };
  }

  // ---- Official GitHub OAuth / GitHub App Web Flow (Authorization Code + PKCE) ----
  startOAuthFlow(input: {
    origin: string;
    ownerAccountId: string | null;
    sharedAcrossAccounts?: boolean;
    selectAccount?: boolean;
    flowId?: string;
  }): { flowId: string; authorizeUrl: string; state: string; redirectUri: string; codeChallenge: string } {
    const creds = this.getOAuthClientCredentials();
    if (!creds) {
      throw new GitHubError(
        'One-click GitHub OAuth requires GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET environment secrets. Add them in AI Studio Secrets or connect via Fine-Grained PAT under Advanced options.',
        400,
        'OAUTH_NOT_CONFIGURED'
      );
    }
    const { clientId } = creds;

    const flowId = input.flowId || `ghflow_${crypto.randomBytes(10).toString('hex')}`;
    const state = crypto.randomBytes(20).toString('hex');
    const codeVerifier = crypto.randomBytes(32).toString('base64url');
    const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');
    const base = (input.origin?.trim() || process.env.APP_URL?.trim() || 'http://localhost:3000').replace(/\/$/, '');
    const redirectUri = `${base}/auth/github/callback`;
    this.pendingStates.set(state, {
      state,
      flowId,
      codeVerifier,
      createdAt: Date.now(),
      ownerAccountId: input.ownerAccountId,
      sharedAcrossAccounts: input.sharedAcrossAccounts !== false,
      redirectUri,
    });
    this.oauthFlowStatuses.set(flowId, { flowId, status: 'pending', updatedAt: Date.now() });

    const url = new URL('https://github.com/login/oauth/authorize');
    url.searchParams.set('client_id', clientId);
    url.searchParams.set('redirect_uri', redirectUri);
    // GitHub Apps (client_id starting with Iv) enforce fine-grained manifest permissions; classic OAuth apps use scopes
    if (!clientId.startsWith('Iv')) {
      url.searchParams.set('scope', 'repo read:user user:email read:org workflow');
    }
    url.searchParams.set('state', state);
    url.searchParams.set('allow_signup', 'true');
    if (input.selectAccount) {
      url.searchParams.set('prompt', 'select_account');
    }
    url.searchParams.set('code_challenge', codeChallenge);
    url.searchParams.set('code_challenge_method', 'S256');

    return { flowId, authorizeUrl: url.toString(), state, redirectUri, codeChallenge };
  }

  async completeOAuthCallback(code: string, state: string): Promise<DeviceGitHubConnection> {
    const pending = this.pendingStates.get(state);
    if (!pending) {
      throw new GitHubError('Invalid or expired GitHub OAuth state parameter.', 400, 'INVALID_STATE');
    }
    this.pendingStates.delete(state);
    if (Date.now() - pending.createdAt > 15 * 60 * 1000) {
      throw new GitHubError('GitHub OAuth session expired. Start the connection again.', 400, 'STATE_EXPIRED');
    }

    const creds = this.getOAuthClientCredentials();
    if (!creds) {
      throw new GitHubError('GitHub OAuth credentials missing on server.', 500, 'OAUTH_NOT_CONFIGURED');
    }
    const { clientId, clientSecret } = creds;

    const tokenRes = await this.fetchImpl('https://github.com/login/oauth/access_token', {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        client_id: clientId,
        client_secret: clientSecret,
        code,
        redirect_uri: pending.redirectUri,
        code_verifier: pending.codeVerifier,
      }),
      signal: AbortSignal.timeout(15000),
    });

    const payload = (await tokenRes.json()) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
      error?: string;
      error_description?: string;
    };
    if (!payload.access_token) {
      throw new GitHubError(
        payload.error_description || payload.error || 'GitHub did not issue an access token.',
        401,
        'OAUTH_EXCHANGE_FAILED'
      );
    }

    return this.connectWithToken({
      token: payload.access_token,
      refreshToken: payload.refresh_token ?? null,
      expiresInSeconds: payload.expires_in ?? null,
      authMethod: 'github_app_oauth',
      sharedAcrossAccounts: pending.sharedAcrossAccounts,
      ownerAccountId: pending.ownerAccountId,
    });
  }

  // ---- Official GitHub Device Flow ----
  async startDeviceFlow(input: {
    ownerAccountId: string | null;
    sharedAcrossAccounts?: boolean;
  }): Promise<GitHubDeviceFlowStart> {
    const clientId = this.getOAuthClientCredentials()?.clientId || process.env.GITHUB_CLIENT_ID?.trim();
    if (!clientId) {
      throw new GitHubError(
        'Click Connect GitHub once to automatically register the GitHub App, or connect immediately with a Fine-Grained Personal Access Token.',
        400,
        'DEVICE_FLOW_NOT_CONFIGURED'
      );
    }

    const res = await this.fetchImpl('https://github.com/login/device/code', {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        client_id: clientId,
        scope: 'repo read:user read:org workflow',
      }),
      signal: AbortSignal.timeout(12000),
    });

    const data = (await res.json()) as {
      device_code?: string;
      user_code?: string;
      verification_uri?: string;
      expires_in?: number;
      interval?: number;
      error_description?: string;
    };

    if (!res.ok || !data.device_code || !data.user_code || !data.verification_uri) {
      throw new GitHubError(
        data.error_description || 'Unable to start GitHub Device Flow.',
        res.status || 400,
        'DEVICE_FLOW_ERROR'
      );
    }

    const flowId = `ghdev_${crypto.randomBytes(6).toString('hex')}`;
    const expiresIn = Number(data.expires_in ?? 900);
    const interval = Number(data.interval ?? 5);

    this.pendingDeviceFlows.set(flowId, {
      flowId,
      deviceCode: data.device_code,
      userCode: data.user_code,
      verificationUri: data.verification_uri,
      interval,
      expiresAt: Date.now() + expiresIn * 1000,
      ownerAccountId: input.ownerAccountId,
      sharedAcrossAccounts: input.sharedAcrossAccounts !== false,
    });

    return {
      flowId,
      userCode: data.user_code,
      verificationUri: data.verification_uri,
      expiresIn,
      interval,
    };
  }

  async pollDeviceFlow(flowId: string): Promise<{
    status: 'pending' | 'connected' | 'expired';
    connection?: DeviceGitHubConnection;
    message?: string;
  }> {
    const flow = this.pendingDeviceFlows.get(flowId);
    if (!flow) {
      return { status: 'expired', message: 'Device flow session not found or already completed.' };
    }
    if (Date.now() > flow.expiresAt) {
      this.pendingDeviceFlows.delete(flowId);
      return { status: 'expired', message: 'Device verification code expired. Start a new login.' };
    }

    const clientId = this.getOAuthClientCredentials()?.clientId || process.env.GITHUB_CLIENT_ID?.trim();
    const res = await this.fetchImpl('https://github.com/login/oauth/access_token', {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        client_id: clientId,
        device_code: flow.deviceCode,
        grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
      }),
      signal: AbortSignal.timeout(12000),
    });

    const data = (await res.json()) as { access_token?: string; error?: string; error_description?: string };
    if (data.access_token) {
      this.pendingDeviceFlows.delete(flowId);
      const connection = await this.connectWithToken({
        token: data.access_token,
        authMethod: 'github_device_flow',
        sharedAcrossAccounts: flow.sharedAcrossAccounts,
        ownerAccountId: flow.ownerAccountId,
      });
      return { status: 'connected', connection };
    }

    if (data.error === 'authorization_pending' || data.error === 'slow_down') {
      return { status: 'pending', message: 'Waiting for authorization on github.com/login/device...' };
    }

    this.pendingDeviceFlows.delete(flowId);
    return { status: 'expired', message: data.error_description || data.error || 'Authorization denied.' };
  }

  async verifyConnectionHealth(connectionId: string, currentAccountId: string | null): Promise<DeviceGitHubConnection> {
    const { connection, token } = this.getTokenForConnection(connectionId, currentAccountId);
    try {
      const { data: user, headers } = await this.githubFetch<{ login: string; name?: string | null }>(token, '/user');
      const scopes = (headers.get('x-oauth-scopes') || '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const ts = nowIso();
      this.db
        .prepare(
          `UPDATE device_github_connections
           SET login = ?, name = ?, scopes_json = ?, status = 'connected', last_error = NULL, last_verified_at = ?, updated_at = ?
           WHERE id = ?`
        )
        .run(
          user.login,
          user.name || user.login,
          JSON.stringify(scopes.length > 0 ? scopes : connection.scopes),
          ts,
          ts,
          connection.id
        );
      return this.getConnectionById(connection.id, currentAccountId)!;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'GitHub health check failed.';
      const nextStatus = err instanceof GitHubError && err.statusCode === 401 ? 'revoked' : 'error';
      this.db
        .prepare('UPDATE device_github_connections SET status = ?, last_error = ?, updated_at = ? WHERE id = ?')
        .run(nextStatus, msg, nowIso(), connection.id);
      return this.getConnectionById(connection.id, currentAccountId)!;
    }
  }

  disconnectConnection(connectionId: string, currentAccountId: string | null): boolean {
    const target = this.getConnectionById(connectionId, currentAccountId);
    if (!target) return false;

    // Best-effort remote OAuth token revocation if server OAuth client credentials are present
    const stored = this.vault.getSecret(this.vaultProviderKey(connectionId), this.vaultUser());
    const creds = this.getOAuthClientCredentials();
    const clientId = creds?.clientId;
    const clientSecret = creds?.clientSecret;
    if (stored?.secret && clientId && clientSecret && target.authMethod === 'github_app_oauth') {
      const basic = Buffer.from(`${clientId}:${clientSecret}`, 'utf8').toString('base64');
      void this.fetchImpl(`${GITHUB_API_BASE}/applications/${encodeURIComponent(clientId)}/token`, {
        method: 'DELETE',
        headers: {
          Accept: 'application/vnd.github+json',
          Authorization: `Basic ${basic}`,
          'Content-Type': 'application/json',
          'User-Agent': 'ShreyX-Code/1.0',
        },
        body: JSON.stringify({ access_token: stored.secret }),
        signal: AbortSignal.timeout(8000),
      }).catch(() => {});
    }

    this.vault.deleteSecret(this.vaultProviderKey(connectionId), this.vaultUser());
    this.vault.deleteSecret(this.vaultRefreshKey(connectionId), this.vaultUser());
    const res = this.db.prepare('DELETE FROM device_github_connections WHERE id = ?').run(connectionId);
    if (target.isActive) {
      const next = this.listConnections(currentAccountId)[0];
      if (next) {
        this.db.prepare('UPDATE device_github_connections SET is_active = 1 WHERE id = ?').run(next.id);
      }
    }
    this.audit('github_disconnected_device', 'success', { connectionId, login: target.login });
    return Number(res.changes) > 0;
  }

  // ---- Authorized GitHub Repository Operations ----
  async listRepos(
    connectionId: string,
    currentAccountId: string | null,
    options?: { search?: string; perPage?: number }
  ): Promise<{ activeIdentity: string; repos: GitHubRepoSummary[] }> {
    const { connection, token } = this.getTokenForConnection(connectionId, currentAccountId);
    const perPage = Math.max(1, Math.min(100, options?.perPage ?? 40));
    const { data } = await this.githubFetch<
      Array<{
        id: number;
        name: string;
        full_name: string;
        owner: { login: string };
        private: boolean;
        description: string | null;
        default_branch: string;
        html_url: string;
        clone_url: string;
        language: string | null;
        updated_at: string;
        permissions?: { admin?: boolean; push?: boolean; pull?: boolean };
      }>
    >(token, `/user/repos?sort=updated&per_page=${perPage}&affiliation=owner,collaborator,organization_member`);

    const q = (options?.search || '').trim().toLowerCase();
    const repos: GitHubRepoSummary[] = (data || [])
      .map((r) => ({
        id: r.id,
        name: r.name,
        fullName: r.full_name,
        owner: r.owner?.login ?? connection.login,
        private: Boolean(r.private),
        description: r.description ?? null,
        defaultBranch: r.default_branch || 'main',
        htmlUrl: r.html_url,
        cloneUrl: r.clone_url,
        language: r.language ?? null,
        updatedAt: r.updated_at,
        permissions: r.permissions,
      }))
      .filter((r) => !q || r.fullName.toLowerCase().includes(q) || (r.description ?? '').toLowerCase().includes(q));

    return { activeIdentity: connection.login, repos };
  }

  async createRepo(
    connectionId: string,
    currentAccountId: string | null,
    input: { name: string; description?: string; private?: boolean; autoInit?: boolean }
  ): Promise<{ activeIdentity: string; repo: GitHubRepoSummary }> {
    const { connection, token } = this.getTokenForConnection(connectionId, currentAccountId);
    if (!input.name || !/^[A-Za-z0-9_.-]{1,100}$/.test(input.name.trim())) {
      throw new GitHubError('Invalid repository name.', 400, 'INVALID_REPO_NAME');
    }
    const { data: r } = await this.githubFetch<{
      id: number;
      name: string;
      full_name: string;
      owner: { login: string };
      private: boolean;
      description: string | null;
      default_branch: string;
      html_url: string;
      clone_url: string;
      language: string | null;
      updated_at: string;
    }>(token, '/user/repos', {
      method: 'POST',
      body: JSON.stringify({
        name: input.name.trim(),
        description: input.description?.trim() || '',
        private: input.private !== false,
        auto_init: input.autoInit !== false,
      }),
    });

    this.audit('github_create_repo', 'success', { login: connection.login, repo: r.full_name });
    return {
      activeIdentity: connection.login,
      repo: {
        id: r.id,
        name: r.name,
        fullName: r.full_name,
        owner: r.owner?.login ?? connection.login,
        private: Boolean(r.private),
        description: r.description ?? null,
        defaultBranch: r.default_branch || 'main',
        htmlUrl: r.html_url,
        cloneUrl: r.clone_url,
        language: r.language ?? null,
        updatedAt: r.updated_at,
      },
    };
  }

  async deleteRepo(
    connectionId: string,
    currentAccountId: string | null,
    owner: string,
    repo: string,
    confirmedDestructive?: boolean
  ): Promise<{ ok: boolean; activeIdentity: string }> {
    const { connection, token } = this.getTokenForConnection(connectionId, currentAccountId);
    if (!confirmedDestructive) {
      throw new GitHubError(
        `Deleting GitHub repository "${owner}/${repo}" is destructive and requires explicit user confirmation.`,
        409,
        'CONFIRMATION_REQUIRED',
        true
      );
    }
    await this.githubFetch(token, `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`, {
      method: 'DELETE',
    });
    this.audit('github_delete_repo', 'success', { login: connection.login, repo: `${owner}/${repo}` });
    return { ok: true, activeIdentity: connection.login };
  }

  async listBranches(
    connectionId: string,
    currentAccountId: string | null,
    owner: string,
    repo: string
  ): Promise<{ activeIdentity: string; branches: Array<{ name: string; sha: string; protected: boolean }> }> {
    const { connection, token } = this.getTokenForConnection(connectionId, currentAccountId);
    const { data } = await this.githubFetch<
      Array<{ name: string; commit: { sha: string }; protected: boolean }>
    >(token, `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/branches?per_page=50`);
    return {
      activeIdentity: connection.login,
      branches: (data || []).map((b) => ({
        name: b.name,
        sha: b.commit?.sha || '',
        protected: Boolean(b.protected),
      })),
    };
  }

  async createBranch(
    connectionId: string,
    currentAccountId: string | null,
    owner: string,
    repo: string,
    input: { branchName: string; fromSha: string }
  ): Promise<{ activeIdentity: string; ref: string; sha: string }> {
    const { connection, token } = this.getTokenForConnection(connectionId, currentAccountId);
    const { data } = await this.githubFetch<{ ref: string; object: { sha: string } }>(
      token,
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/refs`,
      {
        method: 'POST',
        body: JSON.stringify({
          ref: `refs/heads/${input.branchName.trim()}`,
          sha: input.fromSha.trim(),
        }),
      }
    );
    this.audit('github_create_branch', 'success', { login: connection.login, repo: `${owner}/${repo}`, branch: input.branchName });
    return { activeIdentity: connection.login, ref: data.ref, sha: data.object?.sha || input.fromSha };
  }

  async deleteBranch(
    connectionId: string,
    currentAccountId: string | null,
    owner: string,
    repo: string,
    branchName: string,
    confirmedDestructive?: boolean
  ): Promise<{ ok: boolean; activeIdentity: string }> {
    const { connection, token } = this.getTokenForConnection(connectionId, currentAccountId);
    if (!confirmedDestructive) {
      throw new GitHubError(
        `Deleting remote branch "${branchName}" in ${owner}/${repo} requires explicit confirmation.`,
        409,
        'CONFIRMATION_REQUIRED',
        true
      );
    }
    await this.githubFetch(
      token,
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/refs/heads/${encodeURIComponent(branchName)}`,
      { method: 'DELETE' }
    );
    this.audit('github_delete_branch', 'success', { login: connection.login, repo: `${owner}/${repo}`, branch: branchName });
    return { ok: true, activeIdentity: connection.login };
  }

  async updateFileContents(
    connectionId: string,
    currentAccountId: string | null,
    owner: string,
    repo: string,
    input: { filePath: string; content: string; message: string; branch?: string; sha?: string }
  ): Promise<{ activeIdentity: string; commitSha: string; htmlUrl: string }> {
    const { connection, token } = this.getTokenForConnection(connectionId, currentAccountId);
    const encodedPath = input.filePath
      .split('/')
      .map((s) => encodeURIComponent(s))
      .join('/');
    const { data } = await this.githubFetch<{ commit: { sha: string; html_url: string } }>(
      token,
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodedPath}`,
      {
        method: 'PUT',
        body: JSON.stringify({
          message: input.message,
          content: Buffer.from(input.content, 'utf8').toString('base64'),
          ...(input.branch ? { branch: input.branch } : {}),
          ...(input.sha ? { sha: input.sha } : {}),
        }),
      }
    );
    this.audit('github_update_file', 'success', { login: connection.login, repo: `${owner}/${repo}`, filePath: input.filePath });
    return {
      activeIdentity: connection.login,
      commitSha: data.commit?.sha || '',
      htmlUrl: data.commit?.html_url || '',
    };
  }

  async listPullRequests(
    connectionId: string,
    currentAccountId: string | null,
    owner: string,
    repo: string,
    state: 'open' | 'closed' | 'all' = 'open'
  ): Promise<{ activeIdentity: string; pullRequests: GitHubPullRequestSummary[] }> {
    const { connection, token } = this.getTokenForConnection(connectionId, currentAccountId);
    const { data } = await this.githubFetch<
      Array<{
        number: number;
        title: string;
        state: string;
        html_url: string;
        head: { ref: string };
        base: { ref: string };
        user: { login: string };
        draft?: boolean;
        created_at: string;
        updated_at: string;
      }>
    >(token, `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls?state=${state}&per_page=30`);
    return {
      activeIdentity: connection.login,
      pullRequests: (data || []).map((pr) => ({
        number: pr.number,
        title: pr.title,
        state: pr.state,
        htmlUrl: pr.html_url,
        headRef: pr.head?.ref || '',
        baseRef: pr.base?.ref || '',
        user: pr.user?.login || '',
        draft: Boolean(pr.draft),
        createdAt: pr.created_at,
        updatedAt: pr.updated_at,
      })),
    };
  }

  async createPullRequest(
    connectionId: string,
    currentAccountId: string | null,
    owner: string,
    repo: string,
    input: { title: string; body?: string; head: string; base: string; draft?: boolean }
  ): Promise<{ activeIdentity: string; pullRequest: GitHubPullRequestSummary }> {
    const { connection, token } = this.getTokenForConnection(connectionId, currentAccountId);
    const { data: pr } = await this.githubFetch<{
      number: number;
      title: string;
      state: string;
      html_url: string;
      head: { ref: string };
      base: { ref: string };
      user: { login: string };
      draft?: boolean;
      created_at: string;
      updated_at: string;
    }>(token, `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls`, {
      method: 'POST',
      body: JSON.stringify({
        title: input.title,
        body: input.body ?? '',
        head: input.head,
        base: input.base,
        draft: Boolean(input.draft),
      }),
    });
    this.audit('github_create_pr', 'success', { login: connection.login, repo: `${owner}/${repo}`, number: pr.number });
    return {
      activeIdentity: connection.login,
      pullRequest: {
        number: pr.number,
        title: pr.title,
        state: pr.state,
        htmlUrl: pr.html_url,
        headRef: pr.head?.ref || input.head,
        baseRef: pr.base?.ref || input.base,
        user: pr.user?.login || connection.login,
        draft: Boolean(pr.draft),
        createdAt: pr.created_at,
        updatedAt: pr.updated_at,
      },
    };
  }

  async listIssues(
    connectionId: string,
    currentAccountId: string | null,
    owner: string,
    repo: string
  ): Promise<{ activeIdentity: string; issues: GitHubIssueSummary[] }> {
    const { connection, token } = this.getTokenForConnection(connectionId, currentAccountId);
    const { data } = await this.githubFetch<
      Array<{
        number: number;
        title: string;
        state: string;
        html_url: string;
        user: { login: string };
        labels: Array<{ name: string }>;
        pull_request?: unknown;
        created_at: string;
      }>
    >(token, `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues?state=open&per_page=30`);
    return {
      activeIdentity: connection.login,
      issues: (data || [])
        .filter((i) => !i.pull_request)
        .map((i) => ({
          number: i.number,
          title: i.title,
          state: i.state,
          htmlUrl: i.html_url,
          user: i.user?.login || '',
          labels: (i.labels || []).map((l) => l.name),
          createdAt: i.created_at,
        })),
    };
  }

  async createIssue(
    connectionId: string,
    currentAccountId: string | null,
    owner: string,
    repo: string,
    input: { title: string; body?: string; labels?: string[] }
  ): Promise<{ activeIdentity: string; issue: GitHubIssueSummary }> {
    const { connection, token } = this.getTokenForConnection(connectionId, currentAccountId);
    const { data: i } = await this.githubFetch<{
      number: number;
      title: string;
      state: string;
      html_url: string;
      user: { login: string };
      labels: Array<{ name: string }>;
      created_at: string;
    }>(token, `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues`, {
      method: 'POST',
      body: JSON.stringify({
        title: input.title,
        body: input.body ?? '',
        ...(input.labels && input.labels.length > 0 ? { labels: input.labels } : {}),
      }),
    });
    this.audit('github_create_issue', 'success', { login: connection.login, repo: `${owner}/${repo}`, number: i.number });
    return {
      activeIdentity: connection.login,
      issue: {
        number: i.number,
        title: i.title,
        state: i.state,
        htmlUrl: i.html_url,
        user: i.user?.login || connection.login,
        labels: (i.labels || []).map((l) => l.name),
        createdAt: i.created_at,
      },
    };
  }

  async listWorkflowRuns(
    connectionId: string,
    currentAccountId: string | null,
    owner: string,
    repo: string
  ): Promise<{ activeIdentity: string; runs: GitHubWorkflowRunSummary[] }> {
    const { connection, token } = this.getTokenForConnection(connectionId, currentAccountId);
    const { data } = await this.githubFetch<{
      workflow_runs?: Array<{
        id: number;
        name: string;
        status: string;
        conclusion: string | null;
        head_branch: string;
        html_url: string;
        created_at: string;
      }>;
    }>(token, `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/runs?per_page=15`);
    return {
      activeIdentity: connection.login,
      runs: (data.workflow_runs || []).map((r) => ({
        id: r.id,
        name: r.name,
        status: r.status,
        conclusion: r.conclusion,
        headBranch: r.head_branch,
        htmlUrl: r.html_url,
        createdAt: r.created_at,
      })),
    };
  }

  async listReleases(
    connectionId: string,
    currentAccountId: string | null,
    owner: string,
    repo: string
  ): Promise<{ activeIdentity: string; releases: GitHubReleaseSummary[] }> {
    const { connection, token } = this.getTokenForConnection(connectionId, currentAccountId);
    const { data } = await this.githubFetch<
      Array<{
        id: number;
        tag_name: string;
        name: string;
        draft: boolean;
        prerelease: boolean;
        html_url: string;
        published_at: string | null;
      }>
    >(token, `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/releases?per_page=15`);
    return {
      activeIdentity: connection.login,
      releases: (data || []).map((r) => ({
        id: r.id,
        tagName: r.tag_name,
        name: r.name || r.tag_name,
        draft: Boolean(r.draft),
        prerelease: Boolean(r.prerelease),
        htmlUrl: r.html_url,
        publishedAt: r.published_at,
      })),
    };
  }

  async createRelease(
    connectionId: string,
    currentAccountId: string | null,
    owner: string,
    repo: string,
    input: { tagName: string; name: string; body?: string; draft?: boolean; confirmedDestructive?: boolean }
  ): Promise<{ activeIdentity: string; release: GitHubReleaseSummary }> {
    const { connection, token } = this.getTokenForConnection(connectionId, currentAccountId);
    if (!input.draft && !input.confirmedDestructive) {
      throw new GitHubError(
        `Publishing live release "${input.tagName}" on ${owner}/${repo} requires explicit confirmation.`,
        409,
        'CONFIRMATION_REQUIRED',
        true
      );
    }
    const { data: r } = await this.githubFetch<{
      id: number;
      tag_name: string;
      name: string;
      draft: boolean;
      prerelease: boolean;
      html_url: string;
      published_at: string | null;
    }>(token, `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/releases`, {
      method: 'POST',
      body: JSON.stringify({
        tag_name: input.tagName,
        name: input.name || input.tagName,
        body: input.body ?? '',
        draft: Boolean(input.draft),
      }),
    });
    this.audit('github_create_release', 'success', { login: connection.login, repo: `${owner}/${repo}`, tag: r.tag_name });
    return {
      activeIdentity: connection.login,
      release: {
        id: r.id,
        tagName: r.tag_name,
        name: r.name || r.tag_name,
        draft: Boolean(r.draft),
        prerelease: Boolean(r.prerelease),
        htmlUrl: r.html_url,
        publishedAt: r.published_at,
      },
    };
  }

  async compareBranches(
    connectionId: string,
    currentAccountId: string | null,
    owner: string,
    repo: string,
    base: string,
    head: string
  ): Promise<{ activeIdentity: string; status: string; aheadBy: number; behindBy: number; totalCommits: number; htmlUrl: string }> {
    const { connection, token } = this.getTokenForConnection(connectionId, currentAccountId);
    const { data } = await this.githubFetch<{
      status: string;
      ahead_by: number;
      behind_by: number;
      total_commits: number;
      html_url: string;
    }>(
      token,
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/compare/${encodeURIComponent(base)}...${encodeURIComponent(head)}`
    );
    return {
      activeIdentity: connection.login,
      status: data.status,
      aheadBy: data.ahead_by,
      behindBy: data.behind_by,
      totalCommits: data.total_commits,
      htmlUrl: data.html_url,
    };
  }

  /**
   * Clones an authorized GitHub repository into a safe local workspace directory
   * without writing the token into `.git/config` (passes Basic Authorization via transient git `-c`).
   */
  async cloneRepository(
    connectionId: string,
    currentAccountId: string | null,
    input: { fullName: string; targetParentDir: string; folderName?: string }
  ): Promise<{ activeIdentity: string; clonedPath: string }> {
    const { connection, token } = this.getTokenForConnection(connectionId, currentAccountId);
    const [owner, repo] = input.fullName.split('/');
    if (!owner || !repo || !/^[A-Za-z0-9_.-]+$/.test(owner) || !/^[A-Za-z0-9_.-]+$/.test(repo)) {
      throw new GitHubError('Invalid GitHub repository fullName (expected owner/repo).', 400, 'INVALID_REPO');
    }

    const parentAbs = path.resolve(input.targetParentDir);
    fs.mkdirSync(parentAbs, { recursive: true });
    const folder = (input.folderName || repo).replace(/[^A-Za-z0-9_.-]/g, '-');
    const destAbs = path.resolve(parentAbs, folder);
    if (fs.existsSync(destAbs)) {
      throw new GitHubError(`Destination directory "${destAbs}" already exists.`, 409, 'DIR_EXISTS');
    }

    const basicHeader = Buffer.from(`x-access-token:${token}`, 'utf8').toString('base64');
    const cloneUrl = `https://github.com/${owner}/${repo}.git`;

    try {
      await execFileAsync(
        'git',
        ['-c', `http.https://github.com/.extraheader=AUTHORIZATION: basic ${basicHeader}`, 'clone', cloneUrl, destAbs],
        {
          cwd: parentAbs,
          timeout: 60000,
          maxBuffer: 4 * 1024 * 1024,
        }
      );
      this.audit('github_clone_repo', 'success', { login: connection.login, repo: input.fullName, destAbs });
      return { activeIdentity: connection.login, clonedPath: destAbs };
    } catch (err) {
      const msg = redactSecrets(err instanceof Error ? err.message : 'Git clone failed.');
      throw new GitHubError(msg, 500, 'CLONE_FAILED');
    }
  }

  /**
   * Executes an authorized local Git push using the device-scoped GitHub credential
   * without storing plaintext credentials in `.git/config`. Detects uncommitted changes first.
   */
  async pushWorkspace(
    connectionId: string,
    currentAccountId: string | null,
    input: { workspaceRoot: string; remote?: string; branch?: string; force?: boolean; confirmedDestructive?: boolean }
  ): Promise<{ activeIdentity: string; output: string; uncommittedWarning?: string }> {
    const { connection, token } = this.getTokenForConnection(connectionId, currentAccountId);
    if (input.force && !input.confirmedDestructive) {
      throw new GitHubError(
        'Force pushing rewrites remote Git history and requires explicit user confirmation.',
        409,
        'CONFIRMATION_REQUIRED',
        true
      );
    }

    const status = await getGitStatus(input.workspaceRoot);
    if (!status.isGitRepo) {
      throw new GitHubError('Active workspace is not a Git repository.', 400, 'NOT_A_GIT_REPO');
    }

    const uncommittedWarning = !status.clean
      ? `Workspace has uncommitted changes (${status.modified.length} modified, ${status.untracked.length} untracked).`
      : undefined;

    const remote = (input.remote || 'origin').trim();
    const branch = (input.branch || status.branch).trim();
    const basicHeader = Buffer.from(`x-access-token:${token}`, 'utf8').toString('base64');
    const args = ['-c', `http.https://github.com/.extraheader=AUTHORIZATION: basic ${basicHeader}`, 'push', remote, branch];
    if (input.force) args.push('--force-with-lease');

    try {
      const { stdout, stderr } = await execFileAsync('git', args, {
        cwd: input.workspaceRoot,
        timeout: 45000,
      });
      this.audit('github_push_workspace', 'success', { login: connection.login, remote, branch, force: Boolean(input.force) });
      return {
        activeIdentity: connection.login,
        output: redactSecrets([stdout, stderr].filter(Boolean).join('\n').trim() || `Pushed ${branch} to ${remote}.`),
        uncommittedWarning,
      };
    } catch (err) {
      throw new GitHubError(redactSecrets(err instanceof Error ? err.message : 'Git push failed.'), 500, 'PUSH_FAILED');
    }
  }
}
