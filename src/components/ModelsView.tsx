import React, { useEffect, useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  MoreHorizontal,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { api } from '../api/client';
import type {
  AgentRole,
  ProviderLocality,
  ProviderProtocol,
  ProviderWithStatus,
  RoutingDecision,
  RoutingMode,
  RoutingPolicy,
} from '../core/types';
import { ActionMenu, Button } from './ui/Controls';

interface ModelsViewProps {
  providers: ProviderWithStatus[];
  routingPolicy: RoutingPolicy;
  onRefresh: () => Promise<void>;
  onOpenFreeFinder?: () => void;
  onNotify: (msg: string, tone?: 'info' | 'error' | 'success') => void;
}

const ROUTING_MODES: Array<{ id: RoutingMode; label: string; desc: string }> = [
  { id: 'best-available', label: 'Best Available', desc: 'Prioritizes highest coding & tool reliability across ready providers.' },
  { id: 'free-only', label: 'Free Only', desc: 'Strict zero-cost guard: only verified recurring-free, free-quota, or local models.' },
  { id: 'cost-efficient', label: 'Cost Efficient', desc: 'Balances coding quality against lowest token cost.' },
  { id: 'local-only', label: 'Local Only', desc: 'Strictly uses local inference runtimes, never paid cloud APIs.' },
  { id: 'cloud-only', label: 'Cloud Only', desc: 'Routes only to configured cloud model providers.' },
  { id: 'manual', label: 'Manual', desc: 'Uses the explicitly selected model across sessions unless overridden.' },
];

const ROLE_LIST: AgentRole[] = [
  'orchestrator',
  'planner',
  'architect',
  'developer',
  'debugger',
  'tester',
  'code_reviewer',
  'security_reviewer',
];

export const ModelsView: React.FC<ModelsViewProps> = ({
  providers,
  routingPolicy,
  onRefresh,
  onOpenFreeFinder,
  onNotify,
}) => {
  const [testingId, setTestingId] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [localityFilter, setLocalityFilter] = useState<'all' | 'ready' | 'local' | 'cloud'>('all');

  // Progressive disclosure panels
  const [showRoutePreview, setShowRoutePreview] = useState(false);
  const [showRoleOverrides, setShowRoleOverrides] = useState(false);
  const [previewRole, setPreviewRole] = useState<AgentRole>('developer');
  const [previewResult, setPreviewResult] = useState<{ ok: boolean; decision?: RoutingDecision; error?: string } | null>(
    null
  );

  // Add provider modal state
  const [showAddProvider, setShowAddProvider] = useState(false);
  const [provName, setProvName] = useState('');
  const [provVendor, setProvVendor] = useState('');
  const [provProtocol, setProvProtocol] = useState<ProviderProtocol>('openai-compatible');
  const [provLocality, setProvLocality] = useState<ProviderLocality>('local');
  const [provBaseUrl, setProvBaseUrl] = useState('http://127.0.0.1:11434');
  const [provEnvVar, setProvEnvVar] = useState('');

  // Manual model registration modal state
  const [registerProviderId, setRegisterProviderId] = useState<string | null>(null);
  const [newModelId, setNewModelId] = useState('');
  const [newModelName, setNewModelName] = useState('');
  const [newModelContext, setNewModelContext] = useState('65536');
  const [newModelTools, setNewModelTools] = useState(true);
  const [newModelReasoning, setNewModelReasoning] = useState(false);

  const allModels = useMemo(
    () =>
      providers.flatMap((p) =>
        p.models.map((m) => ({ ...m, providerName: p.name, locality: p.locality, ready: p.credentialConfigured && p.enabled }))
      ),
    [providers]
  );

  const filteredProviders = useMemo(() => {
    const q = search.trim().toLowerCase();
    return providers.filter((p) => {
      if (localityFilter === 'ready' && !(p.enabled && p.credentialConfigured)) return false;
      if (localityFilter === 'local' && p.locality !== 'local') return false;
      if (localityFilter === 'cloud' && p.locality !== 'cloud') return false;
      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q) ||
        p.vendor.toLowerCase().includes(q) ||
        p.baseUrl.toLowerCase().includes(q) ||
        p.models.some((m) => m.displayName.toLowerCase().includes(q) || m.modelId.toLowerCase().includes(q))
      );
    });
  }, [providers, search, localityFilter]);

  useEffect(() => {
    if (!showRoutePreview) return;
    let active = true;
    void api
      .previewRoute({ role: previewRole, mode: routingPolicy.mode, requireToolCalling: true })
      .then((res) => {
        if (active) setPreviewResult(res);
      })
      .catch(() => {
        if (active) setPreviewResult({ ok: false, error: 'Unable to compute route preview.' });
      });
    return () => {
      active = false;
    };
  }, [showRoutePreview, previewRole, routingPolicy, providers]);

  const handleModeChange = async (mode: RoutingMode) => {
    try {
      await api.updateRoutingPolicy({ mode });
      await onRefresh();
      onNotify(`Routing mode set to ${mode}.`, 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to update routing mode.', 'error');
    }
  };

  const handleRoleOverride = async (role: AgentRole, modelId: string) => {
    try {
      const nextOverrides = { ...routingPolicy.roleOverrides };
      if (!modelId) {
        delete nextOverrides[role];
      } else {
        nextOverrides[role] = modelId;
      }
      await api.updateRoutingPolicy({ roleOverrides: nextOverrides });
      await onRefresh();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to update role assignment.', 'error');
    }
  };

  const handleTestProvider = async (id: string) => {
    setTestingId(id);
    try {
      const { result } = await api.testProvider(id);
      await onRefresh();
      if (result.ok) {
        onNotify(`Connected in ${result.latencyMs}ms · ${result.discoveredModels.length} model(s) discovered.`, 'success');
      } else {
        onNotify(result.error || 'Provider connection test failed.', 'error');
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Provider test failed.', 'error');
    } finally {
      setTestingId(null);
    }
  };

  const handleToggleProvider = async (prov: ProviderWithStatus) => {
    try {
      await api.updateProvider(prov.id, { enabled: !prov.enabled });
      await onRefresh();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to update provider.', 'error');
    }
  };

  const handleDeleteProvider = async (prov: ProviderWithStatus) => {
    try {
      await api.deleteProvider(prov.id);
      await onRefresh();
      onNotify(`Removed ${prov.name}.`, 'info');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to remove provider.', 'error');
    }
  };

  const handleCreateProvider = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!provName.trim() || !provBaseUrl.trim()) return;
    try {
      await api.createProvider({
        name: provName.trim(),
        vendor: provVendor.trim() || provName.trim(),
        protocol: provProtocol,
        locality: provLocality,
        baseUrl: provBaseUrl.trim(),
        apiKeyEnvVar: provLocality === 'local' ? null : provEnvVar.trim() || null,
        enabled: true,
      });
      setProvName('');
      setProvVendor('');
      setProvEnvVar('');
      setShowAddProvider(false);
      await onRefresh();
      onNotify('Provider added to registry.', 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to add provider.', 'error');
    }
  };

  const handleRegisterModel = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!registerProviderId || !newModelId.trim()) return;
    try {
      await api.registerModel(registerProviderId, {
        modelId: newModelId.trim(),
        displayName: newModelName.trim() || newModelId.trim(),
        contextLength: Number(newModelContext) || 65536,
        toolCalling: newModelTools,
        reasoning: newModelReasoning,
        vision: false,
        codingScore: 84,
      });
      setNewModelId('');
      setNewModelName('');
      setRegisterProviderId(null);
      await onRefresh();
      onNotify('Model registered successfully.', 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to register model.', 'error');
    }
  };

  const currentModeInfo = ROUTING_MODES.find((m) => m.id === routingPolicy.mode) ?? ROUTING_MODES[0];
  const readyCount = providers.filter((p) => p.enabled && p.credentialConfigured).length;
  const overrideCount = Object.keys(routingPolicy.roleOverrides).length;

  return (
    <div className="h-full overflow-y-auto px-5 py-6 sm:px-8">
      <div className="mx-auto max-w-5xl space-y-6">
        {/* Clean Header */}
        <header className="flex flex-wrap items-center justify-between gap-4 border-b border-[var(--sx-border-subtle)] pb-4">
          <div>
            <h1 className="text-[18px] font-semibold tracking-tight text-[var(--sx-text-primary)]">
              Models &amp; Providers
            </h1>
            <p className="mt-0.5 text-[12.5px] text-[var(--sx-text-secondary)]">
              <span className="font-mono text-[12px] text-[var(--sx-text-muted)] tabular-nums">
                {readyCount}/{providers.length} providers ready · {allModels.length} models
              </span>
            </p>
          </div>
          <div className="flex items-center gap-2">
            {onOpenFreeFinder && (
              <Button variant="primary" size="sm" onClick={onOpenFreeFinder}>
                <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                Find Free Models
              </Button>
            )}
            <Button variant="secondary" size="sm" onClick={() => setShowAddProvider(true)}>
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              Add Provider
            </Button>
          </div>
        </header>

        {/* Compact Routing Policy Control Bar */}
        <section className="rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)]">
          <div className="flex flex-wrap items-center justify-between gap-4 px-4 py-3.5">
            <div className="min-w-0 flex-1">
              <div className="text-[13px] font-medium text-[var(--sx-text-primary)]">Routing strategy</div>
              <p className="mt-0.5 text-[12px] text-[var(--sx-text-muted)]">{currentModeInfo.desc}</p>
            </div>
            <select
              aria-label="Routing mode"
              value={routingPolicy.mode}
              onChange={(e) => void handleModeChange(e.target.value as RoutingMode)}
              className="h-8 rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-canvas)] px-3 text-[12.5px] font-medium text-[var(--sx-text-primary)] focus:border-[var(--sx-border-strong)] focus:outline-none"
            >
              {ROUTING_MODES.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
            </select>
          </div>

          {/* Progressive Disclosure Controls: Route Preview & Role Overrides */}
          <div className="flex flex-wrap items-center gap-4 border-t border-[var(--sx-border-subtle)] px-4 py-2 text-[12px]">
            <button
              type="button"
              onClick={() => setShowRoutePreview((v) => !v)}
              className="inline-flex items-center gap-1.5 text-[var(--sx-text-secondary)] hover:text-[var(--sx-text-primary)]"
            >
              {showRoutePreview ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
              Live route preview
            </button>
            <button
              type="button"
              onClick={() => setShowRoleOverrides((v) => !v)}
              className="inline-flex items-center gap-1.5 text-[var(--sx-text-secondary)] hover:text-[var(--sx-text-primary)]"
            >
              {showRoleOverrides ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
              Per-role model overrides
              {overrideCount > 0 && (
                <span className="font-mono text-[11px] text-[var(--sx-text-muted)] tabular-nums">
                  ({overrideCount})
                </span>
              )}
            </button>
          </div>

          {showRoutePreview && (
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--sx-border-subtle)] bg-[var(--sx-canvas)]/50 px-4 py-3 text-[12px]">
              <div className="flex items-center gap-2">
                <span className="text-[var(--sx-text-muted)]">Inspect role:</span>
                <select
                  value={previewRole}
                  onChange={(e) => setPreviewRole(e.target.value as AgentRole)}
                  className="h-7 rounded-[var(--sx-radius-xs)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] px-2 text-[12px] text-[var(--sx-text-primary)]"
                >
                  {ROLE_LIST.map((r) => (
                    <option key={r} value={r}>
                      {r.replace('_', ' ')}
                    </option>
                  ))}
                </select>
              </div>
              <div className="min-w-0 truncate text-[var(--sx-text-secondary)]">
                {previewResult?.ok && previewResult.decision ? (
                  <span>
                    <strong className="font-medium text-[var(--sx-text-primary)]">
                      {previewResult.decision.selectedModel.displayName}
                    </strong>{' '}
                    via {previewResult.decision.provider.name} — {previewResult.decision.reason}
                  </span>
                ) : (
                  <span className="text-[var(--sx-warning)]">
                    {previewResult?.error || 'No eligible ready model for this routing mode.'}
                  </span>
                )}
              </div>
            </div>
          )}

          {showRoleOverrides && (
            <div className="grid grid-cols-1 gap-2.5 border-t border-[var(--sx-border-subtle)] bg-[var(--sx-canvas)]/40 p-4 sm:grid-cols-2">
              {ROLE_LIST.map((role) => (
                <label key={role} className="flex items-center justify-between gap-3 text-[12px]">
                  <span className="capitalize text-[var(--sx-text-secondary)]">{role.replace('_', ' ')}</span>
                  <select
                    value={routingPolicy.roleOverrides[role] ?? ''}
                    onChange={(e) => void handleRoleOverride(role, e.target.value)}
                    className="h-7 w-56 rounded-[var(--sx-radius-xs)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] px-2 text-[11.5px] text-[var(--sx-text-primary)]"
                  >
                    <option value="">Automatic (routing policy)</option>
                    {allModels.map((m) => (
                      <option key={`${m.providerId}:${m.id}`} value={m.id}>
                        {m.displayName} ({m.providerName})
                      </option>
                    ))}
                  </select>
                </label>
              ))}
            </div>
          )}
        </section>

        {/* Providers List with Search & Filter */}
        <section className="space-y-3">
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
                placeholder="Filter providers or models..."
                className="h-8 w-full rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] pl-8 pr-3 text-[12.5px] text-[var(--sx-text-primary)] placeholder:text-[var(--sx-text-muted)] focus:border-[var(--sx-border-strong)] focus:outline-none"
              />
            </div>

            <select
              aria-label="Filter providers"
              value={localityFilter}
              onChange={(e) => setLocalityFilter(e.target.value as 'all' | 'ready' | 'local' | 'cloud')}
              className="h-8 rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] px-2.5 text-[12px] text-[var(--sx-text-primary)] focus:outline-none"
            >
              <option value="all">All providers ({providers.length})</option>
              <option value="ready">Ready ({readyCount})</option>
              <option value="cloud">Cloud</option>
              <option value="local">Local</option>
            </select>
          </div>

          {filteredProviders.length === 0 ? (
            <div className="rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] px-4 py-8 text-center text-[12.5px] text-[var(--sx-text-muted)]">
              No providers match your current filter.
            </div>
          ) : (
            <div className="divide-y divide-[var(--sx-border-subtle)] rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)]">
              {filteredProviders.map((prov) => {
                const ready = prov.enabled && prov.credentialConfigured;
                return (
                  <div
                    key={prov.id}
                    className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={`h-2 w-2 shrink-0 rounded-full ${
                            ready ? 'bg-[var(--sx-success)]' : 'bg-[var(--sx-text-muted)]'
                          }`}
                        />
                        <span className="truncate text-[13px] font-medium text-[var(--sx-text-primary)]">
                          {prov.name}
                        </span>
                        <span className="font-mono text-[11px] text-[var(--sx-text-muted)]">
                          {prov.locality} · {prov.models.length} {prov.models.length === 1 ? 'model' : 'models'}
                        </span>
                        <span
                          className={`text-[11px] ${
                            ready ? 'text-[var(--sx-success)]' : 'text-[var(--sx-text-muted)]'
                          }`}
                        >
                          · {ready ? 'Ready' : prov.enabled ? 'Credential needed' : 'Disabled'}
                        </span>
                      </div>
                      <div className="mt-0.5 truncate font-mono text-[11px] text-[var(--sx-text-muted)]">
                        {prov.baseUrl}
                        {prov.apiKeyEnvVar ? ` · env ${prov.apiKeyEnvVar}` : ''}
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-2">
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={testingId === prov.id}
                        onClick={() => void handleTestProvider(prov.id)}
                      >
                        <RefreshCw
                          className={`h-3 w-3 ${testingId === prov.id ? 'animate-spin' : ''}`}
                          aria-hidden="true"
                        />
                        {testingId === prov.id ? 'Testing' : 'Test'}
                      </Button>
                      <ActionMenu
                        align="right"
                        triggerLabel={`Actions for ${prov.name}`}
                        triggerClassName="inline-flex h-7 w-7 items-center justify-center rounded-[var(--sx-radius-sm)] text-[var(--sx-text-muted)] hover:bg-[var(--sx-hover)] hover:text-[var(--sx-text-primary)]"
                        trigger={<MoreHorizontal className="h-3.5 w-3.5" aria-hidden="true" />}
                        sections={[
                          {
                            id: 'prov-ops',
                            items: [
                              {
                                id: 'add-model',
                                label: 'Register model',
                                icon: Plus,
                                onSelect: () => setRegisterProviderId(prov.id),
                              },
                              {
                                id: 'toggle',
                                label: prov.enabled ? 'Disable provider' : 'Enable provider',
                                onSelect: () => void handleToggleProvider(prov),
                              },
                              {
                                id: 'delete',
                                label: 'Remove provider',
                                icon: Trash2,
                                danger: true,
                                onSelect: () => void handleDeleteProvider(prov),
                              },
                            ],
                          },
                        ]}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* Add Provider Modal */}
        {showAddProvider && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs">
            <form
              onSubmit={handleCreateProvider}
              className="w-full max-w-lg rounded-[var(--sx-radius-lg)] border border-[var(--sx-border-strong)] bg-[var(--sx-panel)] p-5 shadow-2xl"
            >
              <div className="flex items-center justify-between">
                <h3 className="text-[14.5px] font-semibold text-[var(--sx-text-primary)]">Add Model Provider</h3>
                <Button variant="icon" size="sm" aria-label="Close" onClick={() => setShowAddProvider(false)}>
                  <X className="h-4 w-4" />
                </Button>
              </div>
              <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="block space-y-1 text-[11.5px]">
                  <span className="text-[var(--sx-text-secondary)]">Provider name</span>
                  <input
                    required
                    value={provName}
                    onChange={(e) => setProvName(e.target.value)}
                    placeholder="Ollama Local"
                    className="h-8 w-full rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-canvas)] px-2.5 text-[12.5px] text-[var(--sx-text-primary)]"
                  />
                </label>
                <label className="block space-y-1 text-[11.5px]">
                  <span className="text-[var(--sx-text-secondary)]">Vendor</span>
                  <input
                    value={provVendor}
                    onChange={(e) => setProvVendor(e.target.value)}
                    placeholder="ollama"
                    className="h-8 w-full rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-canvas)] px-2.5 text-[12.5px] text-[var(--sx-text-primary)]"
                  />
                </label>
                <label className="block space-y-1 text-[11.5px]">
                  <span className="text-[var(--sx-text-secondary)]">Protocol</span>
                  <select
                    value={provProtocol}
                    onChange={(e) => setProvProtocol(e.target.value as ProviderProtocol)}
                    className="h-8 w-full rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-canvas)] px-2.5 text-[12.5px] text-[var(--sx-text-primary)]"
                  >
                    <option value="openai-compatible">OpenAI-compatible</option>
                    <option value="gemini">Google Gemini</option>
                    <option value="anthropic">Anthropic</option>
                    <option value="ollama">Ollama</option>
                  </select>
                </label>
                <label className="block space-y-1 text-[11.5px]">
                  <span className="text-[var(--sx-text-secondary)]">Locality</span>
                  <select
                    value={provLocality}
                    onChange={(e) => setProvLocality(e.target.value as ProviderLocality)}
                    className="h-8 w-full rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-canvas)] px-2.5 text-[12.5px] text-[var(--sx-text-primary)]"
                  >
                    <option value="local">Local</option>
                    <option value="cloud">Cloud</option>
                  </select>
                </label>
                <label className="block space-y-1 text-[11.5px] sm:col-span-2">
                  <span className="text-[var(--sx-text-secondary)]">Base URL</span>
                  <input
                    required
                    value={provBaseUrl}
                    onChange={(e) => setProvBaseUrl(e.target.value)}
                    placeholder="http://127.0.0.1:11434"
                    className="h-8 w-full rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-canvas)] px-2.5 font-mono text-[12px] text-[var(--sx-text-primary)]"
                  />
                </label>
                {provLocality === 'cloud' && (
                  <label className="block space-y-1 text-[11.5px] sm:col-span-2">
                    <span className="text-[var(--sx-text-secondary)]">Server API key env var (optional)</span>
                    <input
                      value={provEnvVar}
                      onChange={(e) => setProvEnvVar(e.target.value)}
                      placeholder="OPENAI_API_KEY"
                      className="h-8 w-full rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-canvas)] px-2.5 font-mono text-[12px] text-[var(--sx-text-primary)]"
                    />
                  </label>
                )}
              </div>
              <div className="mt-5 flex justify-end gap-2">
                <Button variant="tertiary" size="sm" onClick={() => setShowAddProvider(false)}>
                  Cancel
                </Button>
                <Button type="submit" variant="primary" size="sm">
                  Add provider
                </Button>
              </div>
            </form>
          </div>
        )}

        {/* Register Model Modal */}
        {registerProviderId && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs">
            <form
              onSubmit={handleRegisterModel}
              className="w-full max-w-md rounded-[var(--sx-radius-lg)] border border-[var(--sx-border-strong)] bg-[var(--sx-panel)] p-5 shadow-2xl"
            >
              <div className="flex items-center justify-between">
                <h3 className="text-[14.5px] font-semibold text-[var(--sx-text-primary)]">Register Model</h3>
                <Button variant="icon" size="sm" aria-label="Close" onClick={() => setRegisterProviderId(null)}>
                  <X className="h-4 w-4" />
                </Button>
              </div>
              <div className="mt-4 space-y-3">
                <label className="block space-y-1 text-[11.5px]">
                  <span className="text-[var(--sx-text-secondary)]">Model ID</span>
                  <input
                    required
                    value={newModelId}
                    onChange={(e) => setNewModelId(e.target.value)}
                    placeholder="qwen2.5-coder:32b"
                    className="h-8 w-full rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-canvas)] px-2.5 font-mono text-[12px] text-[var(--sx-text-primary)]"
                  />
                </label>
                <label className="block space-y-1 text-[11.5px]">
                  <span className="text-[var(--sx-text-secondary)]">Display name</span>
                  <input
                    value={newModelName}
                    onChange={(e) => setNewModelName(e.target.value)}
                    placeholder="Qwen 2.5 Coder 32B"
                    className="h-8 w-full rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-canvas)] px-2.5 text-[12.5px] text-[var(--sx-text-primary)]"
                  />
                </label>
                <label className="block space-y-1 text-[11.5px]">
                  <span className="text-[var(--sx-text-secondary)]">Context length</span>
                  <input
                    type="number"
                    value={newModelContext}
                    onChange={(e) => setNewModelContext(e.target.value)}
                    className="h-8 w-full rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-canvas)] px-2.5 font-mono text-[12px] text-[var(--sx-text-primary)]"
                  />
                </label>
                <div className="flex items-center gap-4 text-[12px] text-[var(--sx-text-secondary)]">
                  <label className="inline-flex items-center gap-1.5">
                    <input
                      type="checkbox"
                      checked={newModelTools}
                      onChange={(e) => setNewModelTools(e.target.checked)}
                      className="accent-[var(--sx-accent)]"
                    />
                    Tool calling
                  </label>
                  <label className="inline-flex items-center gap-1.5">
                    <input
                      type="checkbox"
                      checked={newModelReasoning}
                      onChange={(e) => setNewModelReasoning(e.target.checked)}
                      className="accent-[var(--sx-accent)]"
                    />
                    Reasoning
                  </label>
                </div>
              </div>
              <div className="mt-5 flex justify-end gap-2">
                <Button variant="tertiary" size="sm" onClick={() => setRegisterProviderId(null)}>
                  Cancel
                </Button>
                <Button type="submit" variant="primary" size="sm">
                  Register
                </Button>
              </div>
            </form>
          </div>
        )}
      </div>
    </div>
  );
};
