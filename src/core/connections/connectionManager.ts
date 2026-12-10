import type { ShreyXDatabase } from '../db';
import type { CredentialVault } from '../freeFinder/vault';
import type { DeviceGitHubService } from '../github/githubService';
import type { GitHubMcpProvisioningSummary, GitHubPostConnectSummary } from '../github/types';
import { DEFAULT_GITHUB_MCP_TOOLSETS, GITHUB_MCP_REGISTRY_NAME } from '../github/githubMcpConfig';
import type { McpService } from '../mcp/mcpService';
import type { McpRegistryServerItem, McpScope } from '../mcp/types';
import type { PluginService } from '../plugins/pluginService';
import type {
  ConnectionHealthStatus,
  ConnectionKind,
  ConnectionLifecycleResult,
  UnifiedConnectionHealthReport,
  UnifiedConnectionRecord,
} from './types';

/**
 * Shared ConnectionManager unifying lifecycle operations (`discover`, `connect`, `authenticate`,
 * `provisionCredentials`, `validate`, `configure`, `refresh`, `disconnect`, `revoke`, `inspectHealth`)
 * across GitHub, MCP servers, Model Providers, and Plugins while preserving strict scope isolation
 * (`device`, `account`, `project`, `session`).
 */
export class ConnectionManager {
  constructor(
    private db: ShreyXDatabase,
    private vault: CredentialVault,
    private githubService: DeviceGitHubService,
    private mcpService: McpService,
    private pluginService: PluginService
  ) {}

  async discover(
    kind: ConnectionKind,
    options?: {
      search?: string;
      category?: string;
      pricing?: string;
      cursor?: string;
      limit?: number;
      forceRefresh?: boolean;
      currentAccountId?: string | null;
      projectId?: string | null;
    }
  ): Promise<unknown> {
    if (kind === 'mcp') {
      return this.mcpService.browseRegistry({
        search: options?.search,
        category: options?.category,
        pricing: options?.pricing,
        cursor: options?.cursor,
        limit: options?.limit,
        forceRefresh: options?.forceRefresh,
      });
    }
    if (kind === 'github') {
      const active = this.githubService.getActiveConnection(options?.currentAccountId ?? null);
      if (!active) return { activeIdentity: null, repos: [] };
      return this.githubService.listRepos(active.id, options?.currentAccountId ?? null, {
        search: options?.search,
      });
    }
    if (kind === 'plugin') {
      return this.pluginService.listCatalog({
        search: options?.search,
        category: options?.category,
      });
    }
    return this.db.listProviders();
  }

  /**
   * Post-connection GitHub orchestrator: after OAuth, Device Flow, or PAT authorization succeeds,
   * automatically discovers accessible repositories AND configures/connects the official
   * GitHub MCP server (`com.github/github-mcp-server`) at device scope.
   */
  async finalizeGitHubConnection(
    connectionId: string,
    currentAccountId: string | null,
    options?: { remoteUrlOverride?: string; allowLocalhost?: boolean }
  ): Promise<GitHubPostConnectSummary> {
    const activeCred = await this.githubService.getActiveToken(currentAccountId);
    const connection = this.githubService.getConnectionById(connectionId, currentAccountId);
    if (!connection) {
      throw new Error('GitHub connection not found.');
    }

    let discoveredRepoCount = 0;
    try {
      const repos = await this.githubService.listRepos(connection.id, currentAccountId, { perPage: 50 });
      discoveredRepoCount = repos.repos.length;
    } catch {
      discoveredRepoCount = 0;
    }

    let mcpSummary: GitHubMcpProvisioningSummary = {
      serverId: null,
      status: 'not_configured',
      toolCount: 0,
      enabledToolsets: DEFAULT_GITHUB_MCP_TOOLSETS,
      readOnly: false,
      error: null,
      fallbackRestGraphqlActive: true,
    };

    if (activeCred?.token) {
      try {
        const mcpServer = await this.mcpService.upsertOfficialGitHubMcpServer({
          token: activeCred.token,
          toolsets: DEFAULT_GITHUB_MCP_TOOLSETS,
          readOnly: false,
          remoteUrlOverride: options?.remoteUrlOverride,
          allowLocalhost: options?.allowLocalhost,
        });
        mcpSummary = {
          serverId: mcpServer.id,
          status:
            mcpServer.status === 'connected'
              ? 'connected'
              : mcpServer.status === 'needs_auth'
                ? 'needs_auth'
                : 'error',
          toolCount: mcpServer.tools.length,
          enabledToolsets: mcpServer.toolsets,
          readOnly: mcpServer.extraHeaders['X-MCP-Readonly'] === 'true',
          error: mcpServer.lastError,
          fallbackRestGraphqlActive: true,
        };
      } catch (err) {
        mcpSummary = {
          serverId: null,
          status: 'error',
          toolCount: 0,
          enabledToolsets: DEFAULT_GITHUB_MCP_TOOLSETS,
          readOnly: false,
          error: err instanceof Error ? err.message : 'Unable to auto-connect GitHub MCP server.',
          fallbackRestGraphqlActive: true,
        };
      }
    }

    return {
      connection,
      discoveredRepoCount,
      mcp: mcpSummary,
    };
  }

  async authenticate(
    kind: ConnectionKind,
    input: {
      origin?: string;
      currentAccountId?: string | null;
      sharedAcrossAccounts?: boolean;
      token?: string;
    }
  ): Promise<ConnectionLifecycleResult> {
    if (kind === 'github') {
      if (input.token) {
        const conn = await this.githubService.connectWithToken({
          token: input.token,
          authMethod: 'fine_grained_pat',
          sharedAcrossAccounts: input.sharedAcrossAccounts !== false,
          ownerAccountId: input.currentAccountId ?? null,
        });
        const summary = await this.finalizeGitHubConnection(conn.id, input.currentAccountId ?? null);
        return {
          ok: true,
          kind: 'github',
          id: conn.id,
          status: 'connected',
          message: `Connected @${conn.login} (${summary.discoveredRepoCount} repos discovered).`,
          nextAction: 'none',
          data: summary,
        };
      }
      const started = this.githubService.startOAuthFlow({
        origin: input.origin || process.env.APP_URL || 'http://localhost:3000',
        ownerAccountId: input.currentAccountId ?? null,
        sharedAcrossAccounts: input.sharedAcrossAccounts !== false,
      });
      return {
        ok: true,
        kind: 'github',
        status: 'needs_auth',
        message: 'Open GitHub authorization window to complete one-click connection.',
        nextAction: 'oauth_popup',
        authorizeUrl: started.authorizeUrl,
        data: started,
      };
    }

    return {
      ok: false,
      kind,
      status: 'error',
      message: `Interactive OAuth authentication is not configured for connection kind "${kind}".`,
    };
  }

  async connect(
    kind: ConnectionKind,
    input: {
      id?: string;
      registryItem?: McpRegistryServerItem;
      scope?: McpScope;
      currentAccountId?: string | null;
      projectId?: string | null;
      credential?: string;
      approveCommand?: boolean;
    }
  ): Promise<ConnectionLifecycleResult> {
    if (kind === 'mcp') {
      if (input.registryItem) {
        const ghCred =
          input.registryItem.registryName === GITHUB_MCP_REGISTRY_NAME
            ? await this.githubService.getActiveToken(input.currentAccountId ?? null)
            : null;
        const result = await this.mcpService.connectFromRegistry(input.registryItem, {
          scope: input.scope ?? 'device',
          ownerAccountId: input.currentAccountId ?? null,
          projectId: input.projectId ?? null,
          credential: input.credential,
          approveCommand: input.approveCommand,
          githubToken: ghCred?.token ?? null,
        });
        return {
          ok: result.nextAction === 'none' && result.server?.status === 'connected',
          kind: 'mcp',
          id: result.server?.id,
          status: (result.server?.status ?? 'disconnected') as ConnectionHealthStatus,
          message: result.message,
          nextAction:
            result.nextAction === 'github_oauth'
              ? 'oauth_popup'
              : result.nextAction === 'credential_required'
                ? 'credential_required'
                : result.nextAction === 'command_approval_required'
                  ? 'command_approval_required'
                  : 'none',
          data: result.server,
        };
      }
      if (input.id) {
        const srv = await this.mcpService.connectServer(input.id, {
          approveCommand: Boolean(input.approveCommand),
        });
        return {
          ok: srv.status === 'connected',
          kind: 'mcp',
          id: srv.id,
          status: srv.status,
          message: srv.status === 'connected' ? `Connected ${srv.name}.` : srv.lastError || srv.status,
          data: srv,
        };
      }
    }

    return {
      ok: false,
      kind,
      status: 'error',
      message: `Missing target for connect(${kind}).`,
    };
  }

  async provisionCredentials(
    kind: ConnectionKind,
    id: string,
    secret: string
  ): Promise<ConnectionLifecycleResult> {
    if (kind === 'mcp') {
      const updated = this.mcpService.setServerCredential(id, secret);
      return {
        ok: true,
        kind: 'mcp',
        id: updated.id,
        status: updated.status,
        message: `Stored encrypted credential for ${updated.name}.`,
        data: updated,
      };
    }
    if (kind === 'model_provider') {
      this.vault.setSecret({
        providerId: id,
        secret: secret.trim(),
        authMethod: 'manual_api_key',
      });
      return {
        ok: true,
        kind: 'model_provider',
        id,
        status: 'configured',
        message: 'Stored encrypted provider credential in vault.',
      };
    }
    return {
      ok: false,
      kind,
      id,
      status: 'error',
      message: `Credential provisioning not supported for "${kind}".`,
    };
  }

  async validate(
    kind: ConnectionKind,
    id: string,
    options?: { currentAccountId?: string | null }
  ): Promise<ConnectionLifecycleResult> {
    if (kind === 'github') {
      const checked = await this.githubService.verifyConnectionHealth(id, options?.currentAccountId ?? null);
      return {
        ok: checked.status === 'connected',
        kind: 'github',
        id: checked.id,
        status: checked.status,
        message: checked.status === 'connected' ? `Verified @${checked.login}.` : checked.lastError || checked.status,
        data: checked,
      };
    }
    if (kind === 'mcp') {
      const srv = await this.mcpService.connectServer(id);
      return {
        ok: srv.status === 'connected',
        kind: 'mcp',
        id: srv.id,
        status: srv.status,
        message: srv.status === 'connected' ? `Verified ${srv.name} (${srv.tools.length} tools).` : srv.lastError || srv.status,
        data: srv,
      };
    }
    return { ok: false, kind, id, status: 'error', message: `Validation not supported for "${kind}".` };
  }

  async configure(
    kind: ConnectionKind,
    id: string,
    config: Record<string, unknown>,
    options?: { currentAccountId?: string | null }
  ): Promise<ConnectionLifecycleResult> {
    if (kind === 'github' && typeof config.sharedAcrossAccounts === 'boolean') {
      const updated = this.githubService.updateSharingPolicy(
        id,
        config.sharedAcrossAccounts,
        options?.currentAccountId ?? null
      );
      return {
        ok: true,
        kind: 'github',
        id: updated.id,
        status: updated.status,
        message: updated.sharedAcrossAccounts
          ? 'GitHub connection is shared across accounts on this device.'
          : 'GitHub connection is restricted to the active account.',
        data: updated,
      };
    }
    if (kind === 'mcp' && Array.isArray(config.toolsets)) {
      const updated = await this.mcpService.updateServerToolsets(id, {
        toolsets: config.toolsets.map(String),
        readOnly: Boolean(config.readOnly),
      });
      return {
        ok: updated.status === 'connected' || !updated.hasStoredCredential,
        kind: 'mcp',
        id: updated.id,
        status: updated.status,
        message: `Updated toolsets on ${updated.name}.`,
        data: updated,
      };
    }
    return { ok: false, kind, id, status: 'error', message: `Unsupported configure payload for "${kind}".` };
  }

  async refresh(
    kind: ConnectionKind,
    id: string,
    options?: { currentAccountId?: string | null }
  ): Promise<ConnectionLifecycleResult> {
    if (kind === 'github') {
      const conn = this.githubService.getConnectionById(id, options?.currentAccountId ?? null);
      if (conn?.hasRefreshToken) {
        const refreshed = await this.githubService.refreshOAuthToken(id, options?.currentAccountId ?? null);
        return {
          ok: true,
          kind: 'github',
          id: refreshed.id,
          status: refreshed.status,
          message: `Refreshed token for @${refreshed.login}.`,
          data: refreshed,
        };
      }
      return this.validate('github', id, options);
    }
    if (kind === 'mcp') {
      return this.validate('mcp', id, options);
    }
    return { ok: false, kind, id, status: 'error', message: `Refresh not supported for "${kind}".` };
  }

  async disconnect(
    kind: ConnectionKind,
    id: string,
    options?: { currentAccountId?: string | null }
  ): Promise<ConnectionLifecycleResult> {
    if (kind === 'mcp') {
      const srv = await this.mcpService.disconnectServer(id);
      return {
        ok: Boolean(srv),
        kind: 'mcp',
        id,
        status: 'disconnected',
        message: srv ? `Disconnected ${srv.name}.` : 'MCP server not found.',
        data: srv,
      };
    }
    if (kind === 'github') {
      return this.revoke('github', id, options);
    }
    return { ok: false, kind, id, status: 'error', message: `Disconnect not supported for "${kind}".` };
  }

  async revoke(
    kind: ConnectionKind,
    id: string,
    options?: { currentAccountId?: string | null }
  ): Promise<ConnectionLifecycleResult> {
    if (kind === 'github') {
      const removed = this.githubService.disconnectConnection(id, options?.currentAccountId ?? null);
      // If no GitHub identities remain on this device, disconnect the auto-provisioned GitHub MCP server too
      const remaining = this.githubService.listConnections(options?.currentAccountId ?? null);
      if (remaining.length === 0) {
        const ghMcp = this.mcpService.getServerByRegistryName(GITHUB_MCP_REGISTRY_NAME);
        if (ghMcp) {
          await this.mcpService.disconnectServer(ghMcp.id);
        }
      }
      return {
        ok: removed,
        kind: 'github',
        id,
        status: 'revoked',
        message: removed ? 'Disconnected GitHub and revoked stored device token.' : 'GitHub connection not found.',
      };
    }
    if (kind === 'mcp') {
      const removed = await this.mcpService.removeServer(id);
      return {
        ok: removed,
        kind: 'mcp',
        id,
        status: 'revoked',
        message: removed ? 'Removed MCP server and wiped stored credentials.' : 'MCP server not found.',
      };
    }
    return { ok: false, kind, id, status: 'error', message: `Revoke not supported for "${kind}".` };
  }

  inspectHealth(options?: { currentAccountId?: string | null; projectId?: string | null }): UnifiedConnectionHealthReport {
    const accountId = options?.currentAccountId ?? null;
    const projectId = options?.projectId ?? null;
    const connections: UnifiedConnectionRecord[] = [];
    const issues: UnifiedConnectionHealthReport['issues'] = [];

    const ghConnections = this.githubService.listConnections(accountId);
    for (const gh of ghConnections) {
      connections.push({
        id: gh.id,
        kind: 'github',
        name: `@${gh.login}`,
        subtitle: gh.organizations.length > 0 ? `${gh.organizations.length} orgs · ${gh.authMethod}` : gh.authMethod,
        scope: gh.sharedAcrossAccounts ? 'device' : 'account',
        status: gh.status,
        authMethod: gh.authMethod,
        lastVerifiedAt: gh.lastVerifiedAt,
        lastError: gh.lastError,
        capabilitiesCount: gh.scopes.length,
        metadata: { isActive: gh.isActive, login: gh.login },
      });
      if (gh.status !== 'connected') {
        issues.push({
          id: gh.id,
          kind: 'github',
          name: `@${gh.login}`,
          severity: 'error',
          message: gh.lastError || `GitHub connection is ${gh.status}.`,
        });
      }
    }

    const mcpServers = this.mcpService.listInstalled({ accountId, projectId });
    for (const srv of mcpServers) {
      connections.push({
        id: srv.id,
        kind: 'mcp',
        name: srv.name,
        subtitle: `${srv.category} · ${srv.transport}`,
        scope: srv.scope,
        status: srv.status,
        authMethod: srv.authType,
        lastVerifiedAt: srv.lastConnectedAt,
        lastError: srv.lastError,
        capabilitiesCount: srv.tools.length,
        metadata: { registryName: srv.registryName, enabled: srv.enabled },
      });
      if (srv.enabled && (srv.status === 'error' || srv.status === 'reapproval_required')) {
        issues.push({
          id: srv.id,
          kind: 'mcp',
          name: srv.name,
          severity: srv.status === 'reapproval_required' ? 'warning' : 'error',
          message: srv.lastError || `MCP server requires attention (${srv.status}).`,
        });
      }
    }

    const providers = this.db.listProviders();
    for (const prov of providers) {
      const configured = Boolean(prov.credentialConfigured || prov.locality === 'local');
      const status: ConnectionHealthStatus =
        !prov.enabled ? 'disconnected' : configured ? 'connected' : 'needs_auth';
      connections.push({
        id: prov.id,
        kind: 'model_provider',
        name: prov.name,
        subtitle: `${prov.locality} · ${prov.models.length} models`,
        scope: 'device',
        status,
        authMethod: prov.locality === 'local' ? 'local' : 'api_key',
        lastVerifiedAt: prov.updatedAt ?? null,
        lastError: null,
        capabilitiesCount: prov.models.length,
        metadata: { enabled: prov.enabled, locality: prov.locality, protocol: prov.protocol },
      });
    }

    const plugins = this.pluginService.listInstalled();
    for (const plug of plugins) {
      connections.push({
        id: plug.id,
        kind: 'plugin',
        name: plug.manifest.name,
        subtitle: `v${plug.manifest.version} · ${plug.manifest.sourceEcosystem}`,
        scope: 'device',
        status: plug.enabled ? 'connected' : 'disconnected',
        authMethod: 'local_manifest',
        lastVerifiedAt: plug.installedAt,
        lastError: null,
        capabilitiesCount: plug.manifest.skills.length + plug.manifest.commands.length,
      });
    }

    const countBy = (k: ConnectionKind) => {
      const subset = connections.filter((c) => c.kind === k);
      return {
        total: subset.length,
        connected: subset.filter((c) => c.status === 'connected').length,
      };
    };

    const countsByKind: UnifiedConnectionHealthReport['countsByKind'] = {
      github: countBy('github'),
      mcp: countBy('mcp'),
      model_provider: countBy('model_provider'),
      plugin: countBy('plugin'),
    };

    return {
      checkedAt: new Date().toISOString(),
      totalConnected: connections.filter((c) => c.status === 'connected').length,
      totalConfigured: connections.length,
      issues,
      connections,
      countsByKind,
    };
  }
}
