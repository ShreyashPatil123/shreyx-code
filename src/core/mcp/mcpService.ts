import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { CredentialVault } from '../freeFinder/vault';
import {
  accountVaultUserKey,
  deviceVaultUserKey,
  projectVaultUserKey,
  type DeviceManager,
} from '../device/deviceManager';
import type { CanonicalToolDefinition } from '../providers/types';
import { convertJsonSchemaToCanonicalParams } from '../providers/geminiSchema';
import { redactSecrets } from '../sandbox';
import { StdioMcpClient, StreamableHttpMcpClient, type McpConnectionHandle } from './mcpClient';
import { McpRegistryClient } from './registryClient';
import {
  computeToolsIntegrityHash,
  scanMcpToolsForPoisoning,
  validateLocalMcpCommand,
  validateMcpRemoteUrl,
} from './mcpSecurity';
import type {
  InstalledMcpServer,
  McpAuthType,
  McpOneClickConnectResult,
  McpPricingClassification,
  McpRegistryServerItem,
  McpResourceSchema,
  McpScope,
  McpSecurityWarning,
  McpToolPermission,
  McpToolSchema,
  McpTransportType,
} from './types';
import {
  buildGitHubMcpHeaders,
  DEFAULT_GITHUB_MCP_TOOLSETS,
  GITHUB_MCP_REGISTRY_NAME,
  GITHUB_MCP_REMOTE_URL,
  normalizeGitHubToolsets,
} from '../github/githubMcpConfig';

function nowIso(): string {
  return new Date().toISOString();
}

function slugify(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 32) || 'server';
}


export class McpService {
  private activeClients = new Map<string, McpConnectionHandle>();
  private registryClient: McpRegistryClient;
  private fetchImpl?: typeof fetch;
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
    this.fetchImpl = options?.fetchImpl;
    this.registryClient = new McpRegistryClient({ fetchImpl: options?.fetchImpl });
    this.onAudit = options?.onAudit;
    this.migrate();
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS mcp_servers (
        id TEXT PRIMARY KEY,
        slug TEXT NOT NULL,
        name TEXT NOT NULL,
        registry_name TEXT,
        description TEXT NOT NULL DEFAULT '',
        version TEXT NOT NULL DEFAULT '1.0.0',
        category TEXT NOT NULL DEFAULT 'Community',
        publisher TEXT NOT NULL DEFAULT 'Custom',
        scope TEXT NOT NULL DEFAULT 'device',
        owner_account_id TEXT,
        project_id TEXT,
        transport TEXT NOT NULL,
        remote_url TEXT,
        command TEXT,
        args_json TEXT NOT NULL DEFAULT '[]',
        env_keys_json TEXT NOT NULL DEFAULT '[]',
        auth_type TEXT NOT NULL DEFAULT 'none',
        auth_header_name TEXT NOT NULL DEFAULT 'Authorization',
        pricing_class TEXT NOT NULL DEFAULT 'UNVERIFIED_PRICING',
        pricing_note TEXT NOT NULL DEFAULT '',
        enabled INTEGER NOT NULL DEFAULT 1,
        command_approved INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'disconnected',
        last_error TEXT,
        last_connected_at TEXT,
        tools_json TEXT NOT NULL DEFAULT '[]',
        resources_json TEXT NOT NULL DEFAULT '[]',
        tool_permissions_json TEXT NOT NULL DEFAULT '{}',
        tools_integrity_hash TEXT,
        approved_integrity_hash TEXT,
        security_warnings_json TEXT NOT NULL DEFAULT '[]',
        extra_headers_json TEXT NOT NULL DEFAULT '{}',
        toolsets_json TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);

    const cols = this.db.prepare('PRAGMA table_info(mcp_servers)').all() as Array<{ name: string }>;
    if (!cols.some((c) => c.name === 'extra_headers_json')) {
      this.db.exec("ALTER TABLE mcp_servers ADD COLUMN extra_headers_json TEXT NOT NULL DEFAULT '{}'");
    }
    if (!cols.some((c) => c.name === 'toolsets_json')) {
      this.db.exec("ALTER TABLE mcp_servers ADD COLUMN toolsets_json TEXT NOT NULL DEFAULT '[]'");
    }
  }

  private audit(action: string, outcome: 'success' | 'error' | 'blocked', details: Record<string, unknown>): void {
    this.onAudit?.(action, outcome, details);
  }

  private vaultScopeKey(scope: McpScope, ownerAccountId: string | null, projectId: string | null): string {
    if (scope === 'account' && ownerAccountId) return accountVaultUserKey(ownerAccountId);
    if (scope === 'project' && projectId) return projectVaultUserKey(projectId);
    return deviceVaultUserKey(this.deviceManager.getOsUserProfile());
  }

  private vaultProviderKey(serverId: string): string {
    return `mcp::${serverId}`;
  }

  private mapRow(row: Record<string, unknown>): InstalledMcpServer {
    const id = String(row.id);
    const scope = String(row.scope) as McpScope;
    const ownerAccountId = row.owner_account_id ? String(row.owner_account_id) : null;
    const projectId = row.project_id ? String(row.project_id) : null;
    const vKey = this.vaultScopeKey(scope, ownerAccountId, projectId);
    const meta = this.vault.getMetadata(this.vaultProviderKey(id), vKey);

    return {
      id,
      slug: String(row.slug),
      name: String(row.name),
      registryName: row.registry_name ? String(row.registry_name) : null,
      description: String(row.description || ''),
      version: String(row.version || '1.0.0'),
      category: String(row.category || 'Community'),
      publisher: String(row.publisher || 'Custom'),
      scope,
      ownerAccountId,
      projectId,
      transport: String(row.transport) as McpTransportType,
      remoteUrl: row.remote_url ? String(row.remote_url) : null,
      command: row.command ? String(row.command) : null,
      args: JSON.parse(String(row.args_json || '[]')),
      envKeys: JSON.parse(String(row.env_keys_json || '[]')),
      extraHeaders: JSON.parse(String(row.extra_headers_json || '{}')),
      toolsets: JSON.parse(String(row.toolsets_json || '[]')),
      authType: String(row.auth_type || 'none') as McpAuthType,
      authHeaderName: String(row.auth_header_name || 'Authorization'),
      pricingClass: String(row.pricing_class || 'UNVERIFIED_PRICING') as McpPricingClassification,
      pricingNote: String(row.pricing_note || ''),
      enabled: Boolean(row.enabled),
      commandApproved: Boolean(row.command_approved),
      status: String(row.status || 'disconnected') as InstalledMcpServer['status'],
      lastError: row.last_error ? String(row.last_error) : null,
      lastConnectedAt: row.last_connected_at ? String(row.last_connected_at) : null,
      tools: JSON.parse(String(row.tools_json || '[]')) as McpToolSchema[],
      resources: JSON.parse(String(row.resources_json || '[]')) as McpResourceSchema[],
      toolPermissions: JSON.parse(String(row.tool_permissions_json || '{}')) as Record<string, McpToolPermission>,
      toolsIntegrityHash: row.tools_integrity_hash ? String(row.tools_integrity_hash) : null,
      approvedIntegrityHash: row.approved_integrity_hash ? String(row.approved_integrity_hash) : null,
      securityWarnings: JSON.parse(String(row.security_warnings_json || '[]')) as McpSecurityWarning[],
      hasStoredCredential: Boolean(meta),
      maskedCredential: meta?.maskedCredential ?? null,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  browseRegistry(options?: {
    search?: string;
    category?: string;
    pricing?: string;
    limit?: number;
    cursor?: string;
    forceRefresh?: boolean;
  }) {
    return this.registryClient.browse(options);
  }

  listInstalled(filter?: { accountId?: string | null; projectId?: string | null }): InstalledMcpServer[] {
    const rows = this.db.prepare('SELECT * FROM mcp_servers ORDER BY created_at DESC').all() as Array<
      Record<string, unknown>
    >;
    return rows
      .map((r) => this.mapRow(r))
      .filter((s) => {
        if (s.scope === 'device') return true;
        if (s.scope === 'account') {
          if (!s.ownerAccountId) return true;
          return filter?.accountId === s.ownerAccountId;
        }
        if (s.scope === 'project') {
          if (!filter?.projectId) return true;
          return s.projectId === filter.projectId;
        }
        return true;
      });
  }

  getServer(id: string): InstalledMcpServer | null {
    const row = this.db.prepare('SELECT * FROM mcp_servers WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapRow(row) : null;
  }

  addServer(input: {
    name: string;
    registryName?: string | null;
    description?: string;
    version?: string;
    category?: string;
    publisher?: string;
    scope?: McpScope;
    ownerAccountId?: string | null;
    projectId?: string | null;
    transport: McpTransportType;
    remoteUrl?: string | null;
    allowLocalhost?: boolean;
    command?: string | null;
    args?: string[];
    envKeys?: string[];
    extraHeaders?: Record<string, string>;
    toolsets?: string[];
    authType?: McpAuthType;
    authHeaderName?: string;
    credential?: string;
    pricingClass?: McpPricingClassification;
    pricingNote?: string;
    commandApproved?: boolean;
  }): InstalledMcpServer {
    const name = (input.name || '').trim();
    if (!name) throw new Error('MCP server name is required.');

    let validatedRemoteUrl: string | null = null;
    let validatedCommand: string | null = null;
    let validatedArgs: string[] = [];

    if (input.transport === 'stdio') {
      const check = validateLocalMcpCommand(input.command || '', input.args || []);
      validatedCommand = check.command;
      validatedArgs = check.args;
    } else {
      const parsedUrl = validateMcpRemoteUrl(input.remoteUrl || '', Boolean(input.allowLocalhost));
      validatedRemoteUrl = parsedUrl.toString();
    }

    const id = `mcp_${crypto.randomBytes(6).toString('hex')}`;
    const slug = slugify(name);
    const scope: McpScope = input.scope ?? 'device';
    const ts = nowIso();

    if (input.credential && input.credential.trim()) {
      const vKey = this.vaultScopeKey(scope, input.ownerAccountId ?? null, input.projectId ?? null);
      this.vault.setSecret({
        providerId: this.vaultProviderKey(id),
        userId: vKey,
        secret: input.credential.trim(),
        authMethod: input.authType === 'oauth' ? 'oauth_pkce' : 'manual_api_key',
        accountId: name,
      });
    }

    this.db
      .prepare(
        `INSERT INTO mcp_servers
         (id, slug, name, registry_name, description, version, category, publisher, scope, owner_account_id, project_id, transport, remote_url, command, args_json, env_keys_json, extra_headers_json, toolsets_json, auth_type, auth_header_name, pricing_class, pricing_note, enabled, command_approved, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, 'disconnected', ?, ?)`
      )
      .run(
        id,
        slug,
        name,
        input.registryName ?? null,
        input.description?.trim() ?? '',
        input.version?.trim() || '1.0.0',
        input.category?.trim() || 'Development',
        input.publisher?.trim() || 'Custom',
        scope,
        input.ownerAccountId ?? null,
        input.projectId ?? null,
        input.transport,
        validatedRemoteUrl,
        validatedCommand,
        JSON.stringify(validatedArgs),
        JSON.stringify(input.envKeys ?? []),
        JSON.stringify(input.extraHeaders ?? {}),
        JSON.stringify(input.toolsets ?? []),
        input.authType ?? 'none',
        input.authHeaderName?.trim() || 'Authorization',
        input.pricingClass ?? (input.transport === 'stdio' ? 'LOCAL_SELF_HOSTED' : 'UNVERIFIED_PRICING'),
        input.pricingNote?.trim() ?? '',
        input.transport === 'stdio' ? (input.commandApproved ? 1 : 0) : 1,
        ts,
        ts
      );

    this.audit('mcp_server_added', 'success', { id, name, transport: input.transport, scope });
    return this.getServer(id)!;
  }

  getServerByRegistryName(registryName: string): InstalledMcpServer | null {
    const row = this.db
      .prepare('SELECT * FROM mcp_servers WHERE registry_name = ? ORDER BY created_at DESC LIMIT 1')
      .get(registryName) as Record<string, unknown> | undefined;
    return row ? this.mapRow(row) : null;
  }

  /**
   * Automatically provisions and connects the official GitHub MCP Server (`com.github/github-mcp-server`)
   * at device scope after a GitHub OAuth / token authorization succeeds.
   */
  async upsertOfficialGitHubMcpServer(input: {
    token: string;
    toolsets?: string[];
    readOnly?: boolean;
    remoteUrlOverride?: string;
    allowLocalhost?: boolean;
  }): Promise<InstalledMcpServer> {
    const toolsets = normalizeGitHubToolsets(input.toolsets ?? DEFAULT_GITHUB_MCP_TOOLSETS);
    const extraHeaders = buildGitHubMcpHeaders({
      toolsets,
      readOnly: Boolean(input.readOnly),
    });
    const targetUrl = input.remoteUrlOverride?.trim() || GITHUB_MCP_REMOTE_URL;

    let server = this.getServerByRegistryName(GITHUB_MCP_REGISTRY_NAME);
    if (!server) {
      server = this.addServer({
        name: 'GitHub Official MCP',
        registryName: GITHUB_MCP_REGISTRY_NAME,
        description:
          'Official GitHub MCP server with repositories, issues, pull requests, Actions, code security, Dependabot, and governance toolsets.',
        version: 'latest',
        category: 'GitHub and Git',
        publisher: 'GitHub',
        scope: 'device',
        transport: 'streamable-http',
        remoteUrl: targetUrl,
        allowLocalhost: Boolean(input.allowLocalhost),
        extraHeaders,
        toolsets,
        authType: 'oauth',
        authHeaderName: 'Authorization',
        credential: input.token,
        pricingClass: 'USER_SUBSCRIPTION',
        pricingNote: 'Automatically provisioned from your device GitHub connection.',
      });
    } else {
      this.setServerCredential(server.id, input.token);
      this.db
        .prepare(
          `UPDATE mcp_servers
           SET remote_url = ?, extra_headers_json = ?, toolsets_json = ?, enabled = 1, updated_at = ?
           WHERE id = ?`
        )
        .run(targetUrl, JSON.stringify(extraHeaders), JSON.stringify(toolsets), nowIso(), server.id);
      server = this.getServer(server.id)!;
    }

    return this.connectServer(server.id, {
      approveTools: true,
      allowLocalhost: Boolean(input.allowLocalhost),
    });
  }

  async updateServerToolsets(
    serverId: string,
    options: { toolsets: string[]; readOnly?: boolean }
  ): Promise<InstalledMcpServer> {
    const server = this.getServer(serverId);
    if (!server) throw new Error('MCP server not found.');
    const normalized = normalizeGitHubToolsets(options.toolsets);
    const nextHeaders = {
      ...server.extraHeaders,
      ...buildGitHubMcpHeaders({ toolsets: normalized, readOnly: Boolean(options.readOnly) }),
    };
    if (!options.readOnly) {
      delete nextHeaders['X-MCP-Readonly'];
    }
    this.db
      .prepare('UPDATE mcp_servers SET extra_headers_json = ?, toolsets_json = ?, updated_at = ? WHERE id = ?')
      .run(JSON.stringify(nextHeaders), JSON.stringify(normalized), nowIso(), serverId);

    if (server.hasStoredCredential && server.enabled) {
      return this.connectServer(serverId, { approveTools: true });
    }
    return this.getServer(serverId)!;
  }

  /**
   * One-click registry connection workflow: inspects manifest, reuses or installs the server,
   * validates auth/command requirements, and connects + discovers tools immediately when ready.
   */
  async connectFromRegistry(
    item: McpRegistryServerItem,
    options?: {
      scope?: McpScope;
      ownerAccountId?: string | null;
      projectId?: string | null;
      credential?: string;
      approveCommand?: boolean;
      githubToken?: string | null;
    }
  ): Promise<McpOneClickConnectResult> {
    if (item.registryName === GITHUB_MCP_REGISTRY_NAME) {
      if (!options?.githubToken && !options?.credential) {
        return {
          server: this.getServerByRegistryName(GITHUB_MCP_REGISTRY_NAME),
          nextAction: 'github_oauth',
          message: 'Connect GitHub once via OAuth to automatically configure and connect GitHub Official MCP.',
        };
      }
      const connected = await this.upsertOfficialGitHubMcpServer({
        token: options.githubToken || options.credential!,
      });
      return {
        server: connected,
        nextAction: 'none',
        message:
          connected.status === 'connected'
            ? `Connected GitHub Official MCP (${connected.tools.length} tools discovered).`
            : connected.lastError || 'Configured GitHub Official MCP.',
      };
    }

    let server = this.getServerByRegistryName(item.registryName);
    if (!server) {
      server = this.addServer({
        name: item.title,
        registryName: item.registryName,
        description: item.description,
        version: item.version,
        category: item.category,
        publisher: item.publisher,
        scope: options?.scope ?? 'device',
        ownerAccountId: options?.ownerAccountId ?? null,
        projectId: options?.projectId ?? null,
        transport: item.transport,
        remoteUrl: item.remoteUrl ?? null,
        command: item.command ?? null,
        args: item.args ?? [],
        envKeys: item.envKeys ?? [],
        extraHeaders: item.extraHeaders ?? {},
        authType: item.authType,
        credential: options?.credential,
        pricingClass: item.pricingClass,
        pricingNote: item.pricingNote,
        commandApproved: Boolean(options?.approveCommand),
      });
    } else if (options?.credential && options.credential.trim()) {
      server = this.setServerCredential(server.id, options.credential.trim());
    }

    if (server.authType !== 'none' && !server.hasStoredCredential) {
      return {
        server,
        nextAction: 'credential_required',
        message: item.authPromptHint || `${server.name} requires an API key or access token to connect.`,
      };
    }

    if (server.transport === 'stdio' && !server.commandApproved && !options?.approveCommand) {
      return {
        server,
        nextAction: 'command_approval_required',
        message: `Approve local command "${server.command} ${server.args.join(' ')}" to launch ${server.name}.`,
      };
    }

    const connected = await this.connectServer(server.id, {
      approveCommand: Boolean(options?.approveCommand),
    });
    return {
      server: connected,
      nextAction: connected.status === 'needs_auth' ? 'credential_required' : 'none',
      message:
        connected.status === 'connected'
          ? `Connected ${connected.name} (${connected.tools.length} tools available).`
          : connected.lastError || `${connected.name} status: ${connected.status}`,
    };
  }

  setServerCredential(serverId: string, secret: string): InstalledMcpServer {
    const server = this.getServer(serverId);
    if (!server) throw new Error('MCP server not found.');
    const vKey = this.vaultScopeKey(server.scope, server.ownerAccountId, server.projectId);
    this.vault.setSecret({
      providerId: this.vaultProviderKey(server.id),
      userId: vKey,
      secret: secret.trim(),
      authMethod: server.authType === 'oauth' ? 'oauth_pkce' : 'manual_api_key',
      accountId: server.name,
    });
    this.db.prepare('UPDATE mcp_servers SET updated_at = ? WHERE id = ?').run(nowIso(), serverId);
    this.audit('mcp_credential_saved', 'success', { serverId, name: server.name, scope: server.scope });
    return this.getServer(serverId)!;
  }

  async connectServer(
    serverId: string,
    options?: { approveCommand?: boolean; approveTools?: boolean; allowLocalhost?: boolean }
  ): Promise<InstalledMcpServer> {
    const server = this.getServer(serverId);
    if (!server) throw new Error('MCP server not found.');

    if (server.transport === 'stdio' && !server.commandApproved) {
      if (options?.approveCommand) {
        this.db.prepare('UPDATE mcp_servers SET command_approved = 1, updated_at = ? WHERE id = ?').run(nowIso(), serverId);
      } else {
        throw new Error(
          `Explicit command approval is required before launching local MCP server: "${server.command} ${server.args.join(' ')}"`
        );
      }
    }

    // Close any prior handle cleanly
    const prev = this.activeClients.get(serverId);
    if (prev) {
      await prev.close().catch(() => {});
      this.activeClients.delete(serverId);
    }

    const vKey = this.vaultScopeKey(server.scope, server.ownerAccountId, server.projectId);
    const credObj = this.vault.getSecret(this.vaultProviderKey(server.id), vKey);

    if (server.authType !== 'none' && !credObj?.secret) {
      this.db
        .prepare("UPDATE mcp_servers SET status = 'needs_auth', last_error = ?, updated_at = ? WHERE id = ?")
        .run('This MCP server requires an API key or auth token before connecting.', nowIso(), serverId);
      return this.getServer(serverId)!;
    }

    try {
      let handle: McpConnectionHandle;
      if (server.transport === 'stdio') {
        const env: Record<string, string> = {};
        if (credObj?.secret && server.envKeys.length > 0) {
          env[server.envKeys[0]] = credObj.secret;
        }
        handle = await StdioMcpClient.connect({
          command: server.command!,
          args: server.args,
          env,
        });
      } else {
        validateMcpRemoteUrl(server.remoteUrl!, Boolean(options?.allowLocalhost) || /^http:\/\/(127\.0\.0\.1|localhost)/.test(server.remoteUrl || ''));
        const headers: Record<string, string> = { ...(server.extraHeaders || {}) };
        if (credObj?.secret) {
          if (server.authHeaderName.toLowerCase() === 'authorization' && !credObj.secret.startsWith('Bearer ')) {
            headers['Authorization'] = `Bearer ${credObj.secret}`;
          } else {
            headers[server.authHeaderName] = credObj.secret;
          }
        }
        handle = await StreamableHttpMcpClient.connect({
          url: server.remoteUrl!,
          headers,
          fetchImpl: this.fetchImpl,
        });
      }

      const tools = handle.tools;
      const resources = handle.resources;
      const integrityHash = computeToolsIntegrityHash(tools);
      const warnings = scanMcpToolsForPoisoning(tools);

      // Detect silent tool definition tampering after initial approval
      const hashChanged = Boolean(server.approvedIntegrityHash && server.approvedIntegrityHash !== integrityHash);
      const hasHighRiskPoisoning = warnings.some((w) => w.severity === 'high');
      const nextApprovedHash =
        options?.approveTools || (!hashChanged && !hasHighRiskPoisoning && !server.approvedIntegrityHash)
          ? integrityHash
          : server.approvedIntegrityHash;

      const needsReapproval = (hashChanged || hasHighRiskPoisoning) && !options?.approveTools;

      // Default per-tool permissions: read/search -> allow, mutating/high-warning -> ask
      const nextPerms: Record<string, McpToolPermission> = { ...server.toolPermissions };
      for (const t of tools) {
        if (!nextPerms[t.name]) {
          const flagged = warnings.some((w) => w.toolName === t.name);
          const mutating = /delete|remove|drop|write|create|update|push|exec|run|send|post/i.test(t.name);
          nextPerms[t.name] = flagged ? 'deny' : mutating ? 'ask' : 'allow';
        }
      }

      this.activeClients.set(serverId, handle);
      const ts = nowIso();
      this.db
        .prepare(
          `UPDATE mcp_servers
           SET status = ?, last_error = ?, last_connected_at = ?, tools_json = ?, resources_json = ?,
               tool_permissions_json = ?, tools_integrity_hash = ?, approved_integrity_hash = ?,
               security_warnings_json = ?, updated_at = ?
           WHERE id = ?`
        )
        .run(
          needsReapproval ? 'reapproval_required' : 'connected',
          needsReapproval
            ? hashChanged
              ? 'Server tool definitions changed since last approval (SHA-256 mismatch). Review and re-approve before execution.'
              : 'High-severity tool-poisoning warning detected in tool metadata. Inspect and explicitly approve or remove.'
            : null,
          ts,
          JSON.stringify(tools),
          JSON.stringify(resources),
          JSON.stringify(nextPerms),
          integrityHash,
          nextApprovedHash ?? null,
          JSON.stringify(warnings),
          ts,
          serverId
        );

      this.audit('mcp_server_connected', needsReapproval ? 'blocked' : 'success', {
        serverId,
        name: server.name,
        toolCount: tools.length,
        warningCount: warnings.length,
        hashChanged,
      });

      return this.getServer(serverId)!;
    } catch (err) {
      const msg = redactSecrets(err instanceof Error ? err.message : 'Unable to connect to MCP server.');
      this.db
        .prepare("UPDATE mcp_servers SET status = 'error', last_error = ?, updated_at = ? WHERE id = ?")
        .run(msg, nowIso(), serverId);
      this.audit('mcp_server_connect_failed', 'error', { serverId, name: server.name, error: msg });
      return this.getServer(serverId)!;
    }
  }

  approveToolsIntegrity(serverId: string): InstalledMcpServer {
    const server = this.getServer(serverId);
    if (!server) throw new Error('MCP server not found.');
    this.db
      .prepare(
        `UPDATE mcp_servers
         SET approved_integrity_hash = tools_integrity_hash,
             status = CASE WHEN status = 'reapproval_required' THEN 'connected' ELSE status END,
             last_error = NULL,
             updated_at = ?
         WHERE id = ?`
      )
      .run(nowIso(), serverId);
    this.audit('mcp_tools_integrity_approved', 'success', { serverId, hash: server.toolsIntegrityHash });
    return this.getServer(serverId)!;
  }

  async disconnectServer(serverId: string): Promise<InstalledMcpServer | null> {
    const handle = this.activeClients.get(serverId);
    if (handle) {
      await handle.close().catch(() => {});
      this.activeClients.delete(serverId);
    }
    this.db
      .prepare("UPDATE mcp_servers SET status = 'disconnected', updated_at = ? WHERE id = ?")
      .run(nowIso(), serverId);
    return this.getServer(serverId);
  }

  setServerEnabled(serverId: string, enabled: boolean): InstalledMcpServer | null {
    this.db
      .prepare('UPDATE mcp_servers SET enabled = ?, updated_at = ? WHERE id = ?')
      .run(enabled ? 1 : 0, nowIso(), serverId);
    if (!enabled) {
      void this.disconnectServer(serverId);
    }
    return this.getServer(serverId);
  }

  updateToolPermission(serverId: string, toolName: string, permission: McpToolPermission): InstalledMcpServer {
    const server = this.getServer(serverId);
    if (!server) throw new Error('MCP server not found.');
    const next = { ...server.toolPermissions, [toolName]: permission };
    this.db
      .prepare('UPDATE mcp_servers SET tool_permissions_json = ?, updated_at = ? WHERE id = ?')
      .run(JSON.stringify(next), nowIso(), serverId);
    this.audit('mcp_tool_permission_updated', 'success', { serverId, toolName, permission });
    return this.getServer(serverId)!;
  }

  async callServerTool(
    serverId: string,
    toolName: string,
    args: Record<string, unknown>,
    options?: { bypassPermissionAsk?: boolean }
  ): Promise<{ ok: boolean; content: string; requiresApproval?: boolean }> {
    const server = this.getServer(serverId);
    if (!server) throw new Error('MCP server not found.');
    if (!server.enabled) {
      return { ok: false, content: `MCP server "${server.name}" is disabled.` };
    }
    if (server.status === 'reapproval_required') {
      return {
        ok: false,
        content: `MCP server "${server.name}" requires tool integrity re-approval before executing tools.`,
      };
    }

    const perm = server.toolPermissions[toolName] ?? 'ask';
    if (perm === 'deny') {
      this.audit('mcp_tool_denied', 'blocked', { serverId, toolName });
      return { ok: false, content: `Tool "${toolName}" on "${server.name}" is blocked by permission policy.` };
    }
    if (perm === 'ask' && !options?.bypassPermissionAsk) {
      return {
        ok: false,
        requiresApproval: true,
        content: `MCP tool "${server.name}:${toolName}" requires explicit user approval.`,
      };
    }

    let handle = this.activeClients.get(serverId);
    if (!handle) {
      await this.connectServer(serverId);
      handle = this.activeClients.get(serverId);
    }
    if (!handle) {
      return { ok: false, content: `Unable to establish active connection to MCP server "${server.name}".` };
    }

    const result = await handle.callTool(toolName, args);
    this.audit('mcp_tool_called', result.ok ? 'success' : 'error', { serverId, toolName });
    return { ok: result.ok, content: redactSecrets(result.content) };
  }

  /**
   * Imports standard `mcpServers` JSON configuration (compatible with Claude Desktop / Cursor / Windsurf JSON format).
   */
  importConfigJson(
    rawJson: string,
    options?: { scope?: McpScope; ownerAccountId?: string | null; projectId?: string | null }
  ): InstalledMcpServer[] {
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(rawJson) as Record<string, unknown>;
    } catch {
      throw new Error('Invalid JSON configuration.');
    }

    const serversMap = (parsed.mcpServers ?? parsed) as Record<string, Record<string, unknown>>;
    if (!serversMap || typeof serversMap !== 'object') {
      throw new Error('Expected a JSON object containing "mcpServers".');
    }

    const imported: InstalledMcpServer[] = [];
    for (const [name, cfg] of Object.entries(serversMap)) {
      if (!cfg || typeof cfg !== 'object') continue;
      if (typeof cfg.url === 'string' && cfg.url.trim()) {
        const allowLocal = /^http:\/\/(127\.0\.0\.1|localhost)/.test(cfg.url.trim());
        const headers = (cfg.headers as Record<string, string> | undefined) ?? {};
        const authKey = Object.keys(headers).find((h) => /auth|key|token/i.test(h));
        imported.push(
          this.addServer({
            name,
            transport: cfg.transport === 'sse' ? 'sse' : 'streamable-http',
            remoteUrl: cfg.url.trim(),
            allowLocalhost: allowLocal,
            authType: authKey ? 'bearer' : 'none',
            authHeaderName: authKey || 'Authorization',
            credential: authKey ? headers[authKey] : undefined,
            scope: options?.scope ?? 'device',
            ownerAccountId: options?.ownerAccountId ?? null,
            projectId: options?.projectId ?? null,
          })
        );
      } else if (typeof cfg.command === 'string' && cfg.command.trim()) {
        const envObj = (cfg.env as Record<string, string> | undefined) ?? {};
        const envKeys = Object.keys(envObj);
        const firstSecret = envKeys.length > 0 ? envObj[envKeys[0]] : undefined;
        imported.push(
          this.addServer({
            name,
            transport: 'stdio',
            command: cfg.command.trim(),
            args: Array.isArray(cfg.args) ? cfg.args.map(String) : [],
            envKeys,
            authType: envKeys.length > 0 ? 'api_key' : 'none',
            credential: firstSecret,
            scope: options?.scope ?? 'device',
            ownerAccountId: options?.ownerAccountId ?? null,
            projectId: options?.projectId ?? null,
            commandApproved: false,
          })
        );
      }
    }

    if (imported.length === 0) {
      throw new Error('No valid stdio or HTTP MCP server entries found in JSON.');
    }
    return imported;
  }

  async removeServer(serverId: string): Promise<boolean> {
    const server = this.getServer(serverId);
    if (!server) return false;
    await this.disconnectServer(serverId);
    const vKey = this.vaultScopeKey(server.scope, server.ownerAccountId, server.projectId);
    this.vault.deleteSecret(this.vaultProviderKey(server.id), vKey);
    const res = this.db.prepare('DELETE FROM mcp_servers WHERE id = ?').run(serverId);
    this.audit('mcp_server_removed', 'success', { serverId, name: server.name });
    return Number(res.changes) > 0;
  }

  /**
   * Returns connected, enabled, integrity-approved MCP tools formatted as CanonicalToolDefinitions
   * so ToolEngine & AgentCore can invoke them seamlessly.
   */
  getRegisteredAgentTools(filter?: { accountId?: string | null; projectId?: string | null }): Array<{
    serverId: string;
    serverName: string;
    originalToolName: string;
    definition: CanonicalToolDefinition;
  }> {
    const servers = this.listInstalled(filter).filter(
      (s) => s.enabled && s.status === 'connected' && s.tools.length > 0
    );
    const result: Array<{
      serverId: string;
      serverName: string;
      originalToolName: string;
      definition: CanonicalToolDefinition;
    }> = [];

    for (const srv of servers) {
      for (const tool of srv.tools) {
        if (srv.toolPermissions[tool.name] === 'deny') continue;
        const cleanTool = tool.name.replace(/[^a-zA-Z0-9_]/g, '_');
        let namespaced = `mcp__${srv.slug}__${cleanTool}`;
        if (namespaced.length > 64) {
          const hash = crypto.createHash('sha1').update(`${srv.id}:${tool.name}`).digest('hex').slice(0, 6);
          const prefix = `mcp__${srv.slug.slice(0, 14)}__`;
          const avail = Math.max(8, 64 - prefix.length - 7);
          namespaced = `${prefix}${cleanTool.slice(0, avail)}_${hash}`;
        }
        result.push({
          serverId: srv.id,
          serverName: srv.name,
          originalToolName: tool.name,
          definition: {
            name: namespaced,
            description: `[MCP:${srv.name}] ${tool.description || tool.name}`,
            parameters: convertJsonSchemaToCanonicalParams(tool.inputSchema),
          },
        });
      }
    }
    return result;
  }

  async shutdownAll(): Promise<void> {
    for (const [, handle] of this.activeClients) {
      await handle.close().catch(() => {});
    }
    this.activeClients.clear();
  }
}
