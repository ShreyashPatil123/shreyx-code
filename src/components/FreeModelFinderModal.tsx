import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  KeyRound,
  Lock,
  LogIn,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  Unplug,
  X,
} from 'lucide-react';
import { api, type FreeFinderRegistryResponse } from '../api/client';
import type { ProviderWithStatus } from '../core/types';
import {
  STRICT_FREE_ONLY_CLASSIFICATIONS,
  type EnrichedFreeProvider,
  type FreeClassification,
  type ProviderConnectionGroup,
} from '../core/freeFinder/types';
import { Button, SegmentedTabs } from './ui/Controls';

type FilterTab = 'all' | 'free_only' | 'recurring_free' | 'trial_credits' | 'unverified';

interface FreeModelFinderModalProps {
  open: boolean;
  onClose: () => void;
  registeredProviders: ProviderWithStatus[];
  onSelectModel: (modelDbId: string, label: string) => void;
  onProvidersChanged: () => Promise<void>;
  onNotify: (msg: string, tone?: 'info' | 'error' | 'success') => void;
}

const GROUP_ORDER: Array<{
  id: ProviderConnectionGroup;
  title: string;
  subtitle: string;
  defaultOpen: boolean;
}> = [
  {
    id: 'connected_available',
    title: 'Connected and available',
    subtitle: 'Verified zero-cost providers ready for immediate routing',
    defaultOpen: true,
  },
  {
    id: 'requires_login',
    title: 'Requires login',
    subtitle: 'Supports official OAuth PKCE sign-in and automatic key provisioning',
    defaultOpen: true,
  },
  {
    id: 'requires_api_key',
    title: 'Requires API key',
    subtitle: 'Verified recurring-free or free-quota APIs configured via official developer key',
    defaultOpen: true,
  },
  {
    id: 'free_exhausted',
    title: 'Free access exhausted',
    subtitle: 'Temporarily rate-limited or quota-exhausted — excluded until reset',
    defaultOpen: true,
  },
  {
    id: 'trial_access',
    title: 'Trial access',
    subtitle: 'Time-limited trials or one-time promotional credits — blocked in Free-Only mode',
    defaultOpen: false,
  },
  {
    id: 'unverified',
    title: 'Unverified',
    subtitle: 'Auto-discovered or lacking independent billing proof — fail-closed excluded from Free-Only',
    defaultOpen: false,
  },
  {
    id: 'unavailable',
    title: 'Unavailable',
    subtitle: 'Paid-only, credit-card-gated, or discontinued endpoints',
    defaultOpen: false,
  },
];

const CLASSIFICATION_LABELS: Record<FreeClassification, { label: string; toneClass: string }> = {
  RECURRING_FREE: {
    label: 'Recurring Free',
    toneClass: 'text-[var(--sx-success)] border-[var(--sx-success)]/30 bg-[var(--sx-success)]/10',
  },
  FREE_QUOTA: {
    label: 'Free Quota',
    toneClass: 'text-[var(--sx-success)] border-[var(--sx-success)]/30 bg-[var(--sx-success)]/10',
  },
  FREE_MODEL: {
    label: 'Free Model',
    toneClass: 'text-[var(--sx-success)] border-[var(--sx-success)]/30 bg-[var(--sx-success)]/10',
  },
  LOCAL_SELF_HOSTED: {
    label: 'Local',
    toneClass: 'text-[var(--sx-accent)] border-[var(--sx-accent)]/30 bg-[var(--sx-accent)]/10',
  },
  TRIAL: {
    label: 'Trial Only',
    toneClass: 'text-[var(--sx-warning)] border-[var(--sx-warning)]/30 bg-[var(--sx-warning)]/10',
  },
  PROMOTIONAL_CREDIT: {
    label: 'Promo Credit',
    toneClass: 'text-[var(--sx-warning)] border-[var(--sx-warning)]/30 bg-[var(--sx-warning)]/10',
  },
  UNVERIFIED: {
    label: 'Unverified',
    toneClass: 'text-[var(--sx-text-muted)] border-[var(--sx-border-strong)] bg-[var(--sx-surface)]',
  },
  PAID: {
    label: 'Paid Only',
    toneClass: 'text-[var(--sx-danger)] border-[var(--sx-danger)]/30 bg-[var(--sx-danger)]/10',
  },
  DISCONTINUED: {
    label: 'Discontinued',
    toneClass: 'text-[var(--sx-danger)] border-[var(--sx-danger)]/30 bg-[var(--sx-danger)]/10',
  },
};

function formatContext(tokens: number): string {
  if (!tokens || tokens <= 0) return '—';
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1).replace(/\.0$/, '')}M ctx`;
  return `${Math.round(tokens / 1000)}K ctx`;
}

function formatShortDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  try {
    return iso.slice(0, 10);
  } catch {
    return '—';
  }
}

export const FreeModelFinderModal: React.FC<FreeModelFinderModalProps> = ({
  open,
  onClose,
  registeredProviders,
  onSelectModel,
  onProvidersChanged,
  onNotify,
}) => {
  const [data, setData] = useState<FreeFinderRegistryResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [togglingPolicy, setTogglingPolicy] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [filterTab, setFilterTab] = useState<FilterTab>('all');
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const [expandedConnectId, setExpandedConnectId] = useState<string | null>(null);
  const [expandedModelsId, setExpandedModelsId] = useState<Record<string, boolean>>({});

  // Guided API key connect form state (kept purely in React memory; never written to localStorage)
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [accountIdInput, setAccountIdInput] = useState('');
  const [runInferenceCheck, setRunInferenceCheck] = useState(true);
  const [busyProviderId, setBusyProviderId] = useState<string | null>(null);
  const [oauthFallbackLink, setOauthFallbackLink] = useState<{ providerId: string; url: string } | null>(null);

  const loadRegistry = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.getFreeRegistry();
      setData(res);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to load Free Model Finder.', 'error');
    } finally {
      setLoading(false);
    }
  }, [onNotify]);

  useEffect(() => {
    if (!open) return;
    void loadRegistry();
  }, [open, loadRegistry]);

  // Close on Escape
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  // Listen for OAuth PKCE popup completion message
  useEffect(() => {
    if (!open) return;
    const onMessage = (event: MessageEvent) => {
      const isTrustedOrigin =
        event.origin === window.location.origin ||
        event.origin.endsWith('.run.app') ||
        event.origin.startsWith('http://localhost') ||
        event.origin.startsWith('http://127.0.0.1');
      if (!isTrustedOrigin) return;
      const payload = event.data as {
        type?: string;
        providerId?: string;
        ok?: boolean;
        message?: string;
      } | null;
      if (!payload || payload.type !== 'SHREYX_OAUTH_COMPLETE') return;
      setOauthFallbackLink(null);
      setBusyProviderId(null);
      if (payload.ok) {
        onNotify(payload.message || 'Provider connected via OAuth PKCE.', 'success');
        void Promise.all([loadRegistry(), onProvidersChanged()]);
      } else {
        onNotify(payload.message || 'OAuth authorization was not completed.', 'error');
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [open, loadRegistry, onProvidersChanged, onNotify]);

  // Build quick lookup from (dbProviderId, modelId) -> ShreyX DB ModelDefinition.id
  const registeredModelLookup = useMemo(() => {
    const map = new Map<string, string>();
    for (const p of registeredProviders) {
      for (const m of p.models) {
        map.set(`${p.id}::${m.modelId}`, m.id);
      }
    }
    return map;
  }, [registeredProviders]);

  const handleScanProviders = async () => {
    setScanning(true);
    try {
      const res = await api.scanFreeProviders();
      setData(res);
      await onProvidersChanged();
      const log = res.snapshot.lastChangeLog;
      const summary = log
        ? `Scanned ${log.sourcesQueried.length} live sources · ${res.stats.recurringFreeModels} verified free models.`
        : 'Free provider registry refreshed.';
      onNotify(summary, 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Scan failed.', 'error');
    } finally {
      setScanning(false);
    }
  };

  const handleToggleFreeOnlyPolicy = async () => {
    if (!data) return;
    setTogglingPolicy(true);
    const nextEnforced = !Boolean(data.policy.freeOnlyEnforced || data.policy.mode === 'free-only');
    try {
      const res = await api.updateFreePolicy({ freeOnlyEnforced: nextEnforced });
      setData((prev) => (prev ? { ...prev, policy: res.policy } : prev));
      await onProvidersChanged();
      onNotify(
        nextEnforced
          ? 'Free-Only mode enabled. Paid, trial, and unverified models are strictly blocked.'
          : 'Free-Only enforcement disabled.',
        nextEnforced ? 'success' : 'info'
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to update Free-Only policy.', 'error');
    } finally {
      setTogglingPolicy(false);
    }
  };

  const handleStartOAuth = async (provider: EnrichedFreeProvider) => {
    setBusyProviderId(provider.id);
    setOauthFallbackLink(null);
    try {
      const res = await api.startFreeOAuth(provider.id);
      let popup: Window | null = null;
      try {
        popup = window.open(
          res.authorizationUrl,
          'shreyx_free_oauth',
          'width=560,height=720,menubar=no,toolbar=no,status=no'
        );
      } catch {
        popup = null;
      }
      if (!popup || popup.closed) {
        setOauthFallbackLink({ providerId: provider.id, url: res.authorizationUrl });
        setBusyProviderId(null);
        onNotify('Use the direct authorization link below to sign in with OpenRouter.', 'info');
      } else {
        onNotify(`Opened ${provider.name} OAuth PKCE sign-in window.`, 'info');
      }
    } catch (err) {
      setBusyProviderId(null);
      onNotify(err instanceof Error ? err.message : 'Unable to start OAuth sign-in.', 'error');
    }
  };

  const handleConnectSubmit = async (e: React.FormEvent, provider: EnrichedFreeProvider) => {
    e.preventDefault();
    setBusyProviderId(provider.id);
    try {
      const res = await api.connectFreeProvider({
        providerId: provider.id,
        apiKey: apiKeyInput.trim() || undefined,
        accountId: accountIdInput.trim() || undefined,
        authMethod: provider.authType === 'browser_login_key' ? 'browser_login_key' : 'manual_api_key',
        runInferenceCheck,
      });
      setApiKeyInput('');
      setAccountIdInput('');
      if (res.ok) {
        setExpandedConnectId(null);
        onNotify(
          `${provider.name} connected (${res.registeredModelsCount} model${res.registeredModelsCount === 1 ? '' : 's'}, ${res.latencyMs}ms${res.inferenceVerified ? ', inference verified' : ''}).`,
          'success'
        );
        await Promise.all([loadRegistry(), onProvidersChanged()]);
      } else {
        onNotify(res.error || `Failed to verify ${provider.name}.`, 'error');
        await loadRegistry();
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : `Connection failed for ${provider.name}.`, 'error');
    } finally {
      setBusyProviderId(null);
    }
  };

  const handleTestConnected = async (provider: EnrichedFreeProvider) => {
    setBusyProviderId(provider.id);
    try {
      const res = await api.connectFreeProvider({
        providerId: provider.id,
        runInferenceCheck: true,
      });
      await Promise.all([loadRegistry(), onProvidersChanged()]);
      if (res.ok) {
        onNotify(
          `${provider.name} verified in ${res.latencyMs}ms${res.inferenceVerified ? ' · live inference OK' : ''}.`,
          'success'
        );
      } else {
        onNotify(res.error || `${provider.name} verification failed.`, 'error');
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Connection test failed.', 'error');
    } finally {
      setBusyProviderId(null);
    }
  };

  const handleDisconnect = async (provider: EnrichedFreeProvider) => {
    setBusyProviderId(provider.id);
    try {
      await api.disconnectFreeProvider(provider.id);
      await Promise.all([loadRegistry(), onProvidersChanged()]);
      onNotify(`Disconnected ${provider.name} and removed vault credentials.`, 'info');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to disconnect provider.', 'error');
    } finally {
      setBusyProviderId(null);
    }
  };

  const filteredProviders = useMemo(() => {
    if (!data) return [];
    const q = searchQuery.trim().toLowerCase();
    return data.providers.filter((p) => {
      if (filterTab === 'free_only' && !STRICT_FREE_ONLY_CLASSIFICATIONS.has(p.classification)) {
        return false;
      }
      if (filterTab === 'recurring_free' && p.classification !== 'RECURRING_FREE') {
        return false;
      }
      if (
        filterTab === 'trial_credits' &&
        p.classification !== 'TRIAL' &&
        p.classification !== 'PROMOTIONAL_CREDIT'
      ) {
        return false;
      }
      if (filterTab === 'unverified' && p.classification !== 'UNVERIFIED') {
        return false;
      }
      if (!q) return true;
      if (
        p.name.toLowerCase().includes(q) ||
        p.vendor.toLowerCase().includes(q) ||
        p.freeQuota.toLowerCase().includes(q)
      ) {
        return true;
      }
      return p.models.some(
        (m) => m.displayName.toLowerCase().includes(q) || m.modelId.toLowerCase().includes(q)
      );
    });
  }, [data, searchQuery, filterTab]);

  const groupedProviders = useMemo(() => {
    const map = new Map<ProviderConnectionGroup, EnrichedFreeProvider[]>();
    for (const g of GROUP_ORDER) map.set(g.id, []);
    for (const p of filteredProviders) {
      map.get(p.group)?.push(p);
    }
    return map;
  }, [filteredProviders]);

  if (!open) return null;

  const freeOnlyActive = Boolean(data?.policy.freeOnlyEnforced || data?.policy.mode === 'free-only');

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Find Free Models"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-3 sm:p-6"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="flex max-h-[90vh] w-full max-w-[920px] flex-col overflow-hidden rounded-[var(--sx-radius-lg)] border border-[var(--sx-border-strong)] bg-[var(--sx-panel)]"
        style={{ boxShadow: 'var(--sx-shadow-floating)' }}
      >
        {/* Top Header */}
        <div className="flex flex-col gap-3 border-b border-[var(--sx-border-subtle)] bg-[var(--sx-sidebar)] px-5 py-3.5 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0 sm:flex-1">
            <div className="flex items-center gap-2">
              <Sparkles className="h-4 w-4 shrink-0 text-[var(--sx-accent)]" aria-hidden="true" />
              <h2 className="text-[15px] font-semibold tracking-tight text-[var(--sx-text-primary)]">
                Find Free Models
              </h2>
              {data && (
                <span className="font-mono text-[10.5px] text-[var(--sx-text-muted)]">
                  v{data.snapshot.version}
                </span>
              )}
            </div>
            <p className="mt-0.5 text-[12px] text-[var(--sx-text-secondary)]">
              Verified zero-cost AI inference providers with fail-closed billing checks and encrypted credential storage.
            </p>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {/* Free-Only Execution Guard Toggle */}
            <button
              type="button"
              role="switch"
              aria-checked={freeOnlyActive}
              disabled={togglingPolicy || !data}
              onClick={() => void handleToggleFreeOnlyPolicy()}
              className={`inline-flex h-8 items-center gap-2 rounded-[var(--sx-radius-sm)] border px-2.5 text-[12px] font-medium transition-colors ${
                freeOnlyActive
                  ? 'border-[var(--sx-success)]/50 bg-[var(--sx-success)]/12 text-[var(--sx-success)]'
                  : 'border-[var(--sx-border-subtle)] bg-[var(--sx-raised)] text-[var(--sx-text-secondary)] hover:border-[var(--sx-border-strong)] hover:text-[var(--sx-text-primary)]'
              }`}
              title="Block all paid, trial, promotional-credit, and unverified endpoints"
            >
              <ShieldCheck className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>Free Only: {freeOnlyActive ? 'On' : 'Off'}</span>
            </button>

            <Button
              variant="secondary"
              size="md"
              disabled={scanning}
              onClick={() => void handleScanProviders()}
            >
              <RefreshCw className={`h-3.5 w-3.5 ${scanning ? 'animate-spin' : ''}`} aria-hidden="true" />
              <span>{scanning ? 'Scanning...' : 'Scan providers'}</span>
            </Button>

            <Button variant="icon" size="md" onClick={onClose} aria-label="Close Find Free Models">
              <X className="h-4 w-4" aria-hidden="true" />
            </Button>
          </div>
        </div>

        {/* Search, Filter Tabs & Live Scan Metadata */}
        <div className="space-y-2.5 border-b border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] px-5 py-3">
          <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
            <div className="relative flex-1 sm:max-w-[300px]">
              <Search
                className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--sx-text-muted)]"
                aria-hidden="true"
              />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search free models or providers..."
                aria-label="Search free models or providers"
                className="h-8 w-full rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-surface)] pl-8 pr-3 text-[12px] text-[var(--sx-text-primary)] placeholder:text-[var(--sx-text-muted)] focus:border-[var(--sx-border-strong)] focus:outline-none"
              />
            </div>

            <div className="overflow-x-auto">
              <SegmentedTabs<FilterTab>
                ariaLabel="Filter free providers"
                size="xs"
                value={filterTab}
                onChange={setFilterTab}
                items={[
                  { id: 'all', label: 'All' },
                  { id: 'free_only', label: 'Free Only' },
                  { id: 'recurring_free', label: 'Recurring Free' },
                  { id: 'trial_credits', label: 'Trial / Credits' },
                  { id: 'unverified', label: 'Unverified' },
                ]}
              />
            </div>
          </div>

          {data && (
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--sx-text-muted)]">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 tabular-nums">
                <span>
                  <strong className="font-medium text-[var(--sx-text-primary)]">
                    {data.stats.connectedFreeProviders}
                  </strong>{' '}
                  connected free
                </span>
                <span aria-hidden="true">·</span>
                <span>
                  <strong className="font-medium text-[var(--sx-text-primary)]">
                    {data.stats.recurringFreeModels}
                  </strong>{' '}
                  verified free models
                </span>
                <span aria-hidden="true">·</span>
                <span>{data.stats.unverifiedProviders} unverified</span>
                <span aria-hidden="true">·</span>
                <span>{data.stats.requestsLast24h} req (24h)</span>
              </div>
              <div className="font-mono text-[10.5px]">
                Last scan: {formatShortDate(data.snapshot.lastScannedAt)}
                {data.snapshot.lastChangeLog &&
                  data.snapshot.lastChangeLog.sourcesQueried.length > 0 &&
                  ` · ${data.snapshot.lastChangeLog.sourcesQueried.filter((s) => s.ok).length}/${data.snapshot.lastChangeLog.sourcesQueried.length} live sources`}
              </div>
            </div>
          )}
        </div>

        {/* Provider Groups Body */}
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4 space-y-5">
          {loading && !data ? (
            <div className="flex items-center justify-center py-16 text-[13px] text-[var(--sx-text-muted)]">
              <RefreshCw className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />
              Discovering free providers and checking credentials...
            </div>
          ) : (
            GROUP_ORDER.map((group) => {
              const items = groupedProviders.get(group.id) ?? [];
              if (items.length === 0) return null;

              const forceExpand =
                searchQuery.trim().length > 0 ||
                (filterTab === 'unverified' && group.id === 'unverified') ||
                (filterTab === 'trial_credits' && group.id === 'trial_access');

              const isCollapsed = forceExpand
                ? false
                : collapsedGroups[group.id] !== undefined
                  ? collapsedGroups[group.id]
                  : !group.defaultOpen;

              return (
                <section key={group.id} className="space-y-2">
                  <button
                    type="button"
                    aria-expanded={!isCollapsed}
                    onClick={() =>
                      setCollapsedGroups((prev) => ({ ...prev, [group.id]: !isCollapsed }))
                    }
                    className="flex w-full items-center justify-between gap-2 text-left"
                  >
                    <div className="flex items-center gap-1.5 min-w-0">
                      {isCollapsed ? (
                        <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--sx-text-muted)]" aria-hidden="true" />
                      ) : (
                        <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--sx-text-muted)]" aria-hidden="true" />
                      )}
                      <h3 className="text-[12.5px] font-semibold text-[var(--sx-text-primary)]">
                        {group.title}
                      </h3>
                      <span className="font-mono text-[11px] text-[var(--sx-text-muted)] tabular-nums">
                        ({items.length})
                      </span>
                    </div>
                    <span className="hidden truncate text-[11px] text-[var(--sx-text-muted)] sm:inline">
                      {group.subtitle}
                    </span>
                  </button>

                  {!isCollapsed && (
                    <div className="space-y-2.5">
                      {items.map((provider) => {
                        const clsMeta = CLASSIFICATION_LABELS[provider.classification];
                        const isBusy = busyProviderId === provider.id;
                        const isConnecting = expandedConnectId === provider.id;
                        const showAllModels = Boolean(expandedModelsId[provider.id]);
                        const q = searchQuery.trim().toLowerCase();
                        const matchingModels = q
                          ? provider.models.filter(
                              (m) =>
                                m.displayName.toLowerCase().includes(q) ||
                                m.modelId.toLowerCase().includes(q) ||
                                provider.name.toLowerCase().includes(q)
                            )
                          : provider.models;
                        const visibleModels = showAllModels ? matchingModels : matchingModels.slice(0, 4);
                        const canConnect =
                          provider.classification !== 'DISCONTINUED' &&
                          provider.classification !== 'PAID' &&
                          provider.locality !== 'local';

                        return (
                          <div
                            key={provider.id}
                            className="rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-surface)] p-3.5 space-y-3"
                          >
                            {/* Provider Header Row */}
                            <div className="flex flex-wrap items-start justify-between gap-3">
                              <div className="min-w-0 space-y-1">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="text-[13.5px] font-semibold text-[var(--sx-text-primary)]">
                                    {provider.name}
                                  </span>
                                  <span
                                    className={`inline-flex items-center rounded border px-1.5 py-0.5 text-[10.5px] font-medium ${clsMeta.toneClass}`}
                                  >
                                    {clsMeta.label}
                                  </span>
                                  {provider.account.connected && (
                                    <span className="inline-flex items-center gap-1 text-[11px] text-[var(--sx-success)]">
                                      <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                                      Connected
                                    </span>
                                  )}
                                  <span className="font-mono text-[10.5px] text-[var(--sx-text-muted)]">
                                    Verified {formatShortDate(provider.verifiedAt)}
                                  </span>
                                </div>
                                <p className="text-[12px] text-[var(--sx-text-secondary)]">
                                  {provider.evidence.summary}
                                </p>
                              </div>

                              {/* Action Controls */}
                              <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                                {provider.account.connected ? (
                                  <>
                                    <Button
                                      variant="secondary"
                                      size="sm"
                                      disabled={isBusy}
                                      onClick={() => void handleTestConnected(provider)}
                                    >
                                      <RefreshCw
                                        className={`h-3 w-3 ${isBusy ? 'animate-spin' : ''}`}
                                        aria-hidden="true"
                                      />
                                      <span>Test</span>
                                    </Button>
                                    {provider.locality !== 'local' && (
                                      <Button
                                        variant="tertiary"
                                        size="sm"
                                        disabled={isBusy}
                                        onClick={() => void handleDisconnect(provider)}
                                        title="Remove credentials or disable provider"
                                      >
                                        <Unplug className="h-3 w-3" aria-hidden="true" />
                                        <span>Disconnect</span>
                                      </Button>
                                    )}
                                  </>
                                ) : canConnect ? (
                                  <>
                                    {provider.oauthSupported && provider.id === 'openrouter' && (
                                      <Button
                                        variant="primary"
                                        size="sm"
                                        disabled={isBusy}
                                        onClick={() => void handleStartOAuth(provider)}
                                      >
                                        <LogIn className="h-3 w-3" aria-hidden="true" />
                                        <span>Connect via OAuth</span>
                                      </Button>
                                    )}
                                    <Button
                                      variant={provider.oauthSupported && provider.id === 'openrouter' ? 'secondary' : 'primary'}
                                      size="sm"
                                      onClick={() => {
                                        setApiKeyInput('');
                                        setAccountIdInput('');
                                        setExpandedConnectId(isConnecting ? null : provider.id);
                                      }}
                                    >
                                      <KeyRound className="h-3 w-3" aria-hidden="true" />
                                      <span>{isConnecting ? 'Close' : 'Connect key'}</span>
                                    </Button>
                                  </>
                                ) : provider.locality === 'local' ? (
                                  <Button
                                    variant="secondary"
                                    size="sm"
                                    disabled={scanning}
                                    onClick={() => void handleScanProviders()}
                                  >
                                    <RefreshCw className="h-3 w-3" aria-hidden="true" />
                                    <span>Probe local</span>
                                  </Button>
                                ) : null}

                                <a
                                  href={provider.docsUrl}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-flex h-7 items-center gap-1 rounded-[var(--sx-radius-sm)] px-2 text-[11px] text-[var(--sx-text-muted)] hover:bg-[var(--sx-hover)] hover:text-[var(--sx-text-primary)]"
                                >
                                  <span>Docs</span>
                                  <ExternalLink className="h-3 w-3" aria-hidden="true" />
                                </a>
                              </div>
                            </div>

                            {/* OAuth Popup Blocked Fallback Link */}
                            {oauthFallbackLink?.providerId === provider.id && (
                              <div className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--sx-radius-sm)] border border-[var(--sx-accent)]/40 bg-[var(--sx-accent-surface)] px-3 py-2 text-[12px]">
                                <span className="text-[var(--sx-text-primary)]">
                                  Popup blocked by browser. Continue authorization in a new tab:
                                </span>
                                <a
                                  href={oauthFallbackLink.url}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-flex items-center gap-1 font-medium text-[var(--sx-accent)] underline"
                                >
                                  <span>Authorize {provider.name}</span>
                                  <ExternalLink className="h-3 w-3" aria-hidden="true" />
                                </a>
                              </div>
                            )}

                            {/* Quota, Rate Limits, Card Requirement & Data Retention */}
                            <div className="grid grid-cols-1 gap-x-4 gap-y-1.5 border-t border-[var(--sx-border-subtle)]/70 pt-2.5 text-[11.5px] sm:grid-cols-2">
                              <div>
                                <span className="text-[var(--sx-text-muted)]">Free quota: </span>
                                <span className="text-[var(--sx-text-secondary)]">{provider.freeQuota}</span>
                              </div>
                              <div>
                                <span className="text-[var(--sx-text-muted)]">Rate limits: </span>
                                <span className="text-[var(--sx-text-secondary)]">{provider.rateLimits}</span>
                              </div>
                              <div>
                                <span className="text-[var(--sx-text-muted)]">Billing check: </span>
                                <span className="text-[var(--sx-text-secondary)]">{provider.paymentMethodRequirement}</span>
                              </div>
                              <div>
                                <span className="text-[var(--sx-text-muted)]">Privacy / terms: </span>
                                <span className="text-[var(--sx-text-secondary)]">{provider.evidence.dataRetentionNote}</span>
                              </div>
                            </div>

                            {/* Connected Account Vault Status */}
                            {provider.account.connected && (
                              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-[var(--sx-radius-sm)] bg-[var(--sx-panel)] px-2.5 py-1.5 font-mono text-[11px] text-[var(--sx-text-muted)]">
                                <span className="inline-flex items-center gap-1 text-[var(--sx-text-secondary)]">
                                  <Lock className="h-3 w-3 text-[var(--sx-success)]" aria-hidden="true" />
                                  {provider.account.storageBackend || 'vault'}
                                </span>
                                {provider.account.maskedCredential && <span>{provider.account.maskedCredential}</span>}
                                {provider.account.lastLatencyMs !== null && (
                                  <span>{provider.account.lastLatencyMs}ms</span>
                                )}
                                {provider.account.planQuotaInfo && (
                                  <span className="text-[var(--sx-text-secondary)]">{provider.account.planQuotaInfo}</span>
                                )}
                              </div>
                            )}

                            {/* Exhaustion / Error Banner */}
                            {(provider.account.exhaustedReason || provider.account.testError) && (
                              <div className="flex items-start gap-2 rounded-[var(--sx-radius-sm)] border border-[var(--sx-warning)]/35 bg-[var(--sx-warning-surface)] px-2.5 py-1.5 text-[11.5px] text-[var(--sx-warning)]">
                                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                                <span>{provider.account.exhaustedReason || provider.account.testError}</span>
                              </div>
                            )}

                            {/* Guided API Key Setup Form */}
                            {isConnecting && (
                              <form
                                onSubmit={(e) => void handleConnectSubmit(e, provider)}
                                className="space-y-2.5 rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-strong)] bg-[var(--sx-panel)] p-3"
                              >
                                <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px]">
                                  <span className="font-medium text-[var(--sx-text-primary)]">
                                    Guided setup — stored encrypted in server vault (never browser storage)
                                  </span>
                                  <a
                                    href={provider.signupUrl}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="inline-flex items-center gap-1 text-[var(--sx-accent)] hover:underline"
                                  >
                                    <span>1. Create official API key</span>
                                    <ExternalLink className="h-3 w-3" aria-hidden="true" />
                                  </a>
                                </div>

                                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                                  <input
                                    type="password"
                                    autoComplete="off"
                                    required
                                    value={apiKeyInput}
                                    onChange={(e) => setApiKeyInput(e.target.value)}
                                    placeholder={`2. Paste ${provider.name} API key...`}
                                    aria-label={`${provider.name} API key`}
                                    className={`h-8 rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-canvas)] px-2.5 font-mono text-[12px] text-[var(--sx-text-primary)] focus:border-[var(--sx-accent)] focus:outline-none ${
                                      provider.requiresAccountId ? '' : 'sm:col-span-2'
                                    }`}
                                  />
                                  {provider.requiresAccountId && (
                                    <input
                                      type="text"
                                      autoComplete="off"
                                      required
                                      value={accountIdInput}
                                      onChange={(e) => setAccountIdInput(e.target.value)}
                                      placeholder="Cloudflare 32-char Account ID"
                                      aria-label="Cloudflare Account ID"
                                      className="h-8 rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-canvas)] px-2.5 font-mono text-[12px] text-[var(--sx-text-primary)] focus:border-[var(--sx-accent)] focus:outline-none"
                                    />
                                  )}
                                </div>

                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <label className="inline-flex items-center gap-1.5 text-[11.5px] text-[var(--sx-text-secondary)]">
                                    <input
                                      type="checkbox"
                                      checked={runInferenceCheck}
                                      onChange={(e) => setRunInferenceCheck(e.target.checked)}
                                    />
                                    <span>Verify live zero-cost inference ping</span>
                                  </label>
                                  <div className="flex items-center gap-1.5">
                                    <Button
                                      variant="tertiary"
                                      size="sm"
                                      onClick={() => setExpandedConnectId(null)}
                                    >
                                      Cancel
                                    </Button>
                                    <Button type="submit" variant="primary" size="sm" disabled={isBusy}>
                                      {isBusy ? 'Verifying...' : 'Verify & Connect'}
                                    </Button>
                                  </div>
                                </div>
                              </form>
                            )}

                            {/* Discovered Models Table */}
                            {visibleModels.length > 0 && (
                              <div className="space-y-1 border-t border-[var(--sx-border-subtle)]/70 pt-2.5">
                                <div className="flex items-center justify-between text-[11px] text-[var(--sx-text-muted)]">
                                  <span>
                                    Discovered models ({matchingModels.length})
                                  </span>
                                  {matchingModels.length > 4 && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setExpandedModelsId((prev) => ({
                                          ...prev,
                                          [provider.id]: !prev[provider.id],
                                        }))
                                      }
                                      className="text-[var(--sx-accent)] hover:underline"
                                    >
                                      {showAllModels ? 'Show fewer' : `Show all ${matchingModels.length}`}
                                    </button>
                                  )}
                                </div>

                                <div className="divide-y divide-[var(--sx-border-subtle)]/60 rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)]/80 bg-[var(--sx-panel)]">
                                  {visibleModels.map((m) => {
                                    const dbModelId = provider.account.registeredProviderId
                                      ? registeredModelLookup.get(
                                          `${provider.account.registeredProviderId}::${m.modelId}`
                                        )
                                      : undefined;
                                    return (
                                      <div
                                        key={`${provider.id}:${m.modelId}`}
                                        className="flex items-center justify-between gap-3 px-2.5 py-1.5 text-[11.5px]"
                                      >
                                        <div className="min-w-0">
                                          <div className="flex items-center gap-2">
                                            <span className="truncate font-medium text-[var(--sx-text-primary)]">
                                              {m.displayName}
                                            </span>
                                            {m.inputPricePerMillionUsd === 0 && m.outputPricePerMillionUsd === 0 && (
                                              <span className="shrink-0 font-mono text-[10px] text-[var(--sx-success)]">
                                                $0
                                              </span>
                                            )}
                                          </div>
                                          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-[10.5px] text-[var(--sx-text-muted)]">
                                            <span className="truncate">{m.modelId}</span>
                                            <span>·</span>
                                            <span>{formatContext(m.contextLength)}</span>
                                            {m.toolCalling && <span>· tools</span>}
                                            {m.reasoning && <span>· reasoning</span>}
                                            {m.vision && <span>· vision</span>}
                                          </div>
                                        </div>

                                        {dbModelId && provider.account.connected && (
                                          <Button
                                            variant="secondary"
                                            size="sm"
                                            onClick={() => {
                                              onSelectModel(dbModelId, m.displayName);
                                              onClose();
                                            }}
                                          >
                                            <Check className="h-3 w-3" aria-hidden="true" />
                                            <span>Use</span>
                                          </Button>
                                        )}
                                      </div>
                                    );
                                  })}
                                </div>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </section>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
};
