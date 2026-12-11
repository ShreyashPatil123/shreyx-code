import React, { useEffect, useMemo, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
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

interface ProviderPreset {
  id: string;
  label: string;
  vendor: string;
  protocol: ProviderProtocol;
  locality: ProviderLocality;
  baseUrl: string;
  keyPlaceholder: string;
  keyHint?: string;
}

const PROVIDER_PRESETS: ProviderPreset[] = [
  {
    id: 'nvidia',
    label: 'NVIDIA NIM',
    vendor: 'nvidia',
    protocol: 'openai-compatible',
    locality: 'cloud',
    baseUrl: 'https://integrate.api.nvidia.com/v1',
    keyPlaceholder: 'nvapi-...',
  },
  {
    id: 'openai',
    label: 'OpenAI',
    vendor: 'openai',
    protocol: 'openai-compatible',
    locality: 'cloud',
    baseUrl: 'https://api.openai.com/v1',
    keyPlaceholder: 'sk-...',
  },
  {
    id: 'anthropic',
    label: 'Anthropic',
    vendor: 'anthropic',
    protocol: 'anthropic-compatible',
    locality: 'cloud',
    baseUrl: 'https://api.anthropic.com/v1',
    keyPlaceholder: 'sk-ant-...',
  },
  {
    id: 'gemini',
    label: 'Google Gemini',
    vendor: 'google',
    protocol: 'gemini',
    locality: 'cloud',
    baseUrl: 'https://generativelanguage.googleapis.com',
    keyPlaceholder: 'AIza...',
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    vendor: 'openrouter',
    protocol: 'openai-compatible',
    locality: 'cloud',
    baseUrl: 'https://openrouter.ai/api/v1',
    keyPlaceholder: 'sk-or-...',
  },
  {
    id: 'groq',
    label: 'Groq',
    vendor: 'groq',
    protocol: 'openai-compatible',
    locality: 'cloud',
    baseUrl: 'https://api.groq.com/openai/v1',
    keyPlaceholder: 'gsk_...',
  },
  {
    id: 'deepseek',
    label: 'DeepSeek',
    vendor: 'deepseek',
    protocol: 'openai-compatible',
    locality: 'cloud',
    baseUrl: 'https://api.deepseek.com/v1',
    keyPlaceholder: 'sk-...',
  },
  {
    id: 'mistral',
    label: 'Mistral',
    vendor: 'mistral',
    protocol: 'openai-compatible',
    locality: 'cloud',
    baseUrl: 'https://api.mistral.ai/v1',
    keyPlaceholder: 'Paste Mistral API key',
  },
  {
    id: 'xai',
    label: 'xAI',
    vendor: 'xai',
    protocol: 'openai-compatible',
    locality: 'cloud',
    baseUrl: 'https://api.x.ai/v1',
    keyPlaceholder: 'xai-...',
  },
  {
    id: 'together',
    label: 'Together AI',
    vendor: 'together',
    protocol: 'openai-compatible',
    locality: 'cloud',
    baseUrl: 'https://api.together.xyz/v1',
    keyPlaceholder: 'Paste Together API key',
  },
  {
    id: 'ollama',
    label: 'Ollama',
    vendor: 'ollama',
    protocol: 'ollama',
    locality: 'local',
    baseUrl: 'http://127.0.0.1:11434',
    keyPlaceholder: '',
    keyHint: 'Runs locally — no API key needed',
  },
  {
    id: 'lmstudio',
    label: 'LM Studio',
    vendor: 'lmstudio',
    protocol: 'openai-compatible',
    locality: 'local',
    baseUrl: 'http://127.0.0.1:1234/v1',
    keyPlaceholder: '',
    keyHint: 'Runs locally — no API key needed',
  },
  {
    id: 'custom',
    label: 'Custom API',
    vendor: 'custom',
    protocol: 'openai-compatible',
    locality: 'cloud',
    baseUrl: '',
    keyPlaceholder: 'Paste API key (optional for local URLs)',
  },
];

function detectPresetFromApiKey(key: string): string | null {
  const trimmed = key.trim();
  if (trimmed.startsWith('nvapi-')) return 'nvidia';
  if (trimmed.startsWith('sk-ant-')) return 'anthropic';
  if (trimmed.startsWith('sk-or-')) return 'openrouter';
  if (trimmed.startsWith('gsk_')) return 'groq';
  if (trimmed.startsWith('AIza')) return 'gemini';
  if (trimmed.startsWith('xai-')) return 'xai';
  return null;
}

function inferLocalityFromUrl(rawUrl: string): ProviderLocality {
  try {
    const parsed = new URL(rawUrl.trim());
    const host = parsed.hostname.toLowerCase();
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      host === '[::1]' ||
      host === '0.0.0.0' ||
      /^10\./.test(host) ||
      /^192\.168\./.test(host) ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(host)
    ) {
      return 'local';
    }
  } catch {
    // ignore malformed partial URL while typing
  }
  return 'cloud';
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
  const [expandedProviderId, setExpandedProviderId] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [localityFilter, setLocalityFilter] = useState<'all' | 'ready' | 'local' | 'cloud'>('all');

  // Progressive disclosure panels
  const [showRoutePreview, setShowRoutePreview] = useState(false);
  const [showRoleOverrides, setShowRoleOverrides] = useState(false);
  const [previewRole, setPreviewRole] = useState<AgentRole>('developer');
  const [previewResult, setPreviewResult] = useState<{ ok: boolean; decision?: RoutingDecision; error?: string } | null>(
    null
  );

  // Streamlined Add Provider modal state
  const [showAddProvider, setShowAddProvider] = useState(false);
  const [selectedPresetId, setSelectedPresetId] = useState<string>('nvidia');
  const [provName, setProvName] = useState('');
  const [provProtocol, setProvProtocol] = useState<ProviderProtocol>('openai-compatible');
  const [provBaseUrl, setProvBaseUrl] = useState('https://integrate.api.nvidia.com/v1');
  const [provApiKey, setProvApiKey] = useState('');
  const [showApiKey, setShowApiKey] = useState(false);
  const [provModelId, setProvModelId] = useState('');
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [savingProvider, setSavingProvider] = useState(false);

  // Quick API Key update modal for existing providers
  const [keyModalProvider, setKeyModalProvider] = useState<ProviderWithStatus | null>(null);
  const [editApiKey, setEditApiKey] = useState('');
  const [showEditKey, setShowEditKey] = useState(false);
  const [savingKey, setSavingKey] = useState(false);

  // Manual model registration modal state
  const [registerProviderId, setRegisterProviderId] = useState<string | null>(null);
  const [newModelId, setNewModelId] = useState('');
  const [newModelName, setNewModelName] = useState('');
  const [newModelContext, setNewModelContext] = useState('128000');
  const [newModelTools, setNewModelTools] = useState(true);
  const [newModelReasoning, setNewModelReasoning] = useState(false);

  const activePreset = useMemo(
    () => PROVIDER_PRESETS.find((p) => p.id === selectedPresetId) ?? PROVIDER_PRESETS[0],
    [selectedPresetId]
  );

  const openAddProviderModal = (presetId = 'nvidia') => {
    const preset = PROVIDER_PRESETS.find((p) => p.id === presetId) ?? PROVIDER_PRESETS[0];
    setSelectedPresetId(preset.id);
    setProvName(preset.id === 'custom' ? '' : preset.label);
    setProvProtocol(preset.protocol);
    setProvBaseUrl(preset.baseUrl);
    setProvApiKey('');
    setShowApiKey(false);
    setProvModelId('');
    setShowAdvanced(false);
    setShowAddProvider(true);
  };

  const selectPreset = (preset: ProviderPreset) => {
    setSelectedPresetId(preset.id);
    setProvName(preset.id === 'custom' ? '' : preset.label);
    setProvProtocol(preset.protocol);
    setProvBaseUrl(preset.baseUrl);
    setShowAdvanced(false);
  };

  const handleApiKeyInputChange = (value: string) => {
    setProvApiKey(value);
    if (selectedPresetId === 'custom' && !provBaseUrl.trim()) {
      const detected = detectPresetFromApiKey(value);
      if (detected) {
        const preset = PROVIDER_PRESETS.find((p) => p.id === detected);
        if (preset) {
          setSelectedPresetId(preset.id);
          setProvName(preset.label);
          setProvProtocol(preset.protocol);
          setProvBaseUrl(preset.baseUrl);
        }
      }
    }
  };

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
    const isCustom = selectedPresetId === 'custom';
    const finalName = (provName.trim() || (isCustom ? '' : activePreset.label)).trim();
    const finalBaseUrl = (provBaseUrl.trim() || activePreset.baseUrl).trim();
    const finalLocality: ProviderLocality = isCustom
      ? inferLocalityFromUrl(finalBaseUrl)
      : activePreset.locality;

    if (!finalName || !finalBaseUrl) {
      onNotify('Enter a provider name and base URL.', 'error');
      return;
    }
    if (finalLocality === 'cloud' && !provApiKey.trim()) {
      onNotify('Paste your API key to connect.', 'error');
      return;
    }

    setSavingProvider(true);
    try {
      const res = await api.createProvider({
        name: finalName,
        vendor: isCustom ? finalName.toLowerCase().replace(/[^a-z0-9]+/g, '-') : activePreset.vendor,
        protocol: provProtocol,
        locality: finalLocality,
        baseUrl: finalBaseUrl,
        apiKeyEnvVar: null,
        apiKey: finalLocality === 'cloud' ? provApiKey.trim() : undefined,
        modelId: provModelId.trim() || undefined,
        autoTest: true,
        enabled: true,
      });

      setShowAddProvider(false);
      setProvApiKey('');
      setProvModelId('');
      await onRefresh();

      if (res.testResult?.ok) {
        const count = res.provider.models.length;
        onNotify(
          `Connected ${res.provider.name}${count > 0 ? ` · ${count} model${count === 1 ? '' : 's'} ready` : ''}.`,
          'success'
        );
      } else if (res.testResult?.error) {
        onNotify(`${res.provider.name} saved, but test failed: ${res.testResult.error}`, 'error');
      } else {
        onNotify(`${res.provider.name} added.`, 'success');
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to add provider.', 'error');
    } finally {
      setSavingProvider(false);
    }
  };

  const handleSaveProviderKey = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!keyModalProvider || !editApiKey.trim()) return;
    setSavingKey(true);
    try {
      const res = await api.updateProvider(keyModalProvider.id, {
        apiKey: editApiKey.trim(),
        autoTest: true,
        enabled: true,
      });
      setKeyModalProvider(null);
      setEditApiKey('');
      setShowEditKey(false);
      await onRefresh();
      if (res.testResult?.ok) {
        const count = res.provider.models.length;
        onNotify(
          `API key saved for ${res.provider.name}${count > 0 ? ` · ${count} model${count === 1 ? '' : 's'} ready` : ''}.`,
          'success'
        );
      } else if (res.testResult?.error) {
        onNotify(`API key saved, but connection check returned: ${res.testResult.error}`, 'error');
      } else {
        onNotify(`API key saved for ${res.provider.name}.`, 'success');
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to save API key.', 'error');
    } finally {
      setSavingKey(false);
    }
  };

  const handleClearProviderKey = async () => {
    if (!keyModalProvider) return;
    setSavingKey(true);
    try {
      await api.updateProvider(keyModalProvider.id, { clearApiKey: true });
      setKeyModalProvider(null);
      setEditApiKey('');
      await onRefresh();
      onNotify(`Removed saved API key for ${keyModalProvider.name}.`, 'info');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to clear API key.', 'error');
    } finally {
      setSavingKey(false);
    }
  };

  const handleRegisterModel = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!registerProviderId || !newModelId.trim()) return;
    try {
      await api.registerModel(registerProviderId, {
        modelId: newModelId.trim(),
        displayName: newModelName.trim() || newModelId.trim(),
        contextLength: Number(newModelContext) || 128000,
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

  const isCustomPreset = selectedPresetId === 'custom';
  const isLocalPreset = !isCustomPreset && activePreset.locality === 'local';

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
              <Button variant="secondary" size="sm" onClick={onOpenFreeFinder}>
                <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                Find Free Models
              </Button>
            )}
            <Button variant="primary" size="sm" onClick={() => openAddProviderModal('nvidia')}>
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              Add API / Provider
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
                const expanded = expandedProviderId === prov.id;
                return (
                  <div key={prov.id} className="px-4 py-3">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <button
                        type="button"
                        onClick={() => setExpandedProviderId(expanded ? null : prov.id)}
                        className="min-w-0 flex-1 text-left"
                      >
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
                            {prov.models.length} {prov.models.length === 1 ? 'model' : 'models'}
                          </span>
                          <span
                            className={`text-[11px] ${
                              ready ? 'text-[var(--sx-success)]' : 'text-[var(--sx-warning)]'
                            }`}
                          >
                            · {ready ? 'Ready' : prov.enabled ? 'API key needed' : 'Disabled'}
                          </span>
                          {prov.maskedCredential && (
                            <span className="font-mono text-[10.5px] text-[var(--sx-text-muted)]">
                              · {prov.maskedCredential}
                            </span>
                          )}
                        </div>
                        <div className="mt-0.5 truncate font-mono text-[11px] text-[var(--sx-text-muted)]">
                          {prov.baseUrl}
                        </div>
                      </button>

                      <div className="flex shrink-0 items-center gap-2">
                        {prov.locality === 'cloud' && (
                          <Button
                            variant={prov.credentialConfigured ? 'secondary' : 'primary'}
                            size="sm"
                            onClick={() => {
                              setKeyModalProvider(prov);
                              setEditApiKey('');
                              setShowEditKey(false);
                            }}
                          >
                            <KeyRound className="h-3 w-3" aria-hidden="true" />
                            {prov.credentialConfigured ? 'API Key' : 'Set API Key'}
                          </Button>
                        )}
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
                                  label: 'Add model ID',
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

                    {expanded && (
                      <div className="mt-3 border-t border-[var(--sx-border-subtle)] pt-2.5">
                        {prov.lastError && prov.lastStatus === 'error' && (
                          <p className="mb-2 text-[11.5px] text-[var(--sx-danger)]">{prov.lastError}</p>
                        )}
                        {prov.models.length === 0 ? (
                          <div className="flex items-center justify-between text-[12px] text-[var(--sx-text-muted)]">
                            <span>No models discovered yet. Click Test or add a model ID manually.</span>
                            <Button variant="tertiary" size="sm" onClick={() => setRegisterProviderId(prov.id)}>
                              <Plus className="h-3 w-3" /> Add model ID
                            </Button>
                          </div>
                        ) : (
                          <div className="flex flex-wrap gap-1.5">
                            {prov.models.slice(0, 24).map((m) => (
                              <span
                                key={m.id}
                                className="rounded-[var(--sx-radius-xs)] border border-[var(--sx-border-subtle)] bg-[var(--sx-canvas)] px-2 py-0.5 font-mono text-[11px] text-[var(--sx-text-secondary)]"
                              >
                                {m.displayName}
                              </span>
                            ))}
                            {prov.models.length > 24 && (
                              <span className="px-1.5 py-0.5 font-mono text-[11px] text-[var(--sx-text-muted)]">
                                +{prov.models.length - 24} more
                              </span>
                            )}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* Streamlined Add Provider Modal — pick provider, paste API key, done */}
        {showAddProvider && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs">
            <form
              onSubmit={handleCreateProvider}
              className="w-full max-w-lg rounded-[var(--sx-radius-lg)] border border-[var(--sx-border-strong)] bg-[var(--sx-panel)] p-5 shadow-2xl"
            >
              <div className="flex items-center justify-between">
                <h3 className="text-[15px] font-semibold text-[var(--sx-text-primary)]">Connect Model Provider</h3>
                <Button
                  type="button"
                  variant="icon"
                  size="sm"
                  aria-label="Close"
                  onClick={() => setShowAddProvider(false)}
                >
                  <X className="h-4 w-4" />
                </Button>
              </div>

              {/* 1-click provider selection */}
              <div className="mt-4">
                <div className="mb-2 text-[11.5px] font-medium text-[var(--sx-text-secondary)]">Provider</div>
                <div className="grid grid-cols-3 gap-1.5 sm:grid-cols-4">
                  {PROVIDER_PRESETS.map((preset) => {
                    const active = selectedPresetId === preset.id;
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() => selectPreset(preset)}
                        className={`flex items-center justify-between rounded-[var(--sx-radius-sm)] border px-2.5 py-1.5 text-left text-[12px] transition-colors ${
                          active
                            ? 'border-[var(--sx-text-primary)] bg-[var(--sx-hover)] font-medium text-[var(--sx-text-primary)]'
                            : 'border-[var(--sx-border-subtle)] bg-[var(--sx-canvas)] text-[var(--sx-text-secondary)] hover:border-[var(--sx-border-strong)] hover:text-[var(--sx-text-primary)]'
                        }`}
                      >
                        <span className="truncate">{preset.label}</span>
                        {active && <Check className="ml-1 h-3 w-3 shrink-0" />}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Only the required field(s) — zero unnecessary questions */}
              <div className="mt-4 space-y-3">
                {isCustomPreset && (
                  <>
                    <label className="block space-y-1 text-[11.5px]">
                      <span className="text-[var(--sx-text-secondary)]">Name</span>
                      <input
                        required
                        autoFocus
                        value={provName}
                        onChange={(e) => setProvName(e.target.value)}
                        placeholder="My Provider"
                        className="h-9 w-full rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-canvas)] px-3 text-[12.5px] text-[var(--sx-text-primary)] focus:border-[var(--sx-border-strong)] focus:outline-none"
                      />
                    </label>
                    <label className="block space-y-1 text-[11.5px]">
                      <span className="text-[var(--sx-text-secondary)]">Base URL</span>
                      <input
                        required
                        value={provBaseUrl}
                        onChange={(e) => setProvBaseUrl(e.target.value)}
                        placeholder="https://api.example.com/v1"
                        className="h-9 w-full rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-canvas)] px-3 font-mono text-[12px] text-[var(--sx-text-primary)] focus:border-[var(--sx-border-strong)] focus:outline-none"
                      />
                    </label>
                  </>
                )}

                {isLocalPreset ? (
                  <label className="block space-y-1 text-[11.5px]">
                    <span className="text-[var(--sx-text-secondary)]">Local server URL</span>
                    <input
                      required
                      value={provBaseUrl}
                      onChange={(e) => setProvBaseUrl(e.target.value)}
                      className="h-9 w-full rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-canvas)] px-3 font-mono text-[12px] text-[var(--sx-text-primary)] focus:border-[var(--sx-border-strong)] focus:outline-none"
                    />
                    <span className="block text-[11px] text-[var(--sx-text-muted)]">{activePreset.keyHint}</span>
                  </label>
                ) : (
                  <label className="block space-y-1 text-[11.5px]">
                    <span className="text-[var(--sx-text-secondary)]">
                      API Key{isCustomPreset ? ' (optional for local URLs)' : ''}
                    </span>
                    <div className="relative">
                      <input
                        required={!isCustomPreset}
                        autoFocus={!isCustomPreset}
                        type={showApiKey ? 'text' : 'password'}
                        value={provApiKey}
                        onChange={(e) => handleApiKeyInputChange(e.target.value)}
                        placeholder={activePreset.keyPlaceholder}
                        autoComplete="off"
                        spellCheck={false}
                        className="h-9 w-full rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-canvas)] pl-3 pr-9 font-mono text-[12.5px] text-[var(--sx-text-primary)] placeholder:text-[var(--sx-text-muted)] focus:border-[var(--sx-border-strong)] focus:outline-none"
                      />
                      <button
                        type="button"
                        aria-label={showApiKey ? 'Hide API key' : 'Show API key'}
                        onClick={() => setShowApiKey((v) => !v)}
                        className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-[var(--sx-text-muted)] hover:text-[var(--sx-text-primary)]"
                      >
                        {showApiKey ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                      </button>
                    </div>
                    <span className="block text-[11px] text-[var(--sx-text-muted)]">
                      Encrypted on the server · models are discovered automatically on save.
                    </span>
                  </label>
                )}

                {/* Optional Advanced toggle — hidden by default */}
                <div className="pt-1">
                  <button
                    type="button"
                    onClick={() => setShowAdvanced((v) => !v)}
                    className="inline-flex items-center gap-1 text-[11.5px] text-[var(--sx-text-muted)] hover:text-[var(--sx-text-primary)]"
                  >
                    {showAdvanced ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                    Advanced options
                  </button>

                  {showAdvanced && (
                    <div className="mt-2.5 grid grid-cols-1 gap-2.5 rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-canvas)]/50 p-3 sm:grid-cols-2">
                      {!isCustomPreset && (
                        <label className="block space-y-1 text-[11.5px] sm:col-span-2">
                          <span className="text-[var(--sx-text-secondary)]">Base URL</span>
                          <input
                            value={provBaseUrl}
                            onChange={(e) => setProvBaseUrl(e.target.value)}
                            className="h-8 w-full rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-canvas)] px-2.5 font-mono text-[12px] text-[var(--sx-text-primary)]"
                          />
                        </label>
                      )}
                      <label className="block space-y-1 text-[11.5px]">
                        <span className="text-[var(--sx-text-secondary)]">Protocol</span>
                        <select
                          value={provProtocol}
                          onChange={(e) => setProvProtocol(e.target.value as ProviderProtocol)}
                          className="h-8 w-full rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-canvas)] px-2 text-[12px] text-[var(--sx-text-primary)]"
                        >
                          <option value="openai-compatible">OpenAI-compatible</option>
                          <option value="anthropic-compatible">Anthropic</option>
                          <option value="gemini">Google Gemini</option>
                          <option value="ollama">Ollama</option>
                        </select>
                      </label>
                      <label className="block space-y-1 text-[11.5px]">
                        <span className="text-[var(--sx-text-secondary)]">Model ID (optional)</span>
                        <input
                          value={provModelId}
                          onChange={(e) => setProvModelId(e.target.value)}
                          placeholder="Auto-discovered if empty"
                          className="h-8 w-full rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-canvas)] px-2.5 font-mono text-[12px] text-[var(--sx-text-primary)]"
                        />
                      </label>
                    </div>
                  )}
                </div>
              </div>

              <div className="mt-5 flex justify-end gap-2">
                <Button type="button" variant="tertiary" size="sm" onClick={() => setShowAddProvider(false)}>
                  Cancel
                </Button>
                <Button type="submit" variant="primary" size="sm" disabled={savingProvider}>
                  {savingProvider && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  {savingProvider ? 'Connecting...' : 'Connect & Save'}
                </Button>
              </div>
            </form>
          </div>
        )}

        {/* Quick 1-field API Key Modal for Existing Providers */}
        {keyModalProvider && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs">
            <form
              onSubmit={handleSaveProviderKey}
              className="w-full max-w-md rounded-[var(--sx-radius-lg)] border border-[var(--sx-border-strong)] bg-[var(--sx-panel)] p-5 shadow-2xl"
            >
              <div className="flex items-center justify-between">
                <h3 className="text-[14.5px] font-semibold text-[var(--sx-text-primary)]">
                  {keyModalProvider.name} API Key
                </h3>
                <Button
                  type="button"
                  variant="icon"
                  size="sm"
                  aria-label="Close"
                  onClick={() => setKeyModalProvider(null)}
                >
                  <X className="h-4 w-4" />
                </Button>
              </div>

              <div className="mt-4 space-y-2">
                <div className="relative">
                  <input
                    required
                    autoFocus
                    type={showEditKey ? 'text' : 'password'}
                    value={editApiKey}
                    onChange={(e) => setEditApiKey(e.target.value)}
                    placeholder={
                      keyModalProvider.maskedCredential
                        ? `Current: ${keyModalProvider.maskedCredential} — paste new key`
                        : 'Paste API key'
                    }
                    autoComplete="off"
                    spellCheck={false}
                    className="h-9 w-full rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-canvas)] pl-3 pr-9 font-mono text-[12.5px] text-[var(--sx-text-primary)] placeholder:text-[var(--sx-text-muted)] focus:border-[var(--sx-border-strong)] focus:outline-none"
                  />
                  <button
                    type="button"
                    aria-label={showEditKey ? 'Hide API key' : 'Show API key'}
                    onClick={() => setShowEditKey((v) => !v)}
                    className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-[var(--sx-text-muted)] hover:text-[var(--sx-text-primary)]"
                  >
                    {showEditKey ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                  </button>
                </div>
                <p className="text-[11px] text-[var(--sx-text-muted)]">
                  Stored encrypted on the server and verified immediately.
                </p>
              </div>

              <div className="mt-5 flex items-center justify-between gap-2">
                {keyModalProvider.maskedCredential ? (
                  <Button
                    type="button"
                    variant="tertiary"
                    size="sm"
                    disabled={savingKey}
                    onClick={() => void handleClearProviderKey()}
                  >
                    Remove key
                  </Button>
                ) : (
                  <span />
                )}
                <div className="flex items-center gap-2">
                  <Button type="button" variant="tertiary" size="sm" onClick={() => setKeyModalProvider(null)}>
                    Cancel
                  </Button>
                  <Button type="submit" variant="primary" size="sm" disabled={savingKey}>
                    {savingKey && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                    {savingKey ? 'Saving...' : 'Save & Connect'}
                  </Button>
                </div>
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
                <h3 className="text-[14.5px] font-semibold text-[var(--sx-text-primary)]">Add Model ID</h3>
                <Button
                  type="button"
                  variant="icon"
                  size="sm"
                  aria-label="Close"
                  onClick={() => setRegisterProviderId(null)}
                >
                  <X className="h-4 w-4" />
                </Button>
              </div>
              <div className="mt-4 space-y-3">
                <label className="block space-y-1 text-[11.5px]">
                  <span className="text-[var(--sx-text-secondary)]">Model ID</span>
                  <input
                    required
                    autoFocus
                    value={newModelId}
                    onChange={(e) => setNewModelId(e.target.value)}
                    placeholder="meta/llama-3.3-70b-instruct"
                    className="h-8 w-full rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-canvas)] px-2.5 font-mono text-[12px] text-[var(--sx-text-primary)]"
                  />
                </label>
                <label className="block space-y-1 text-[11.5px]">
                  <span className="text-[var(--sx-text-secondary)]">Display name (optional)</span>
                  <input
                    value={newModelName}
                    onChange={(e) => setNewModelName(e.target.value)}
                    placeholder="Defaults to Model ID"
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
                <Button type="button" variant="tertiary" size="sm" onClick={() => setRegisterProviderId(null)}>
                  Cancel
                </Button>
                <Button type="submit" variant="primary" size="sm">
                  Add model
                </Button>
              </div>
            </form>
          </div>
        )}
      </div>
    </div>
  );
};
