import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Code2,
  KeyRound,
  MoreHorizontal,
  Plug,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Terminal,
  Trash2,
  Unplug,
  X,
} from 'lucide-react';
import { ecosystemApi, type McpRegistryResponse } from '../api/ecosystemClient';
import {
  MCP_MARKETPLACE_CATEGORIES,
  type InstalledMcpServer,
  type McpAuthType,
  type McpRegistryServerItem,
  type McpScope,
  type McpToolPermission,
  type McpTransportType,
} from '../core/mcp/types';
import { ActionMenu, Button } from './ui/Controls';

interface McpMarketplacePanelProps {
  activeProjectId?: string | null;
  onStartGitHubOAuth?: () => void;
  onNotify: (kind: 'info' | 'success' | 'error', text: string) => void;
}

const PRICING_LABELS: Record<string, string> = {
  FREE_OPEN_SOURCE: 'Free open source',
  FREE_HOSTED: 'Free hosted',
  RECURRING_FREE_QUOTA: 'Free tier',
  USER_SUBSCRIPTION: 'Account plan',
  PAID_API: 'Paid API',
  TRIAL: 'Trial',
  LOCAL_SELF_HOSTED: 'Local / self-hosted',
  UNVERIFIED_PRICING: 'Check pricing',
};

const PRICING_TEXT_TONE: Record<string, string> = {
  FREE_OPEN_SOURCE: 'text-[var(--sx-success)]',
  FREE_HOSTED: 'text-[var(--sx-success)]',
  RECURRING_FREE_QUOTA: 'text-[var(--sx-success)]',
  LOCAL_SELF_HOSTED: 'text-[var(--sx-text-secondary)]',
  USER_SUBSCRIPTION: 'text-[var(--sx-text-secondary)]',
  PAID_API: 'text-[var(--sx-warning)]',
  TRIAL: 'text-[var(--sx-warning)]',
  UNVERIFIED_PRICING: 'text-[var(--sx-text-muted)]',
};

export const McpMarketplacePanel: React.FC<McpMarketplacePanelProps> = ({
  activeProjectId,
  onStartGitHubOAuth,
  onNotify,
}) => {
  const [installed, setInstalled] = useState<InstalledMcpServer[]>([]);
  const [registry, setRegistry] = useState<McpRegistryResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);

  // Filters
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('All');
  const [pricingFilter, setPricingFilter] = useState('ALL');

  // Guided one-click connect modal state
  const [pendingConnectItem, setPendingConnectItem] = useState<McpRegistryServerItem | null>(null);
  const [pendingConnectMode, setPendingConnectMode] = useState<'credential' | 'command' | null>(null);
  const [pendingConnectMessage, setPendingConnectMessage] = useState('');
  const [pendingCredential, setPendingCredential] = useState('');
  const [pendingScope, setPendingScope] = useState<McpScope>('device');

  // Expanded installed server inspector
  const [inspectedId, setInspectedId] = useState<string | null>(null);
  const [credentialDraft, setCredentialDraft] = useState('');
  const [credentialEditId, setCredentialEditId] = useState<string | null>(null);

  // Custom / JSON modal
  const [customModalMode, setCustomModalMode] = useState<'none' | 'form' | 'json'>('none');
  const [customName, setCustomName] = useState('');
  const [customTransport, setCustomTransport] = useState<McpTransportType>('streamable-http');
  const [customUrl, setCustomUrl] = useState('');
  const [customCommand, setCustomCommand] = useState('npx');
  const [customArgs, setCustomArgs] = useState('');
  const [customScope, setCustomScope] = useState<McpScope>('device');
  const [customAuthType, setCustomAuthType] = useState<McpAuthType>('none');
  const [customSecret, setCustomSecret] = useState('');
  const [jsonInput, setJsonInput] = useState('');

  const loadAll = useCallback(
    async (refreshRegistry = false) => {
      setLoading(true);
      try {
        const [srvRes, regRes] = await Promise.all([
          ecosystemApi.listMcpServers(activeProjectId ?? undefined),
          ecosystemApi.browseMcpRegistry({
            search: search.trim() || undefined,
            category: categoryFilter === 'All' ? undefined : categoryFilter,
            pricing: pricingFilter === 'ALL' ? undefined : pricingFilter,
            refresh: refreshRegistry,
            limit: 60,
          }),
        ]);
        setInstalled(srvRes.servers);
        setRegistry(regRes);
      } catch (err) {
        onNotify('error', err instanceof Error ? err.message : 'Unable to load MCP integrations.');
      } finally {
        setLoading(false);
      }
    },
    [activeProjectId, search, categoryFilter, pricingFilter, onNotify]
  );

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadAll(false);
    }, 150);
    return () => window.clearTimeout(timer);
  }, [loadAll]);

  const installedByRegistryName = useMemo(() => {
    const map = new Map<string, InstalledMcpServer>();
    for (const srv of installed) {
      if (srv.registryName) map.set(srv.registryName, srv);
    }
    return map;
  }, [installed]);

  const handleOneClickConnect = async (
    item: McpRegistryServerItem,
    opts?: { credential?: string; approveCommand?: boolean; scope?: McpScope }
  ) => {
    setBusyId(item.id);
    try {
      const res = await ecosystemApi.connectMcpRegistryItem({
        item,
        scope: opts?.scope ?? 'device',
        projectId: opts?.scope === 'project' ? activeProjectId ?? null : null,
        credential: opts?.credential,
        approveCommand: opts?.approveCommand,
      });

      if (res.nextAction === 'oauth_popup') {
        onNotify('info', res.message);
        onStartGitHubOAuth?.();
        return;
      }
      if (res.nextAction === 'credential_required') {
        setPendingConnectItem(item);
        setPendingConnectMode('credential');
        setPendingConnectMessage(res.message);
        setPendingCredential('');
        setPendingScope('device');
        return;
      }
      if (res.nextAction === 'command_approval_required') {
        setPendingConnectItem(item);
        setPendingConnectMode('command');
        setPendingConnectMessage(res.message);
        setPendingScope('device');
        return;
      }

      setPendingConnectItem(null);
      setPendingConnectMode(null);
      setPendingCredential('');
      if (res.ok) {
        onNotify('success', res.message);
      } else {
        onNotify('error', res.message);
      }
      await loadAll(false);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to connect MCP server.');
    } finally {
      setBusyId(null);
    }
  };

  const handleConnectInstalled = async (srv: InstalledMcpServer, approveCommand = false) => {
    setBusyId(srv.id);
    try {
      const res = await ecosystemApi.connectMcpServer(srv.id, { approveCommand });
      if (res.server.status === 'connected') {
        onNotify('success', `Connected ${res.server.name} (${res.server.tools.length} tools).`);
      } else if (res.server.status === 'needs_auth') {
        setCredentialEditId(srv.id);
        setCredentialDraft('');
        onNotify('info', `${res.server.name} needs an API key or access token.`);
      } else {
        onNotify('error', res.server.lastError || `${res.server.name}: ${res.server.status}`);
      }
      await loadAll(false);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Connection failed.';
      if (msg.toLowerCase().includes('command approval') && !approveCommand) {
        await handleConnectInstalled(srv, true);
        return;
      }
      onNotify('error', msg);
    } finally {
      setBusyId(null);
    }
  };

  const handleDisconnectInstalled = async (srv: InstalledMcpServer) => {
    setBusyId(srv.id);
    try {
      await ecosystemApi.disconnectMcpServer(srv.id);
      onNotify('info', `Disconnected ${srv.name}.`);
      await loadAll(false);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to disconnect.');
    } finally {
      setBusyId(null);
    }
  };

  const handleSaveServerCredential = async (srv: InstalledMcpServer) => {
    if (!credentialDraft.trim()) return;
    setBusyId(srv.id);
    try {
      await ecosystemApi.setMcpCredential(srv.id, credentialDraft.trim());
      setCredentialDraft('');
      setCredentialEditId(null);
      const res = await ecosystemApi.connectMcpServer(srv.id, { approveCommand: true });
      if (res.server.status === 'connected') {
        onNotify('success', `Connected ${srv.name} (${res.server.tools.length} tools).`);
      } else {
        onNotify('info', res.server.lastError || `Saved credential for ${srv.name}.`);
      }
      await loadAll(false);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to save credential.');
    } finally {
      setBusyId(null);
    }
  };

  const handleToggleEnabled = async (srv: InstalledMcpServer) => {
    setBusyId(srv.id);
    try {
      await ecosystemApi.setMcpEnabled(srv.id, !srv.enabled);
      await loadAll(false);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to update server.');
    } finally {
      setBusyId(null);
    }
  };

  const handleToolPermission = async (srv: InstalledMcpServer, toolName: string, perm: McpToolPermission) => {
    try {
      await ecosystemApi.setMcpToolPermission(srv.id, toolName, perm);
      await loadAll(false);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to update permission.');
    }
  };

  const handleApproveIntegrity = async (srv: InstalledMcpServer) => {
    setBusyId(srv.id);
    try {
      await ecosystemApi.approveMcpIntegrity(srv.id);
      onNotify('success', `Approved updated tool definitions for ${srv.name}.`);
      await loadAll(false);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to approve integrity.');
    } finally {
      setBusyId(null);
    }
  };

  const handleRemoveInstalled = async (srv: InstalledMcpServer) => {
    setBusyId(srv.id);
    try {
      await ecosystemApi.removeMcpServer(srv.id);
      if (inspectedId === srv.id) setInspectedId(null);
      onNotify('info', `Removed ${srv.name}.`);
      await loadAll(false);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to remove server.');
    } finally {
      setBusyId(null);
    }
  };

  const handleAddCustom = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!customName.trim()) return;
    setBusyId('custom');
    try {
      const res = await ecosystemApi.addMcpServer({
        name: customName.trim(),
        scope: customScope,
        projectId: customScope === 'project' ? activeProjectId ?? null : null,
        transport: customTransport,
        remoteUrl: customTransport !== 'stdio' ? customUrl.trim() : null,
        command: customTransport === 'stdio' ? customCommand.trim() : null,
        args: customTransport === 'stdio' ? customArgs.trim().split(/\s+/).filter(Boolean) : [],
        authType: customAuthType,
        credential: customSecret.trim() || undefined,
        commandApproved: customTransport === 'stdio',
        connectNow: true,
        allowLocalhost: /^http:\/\/(127\.0\.0\.1|localhost)/.test(customUrl.trim()),
      });
      setCustomName('');
      setCustomUrl('');
      setCustomArgs('');
      setCustomSecret('');
      setCustomModalMode('none');
      onNotify(
        res.server.status === 'connected' ? 'success' : 'info',
        res.server.status === 'connected'
          ? `Connected ${res.server.name} (${res.server.tools.length} tools).`
          : res.server.lastError || `Added ${res.server.name}.`
      );
      await loadAll(false);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to add custom MCP server.');
    } finally {
      setBusyId(null);
    }
  };

  const handleImportJson = async () => {
    if (!jsonInput.trim()) return;
    setBusyId('import-json');
    try {
      const res = await ecosystemApi.importMcpJson({
        json: jsonInput,
        scope: 'device',
        projectId: activeProjectId ?? null,
      });
      setJsonInput('');
      setCustomModalMode('none');
      onNotify('success', `Imported ${res.servers.length} MCP server(s).`);
      await loadAll(false);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'JSON import failed.');
    } finally {
      setBusyId(null);
    }
  };

  const connectedCount = installed.filter((s) => s.status === 'connected').length;
  const totalTools = installed.reduce((sum, s) => sum + s.tools.length, 0);

  return (
    <div className="space-y-6">
      {/* Header Row */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-[16px] font-semibold tracking-tight text-[var(--sx-text-primary)]">MCP Servers</h2>
          <p className="mt-0.5 text-[12.5px] text-[var(--sx-text-secondary)]">
            Connect Model Context Protocol integrations in one click.{' '}
            <span className="font-mono text-[11.5px] text-[var(--sx-text-muted)] tabular-nums">
              {connectedCount} connected · {totalTools} tools exposed
            </span>
          </p>
        </div>

        <div className="flex items-center gap-2">
          <Button variant="secondary" size="sm" onClick={() => setCustomModalMode('form')}>
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            Add custom
          </Button>
          <ActionMenu
            align="right"
            triggerLabel="More MCP actions"
            triggerClassName="inline-flex h-7 w-7 items-center justify-center rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-raised)] text-[var(--sx-text-muted)] hover:bg-[var(--sx-hover)] hover:text-[var(--sx-text-primary)]"
            trigger={<MoreHorizontal className="h-3.5 w-3.5" aria-hidden="true" />}
            sections={[
              {
                id: 'mcp-tools',
                items: [
                  {
                    id: 'import-json',
                    label: 'Import mcpServers JSON',
                    icon: Code2,
                    onSelect: () => setCustomModalMode('json'),
                  },
                  {
                    id: 'refresh-registry',
                    label: 'Refresh Official MCP Registry',
                    icon: RefreshCw,
                    onSelect: () => void loadAll(true),
                  },
                ],
              },
            ]}
          />
        </div>
      </div>

      {/* Connected & Configured Servers */}
      {installed.length > 0 && (
        <section className="space-y-2.5">
          <div className="flex items-center justify-between">
            <h3 className="text-[12px] font-medium text-[var(--sx-text-secondary)]">
              Installed ({installed.length})
            </h3>
          </div>

          <div className="divide-y divide-[var(--sx-border-subtle)] rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)]">
            {installed.map((srv) => {
              const isExpanded = inspectedId === srv.id;
              const isEditingCred = credentialEditId === srv.id;
              const isConnected = srv.status === 'connected';
              const statusColor =
                srv.status === 'connected'
                  ? 'bg-[var(--sx-success)]'
                  : srv.status === 'needs_auth' || srv.status === 'reapproval_required'
                    ? 'bg-[var(--sx-warning)]'
                    : srv.status === 'error'
                      ? 'bg-[var(--sx-danger)]'
                      : 'bg-[var(--sx-text-muted)]';

              return (
                <div key={srv.id} className="px-4 py-3">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className={`h-2 w-2 shrink-0 rounded-full ${statusColor}`} aria-hidden="true" />
                        <span className="truncate text-[13px] font-medium text-[var(--sx-text-primary)]">
                          {srv.name}
                        </span>
                        <span className="font-mono text-[11px] text-[var(--sx-text-muted)]">
                          {srv.transport} · {srv.scope}
                        </span>
                        {srv.tools.length > 0 && (
                          <span className="font-mono text-[11px] text-[var(--sx-text-muted)] tabular-nums">
                            · {srv.tools.length} tools
                          </span>
                        )}
                      </div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[11.5px] text-[var(--sx-text-muted)]">
                        <span>{srv.category}</span>
                        <span>·</span>
                        <span className={PRICING_TEXT_TONE[srv.pricingClass] || 'text-[var(--sx-text-muted)]'}>
                          {PRICING_LABELS[srv.pricingClass] || srv.pricingClass}
                        </span>
                        {srv.lastError && (
                          <>
                            <span>·</span>
                            <span className="text-[var(--sx-danger)]">{srv.lastError}</span>
                          </>
                        )}
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-2">
                      {srv.status === 'reapproval_required' ? (
                        <Button
                          variant="primary"
                          size="sm"
                          disabled={busyId === srv.id}
                          onClick={() => void handleApproveIntegrity(srv)}
                        >
                          <ShieldAlert className="h-3.5 w-3.5" aria-hidden="true" />
                          Approve tools
                        </Button>
                      ) : isConnected ? (
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => setInspectedId(isExpanded ? null : srv.id)}
                        >
                          {isExpanded ? (
                            <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                          ) : (
                            <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
                          )}
                          Tools
                        </Button>
                      ) : (
                        <Button
                          variant="primary"
                          size="sm"
                          disabled={busyId === srv.id}
                          onClick={() => void handleConnectInstalled(srv)}
                        >
                          <Plug className="h-3.5 w-3.5" aria-hidden="true" />
                          {busyId === srv.id ? 'Connecting...' : 'Connect'}
                        </Button>
                      )}

                      <ActionMenu
                        align="right"
                        triggerLabel={`Actions for ${srv.name}`}
                        triggerClassName="inline-flex h-7 w-7 items-center justify-center rounded-[var(--sx-radius-sm)] text-[var(--sx-text-muted)] hover:bg-[var(--sx-hover)] hover:text-[var(--sx-text-primary)]"
                        trigger={<MoreHorizontal className="h-3.5 w-3.5" aria-hidden="true" />}
                        sections={[
                          {
                            id: 'server-actions',
                            items: [
                              {
                                id: 'inspect',
                                label: isExpanded ? 'Hide tools & permissions' : 'Tools & permissions',
                                icon: ShieldCheck,
                                onSelect: () => setInspectedId(isExpanded ? null : srv.id),
                              },
                              {
                                id: 'cred',
                                label: srv.hasStoredCredential ? 'Update credential' : 'Add credential',
                                icon: KeyRound,
                                onSelect: () => {
                                  setCredentialEditId(isEditingCred ? null : srv.id);
                                  setCredentialDraft('');
                                },
                              },
                              ...(isConnected
                                ? [
                                    {
                                      id: 'reconnect',
                                      label: 'Reconnect & refresh tools',
                                      icon: RefreshCw,
                                      onSelect: () => void handleConnectInstalled(srv, true),
                                    },
                                    {
                                      id: 'disconnect',
                                      label: 'Disconnect',
                                      icon: Unplug,
                                      onSelect: () => void handleDisconnectInstalled(srv),
                                    },
                                  ]
                                : []),
                              {
                                id: 'toggle',
                                label: srv.enabled ? 'Disable server' : 'Enable server',
                                onSelect: () => void handleToggleEnabled(srv),
                              },
                              {
                                id: 'remove',
                                label: 'Remove server',
                                icon: Trash2,
                                danger: true,
                                onSelect: () => void handleRemoveInstalled(srv),
                              },
                            ],
                          },
                        ]}
                      />
                    </div>
                  </div>

                  {/* Inline Credential Prompt */}
                  {isEditingCred && (
                    <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-[var(--sx-border-subtle)] pt-3">
                      <input
                        type="password"
                        value={credentialDraft}
                        onChange={(e) => setCredentialDraft(e.target.value)}
                        placeholder={
                          srv.envKeys.length > 0
                            ? `Paste ${srv.envKeys[0]} value...`
                            : 'Paste API key or bearer token...'
                        }
                        className="h-8 min-w-[220px] flex-1 rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-canvas)] px-2.5 font-mono text-[12px] text-[var(--sx-text-primary)] focus:border-[var(--sx-border-strong)] focus:outline-none"
                      />
                      <Button
                        variant="primary"
                        size="sm"
                        disabled={busyId === srv.id || !credentialDraft.trim()}
                        onClick={() => void handleSaveServerCredential(srv)}
                      >
                        Save & connect
                      </Button>
                      <Button variant="tertiary" size="sm" onClick={() => setCredentialEditId(null)}>
                        Cancel
                      </Button>
                    </div>
                  )}

                  {/* Expanded Tool Permissions & Integrity Details */}
                  {isExpanded && (
                    <div className="mt-3 space-y-3 border-t border-[var(--sx-border-subtle)] pt-3">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-[var(--sx-text-muted)]">
                        <span className="font-mono">
                          {srv.transport === 'stdio'
                            ? `${srv.command} ${srv.args.join(' ')}`
                            : srv.remoteUrl}
                        </span>
                        {srv.toolsIntegrityHash && (
                          <span className="font-mono text-[10.5px]">
                            SHA-256 {srv.toolsIntegrityHash.slice(0, 12)}
                          </span>
                        )}
                      </div>

                      {srv.securityWarnings.length > 0 && (
                        <div className="rounded-[var(--sx-radius-sm)] border border-[var(--sx-warning)]/30 bg-[var(--sx-warning)]/5 px-3 py-2 text-[11.5px] text-[var(--sx-warning)]">
                          <div className="flex items-center gap-1.5 font-medium">
                            <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                            Security notices ({srv.securityWarnings.length})
                          </div>
                          {srv.securityWarnings.slice(0, 3).map((w, i) => (
                            <p key={i} className="mt-1 text-[var(--sx-text-secondary)]">
                              <span className="font-mono">{w.toolName}</span>: {w.reason}
                            </p>
                          ))}
                        </div>
                      )}

                      {srv.tools.length === 0 ? (
                        <p className="text-[12px] text-[var(--sx-text-muted)]">
                          No tools discovered yet. Connect this server to inspect its available tools.
                        </p>
                      ) : (
                        <div className="divide-y divide-[var(--sx-border-subtle)] rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-canvas)]">
                          {srv.tools.map((tool) => {
                            const perm = srv.toolPermissions[tool.name] ?? 'ask';
                            return (
                              <div key={tool.name} className="flex items-center justify-between gap-3 px-3 py-2">
                                <div className="min-w-0">
                                  <div className="truncate font-mono text-[11.5px] text-[var(--sx-text-primary)]">
                                    {tool.name}
                                  </div>
                                  {tool.description && (
                                    <div className="truncate text-[11px] text-[var(--sx-text-muted)]">
                                      {tool.description}
                                    </div>
                                  )}
                                </div>
                                <select
                                  aria-label={`Permission for ${tool.name}`}
                                  value={perm}
                                  onChange={(e) =>
                                    void handleToolPermission(srv, tool.name, e.target.value as McpToolPermission)
                                  }
                                  className="h-7 shrink-0 rounded-[var(--sx-radius-xs)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] px-2 text-[11px] text-[var(--sx-text-primary)] focus:outline-none"
                                >
                                  <option value="allow">Allow</option>
                                  <option value="ask">Ask</option>
                                  <option value="deny">Deny</option>
                                </select>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Marketplace Directory */}
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <h3 className="text-[12px] font-medium text-[var(--sx-text-secondary)]">
              Marketplace Directory
            </h3>
            {registry && (
              <span className="text-[11px] text-[var(--sx-text-muted)]">
                · {registry.liveRegistryReachable ? 'Official MCP Registry live' : 'Curated directory'}
              </span>
            )}
          </div>
          <span className="font-mono text-[11px] text-[var(--sx-text-muted)] tabular-nums">
            {registry?.servers.length ?? 0} available
          </span>
        </div>

        {/* Clean Single-Row Filter Controls */}
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-[200px] flex-1">
            <Search
              className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--sx-text-muted)]"
              aria-hidden="true"
            />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search GitHub, Postgres, Playwright, Linear, Sentry..."
              className="h-8 w-full rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] pl-8 pr-3 text-[12.5px] text-[var(--sx-text-primary)] placeholder:text-[var(--sx-text-muted)] focus:border-[var(--sx-border-strong)] focus:outline-none"
            />
          </div>

          <select
            aria-label="Filter by category"
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value)}
            className="h-8 rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] px-2.5 text-[12px] text-[var(--sx-text-primary)] focus:border-[var(--sx-border-strong)] focus:outline-none"
          >
            <option value="All">All categories (12)</option>
            {MCP_MARKETPLACE_CATEGORIES.map((cat) => (
              <option key={cat} value={cat}>
                {cat}
              </option>
            ))}
          </select>

          <select
            aria-label="Filter by pricing"
            value={pricingFilter}
            onChange={(e) => setPricingFilter(e.target.value)}
            className="h-8 rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] px-2.5 text-[12px] text-[var(--sx-text-primary)] focus:border-[var(--sx-border-strong)] focus:outline-none"
          >
            <option value="ALL">All pricing</option>
            <option value="FREE_OPEN_SOURCE">Free open source</option>
            <option value="FREE_HOSTED">Free hosted</option>
            <option value="RECURRING_FREE_QUOTA">Free tier</option>
            <option value="LOCAL_SELF_HOSTED">Local / self-hosted</option>
            <option value="USER_SUBSCRIPTION">Account plan</option>
            <option value="PAID_API">Paid API</option>
          </select>
        </div>

        {/* Registry List */}
        {loading && !registry ? (
          <div className="rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] px-4 py-8 text-center text-[12.5px] text-[var(--sx-text-muted)]">
            Loading MCP integrations...
          </div>
        ) : !registry || registry.servers.length === 0 ? (
          <div className="rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] px-4 py-8 text-center text-[12.5px] text-[var(--sx-text-muted)]">
            No MCP servers match your current search or filters.
          </div>
        ) : (
          <div className="divide-y divide-[var(--sx-border-subtle)] rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)]">
            {registry.servers.map((item) => {
              const existing = installedByRegistryName.get(item.registryName);
              const isConnected = existing?.status === 'connected';
              return (
                <div
                  key={item.id}
                  className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[13px] font-medium text-[var(--sx-text-primary)]">{item.title}</span>
                      <span className="text-[11.5px] text-[var(--sx-text-muted)]">{item.publisher}</span>
                      {item.verifiedOfficial && (
                        <span className="text-[11px] text-[var(--sx-text-muted)]">· Official</span>
                      )}
                    </div>
                    <p className="mt-0.5 line-clamp-1 text-[12px] text-[var(--sx-text-secondary)]">
                      {item.description}
                    </p>
                    <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-[var(--sx-text-muted)]">
                      <span>{item.category}</span>
                      <span>·</span>
                      <span className="font-mono">{item.transport}</span>
                      <span>·</span>
                      <span className={PRICING_TEXT_TONE[item.pricingClass] || 'text-[var(--sx-text-muted)]'}>
                        {PRICING_LABELS[item.pricingClass] || item.pricingClass}
                      </span>
                      {item.authType !== 'none' && (
                        <>
                          <span>·</span>
                          <span>{item.authType === 'oauth' ? 'OAuth' : 'Token required'}</span>
                        </>
                      )}
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-2">
                    {isConnected ? (
                      <span className="inline-flex items-center gap-1.5 text-[12px] font-medium text-[var(--sx-success)]">
                        <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                        Connected
                      </span>
                    ) : (
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={busyId === item.id}
                        onClick={() => void handleOneClickConnect(item)}
                      >
                        {busyId === item.id ? 'Connecting...' : 'Connect'}
                      </Button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Guided Credential / Local Command Approval Modal */}
      {pendingConnectItem && pendingConnectMode && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs">
          <div className="w-full max-w-md rounded-[var(--sx-radius-lg)] border border-[var(--sx-border-strong)] bg-[var(--sx-panel)] p-5 shadow-2xl">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-[14.5px] font-semibold text-[var(--sx-text-primary)]">
                  Connect {pendingConnectItem.title}
                </h3>
                <p className="mt-0.5 text-[12px] text-[var(--sx-text-secondary)]">
                  {pendingConnectItem.publisher} · {PRICING_LABELS[pendingConnectItem.pricingClass]}
                </p>
              </div>
              <Button
                variant="icon"
                size="sm"
                aria-label="Close dialog"
                onClick={() => {
                  setPendingConnectItem(null);
                  setPendingConnectMode(null);
                }}
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </Button>
            </div>

            <p className="mt-3 text-[12.5px] leading-relaxed text-[var(--sx-text-secondary)]">
              {pendingConnectMessage}
            </p>
            <p className="mt-1.5 text-[11.5px] text-[var(--sx-text-muted)]">{pendingConnectItem.pricingNote}</p>

            {pendingConnectMode === 'command' && (
              <div className="mt-3 rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-canvas)] px-3 py-2 font-mono text-[11.5px] text-[var(--sx-text-primary)]">
                <div className="mb-1 flex items-center gap-1.5 text-[10.5px] text-[var(--sx-text-muted)]">
                  <Terminal className="h-3 w-3" aria-hidden="true" />
                  Local stdio command
                </div>
                {pendingConnectItem.command} {(pendingConnectItem.args ?? []).join(' ')}
              </div>
            )}

            {pendingConnectMode === 'credential' && (
              <div className="mt-3 space-y-2">
                <label className="block text-[11.5px] font-medium text-[var(--sx-text-secondary)]">
                  {pendingConnectItem.envKeys?.[0] || 'API Key / Access Token'}
                </label>
                <input
                  type="password"
                  autoFocus
                  value={pendingCredential}
                  onChange={(e) => setPendingCredential(e.target.value)}
                  placeholder="Paste credential (stored encrypted on this device)..."
                  className="h-9 w-full rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-canvas)] px-3 font-mono text-[12px] text-[var(--sx-text-primary)] focus:border-[var(--sx-border-strong)] focus:outline-none"
                />
              </div>
            )}

            <div className="mt-3 flex items-center justify-between gap-2 text-[11.5px] text-[var(--sx-text-muted)]">
              <span>Scope</span>
              <select
                value={pendingScope}
                onChange={(e) => setPendingScope(e.target.value as McpScope)}
                className="h-7 rounded-[var(--sx-radius-xs)] border border-[var(--sx-border-subtle)] bg-[var(--sx-canvas)] px-2 text-[11.5px] text-[var(--sx-text-primary)]"
              >
                <option value="device">Device (shared across accounts)</option>
                <option value="account">Account only</option>
                {activeProjectId && <option value="project">Active project only</option>}
              </select>
            </div>

            <div className="mt-5 flex justify-end gap-2">
              <Button
                variant="tertiary"
                size="sm"
                onClick={() => {
                  setPendingConnectItem(null);
                  setPendingConnectMode(null);
                }}
              >
                Cancel
              </Button>
              <Button
                variant="primary"
                size="sm"
                disabled={
                  busyId === pendingConnectItem.id ||
                  (pendingConnectMode === 'credential' && !pendingCredential.trim())
                }
                onClick={() =>
                  void handleOneClickConnect(pendingConnectItem, {
                    credential: pendingConnectMode === 'credential' ? pendingCredential.trim() : undefined,
                    approveCommand: true,
                    scope: pendingScope,
                  })
                }
              >
                {busyId === pendingConnectItem.id
                  ? 'Connecting...'
                  : pendingConnectMode === 'command'
                    ? 'Approve & connect'
                    : 'Save & connect'}
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Custom Server / JSON Import Modal */}
      {customModalMode !== 'none' && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs">
          <div className="w-full max-w-lg rounded-[var(--sx-radius-lg)] border border-[var(--sx-border-strong)] bg-[var(--sx-panel)] p-5 shadow-2xl">
            <div className="flex items-center justify-between gap-3">
              <h3 className="text-[14.5px] font-semibold text-[var(--sx-text-primary)]">
                {customModalMode === 'form' ? 'Add Custom MCP Server' : 'Import MCP JSON Config'}
              </h3>
              <Button variant="icon" size="sm" aria-label="Close" onClick={() => setCustomModalMode('none')}>
                <X className="h-4 w-4" aria-hidden="true" />
              </Button>
            </div>

            {customModalMode === 'form' ? (
              <form onSubmit={handleAddCustom} className="mt-4 space-y-3">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <label className="block space-y-1 text-[11.5px]">
                    <span className="text-[var(--sx-text-secondary)]">Server name</span>
                    <input
                      required
                      value={customName}
                      onChange={(e) => setCustomName(e.target.value)}
                      placeholder="My MCP Server"
                      className="h-8 w-full rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-canvas)] px-2.5 text-[12.5px] text-[var(--sx-text-primary)] focus:outline-none"
                    />
                  </label>
                  <label className="block space-y-1 text-[11.5px]">
                    <span className="text-[var(--sx-text-secondary)]">Transport</span>
                    <select
                      value={customTransport}
                      onChange={(e) => setCustomTransport(e.target.value as McpTransportType)}
                      className="h-8 w-full rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-canvas)] px-2.5 text-[12.5px] text-[var(--sx-text-primary)] focus:outline-none"
                    >
                      <option value="streamable-http">Remote Streamable HTTP</option>
                      <option value="sse">Remote SSE</option>
                      <option value="stdio">Local stdio</option>
                    </select>
                  </label>
                </div>

                {customTransport === 'stdio' ? (
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                    <label className="block space-y-1 text-[11.5px]">
                      <span className="text-[var(--sx-text-secondary)]">Command</span>
                      <input
                        required
                        value={customCommand}
                        onChange={(e) => setCustomCommand(e.target.value)}
                        placeholder="npx"
                        className="h-8 w-full rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-canvas)] px-2.5 font-mono text-[12px] text-[var(--sx-text-primary)] focus:outline-none"
                      />
                    </label>
                    <label className="block space-y-1 text-[11.5px] sm:col-span-2">
                      <span className="text-[var(--sx-text-secondary)]">Arguments</span>
                      <input
                        value={customArgs}
                        onChange={(e) => setCustomArgs(e.target.value)}
                        placeholder="-y @modelcontextprotocol/server-filesystem ."
                        className="h-8 w-full rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-canvas)] px-2.5 font-mono text-[12px] text-[var(--sx-text-primary)] focus:outline-none"
                      />
                    </label>
                  </div>
                ) : (
                  <label className="block space-y-1 text-[11.5px]">
                    <span className="text-[var(--sx-text-secondary)]">Remote endpoint URL</span>
                    <input
                      required
                      type="url"
                      value={customUrl}
                      onChange={(e) => setCustomUrl(e.target.value)}
                      placeholder="https://example.com/mcp"
                      className="h-8 w-full rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-canvas)] px-2.5 font-mono text-[12px] text-[var(--sx-text-primary)] focus:outline-none"
                    />
                  </label>
                )}

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <label className="block space-y-1 text-[11.5px]">
                    <span className="text-[var(--sx-text-secondary)]">Authentication</span>
                    <select
                      value={customAuthType}
                      onChange={(e) => setCustomAuthType(e.target.value as McpAuthType)}
                      className="h-8 w-full rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-canvas)] px-2.5 text-[12.5px] text-[var(--sx-text-primary)] focus:outline-none"
                    >
                      <option value="none">None</option>
                      <option value="bearer">Bearer token</option>
                      <option value="api_key">API key</option>
                    </select>
                  </label>
                  <label className="block space-y-1 text-[11.5px]">
                    <span className="text-[var(--sx-text-secondary)]">Scope</span>
                    <select
                      value={customScope}
                      onChange={(e) => setCustomScope(e.target.value as McpScope)}
                      className="h-8 w-full rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-canvas)] px-2.5 text-[12.5px] text-[var(--sx-text-primary)] focus:outline-none"
                    >
                      <option value="device">Device</option>
                      <option value="account">Account</option>
                      {activeProjectId && <option value="project">Active project</option>}
                    </select>
                  </label>
                </div>

                {customAuthType !== 'none' && (
                  <label className="block space-y-1 text-[11.5px]">
                    <span className="text-[var(--sx-text-secondary)]">Credential (stored encrypted)</span>
                    <input
                      type="password"
                      value={customSecret}
                      onChange={(e) => setCustomSecret(e.target.value)}
                      placeholder="Paste token or API key..."
                      className="h-8 w-full rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-canvas)] px-2.5 font-mono text-[12px] text-[var(--sx-text-primary)] focus:outline-none"
                    />
                  </label>
                )}

                <div className="flex justify-end gap-2 pt-2">
                  <Button variant="tertiary" size="sm" onClick={() => setCustomModalMode('none')}>
                    Cancel
                  </Button>
                  <Button type="submit" variant="primary" size="sm" disabled={busyId === 'custom'}>
                    {busyId === 'custom' ? 'Connecting...' : 'Add & connect'}
                  </Button>
                </div>
              </form>
            ) : (
              <div className="mt-4 space-y-3">
                <p className="text-[12px] text-[var(--sx-text-secondary)]">
                  Paste standard <code className="font-mono">mcpServers</code> JSON (compatible with Claude Desktop, Cursor, and Windsurf).
                </p>
                <textarea
                  rows={8}
                  value={jsonInput}
                  onChange={(e) => setJsonInput(e.target.value)}
                  placeholder='{\n  "mcpServers": {\n    "context7": { "url": "https://mcp.context7.com/mcp" }\n  }\n}'
                  className="w-full rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-canvas)] p-3 font-mono text-[12px] text-[var(--sx-text-primary)] focus:border-[var(--sx-border-strong)] focus:outline-none"
                />
                <div className="flex justify-end gap-2">
                  <Button variant="tertiary" size="sm" onClick={() => setCustomModalMode('none')}>
                    Cancel
                  </Button>
                  <Button
                    variant="primary"
                    size="sm"
                    disabled={busyId === 'import-json' || !jsonInput.trim()}
                    onClick={() => void handleImportJson()}
                  >
                    {busyId === 'import-json' ? 'Importing...' : 'Import servers'}
                  </Button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
