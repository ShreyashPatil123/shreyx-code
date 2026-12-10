import React, { useEffect, useState } from 'react';
import { Check, ExternalLink, Globe, KeyRound, RefreshCw, ShieldCheck, Trash2 } from 'lucide-react';
import { api } from '../api/client';
import type { ResearchProviderId, ResearchProviderStatus, ResearchSettings } from '../core/types';

interface WebResearchSettingsViewProps {
  onNotify: (msg: string) => void;
}

const API_KEY_PROVIDERS: Array<{
  id: 'tavily' | 'serpapi' | 'brave';
  label: string;
  tierNote: string;
  signupUrl: string;
}> = [
  {
    id: 'tavily',
    label: 'Tavily Search',
    tierNote: '1,000 free requests/month · no credit card required',
    signupUrl: 'https://tavily.com/',
  },
  {
    id: 'serpapi',
    label: 'SerpAPI',
    tierNote: '250 free searches/month · no credit card required',
    signupUrl: 'https://serpapi.com/',
  },
  {
    id: 'brave',
    label: 'Brave Search API',
    tierNote: '$5 monthly free credit (~1,000 queries) · credit card required by Brave',
    signupUrl: 'https://brave.com/search/api/',
  },
];

export const WebResearchSettingsView: React.FC<WebResearchSettingsViewProps> = ({ onNotify }) => {
  const [settings, setSettings] = useState<ResearchSettings | null>(null);
  const [providers, setProviders] = useState<ResearchProviderStatus[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [searxUrl, setSearxUrl] = useState('');
  const [keyDrafts, setKeyDrafts] = useState<Record<string, string>>({
    tavily: '',
    serpapi: '',
    brave: '',
  });

  const load = async () => {
    setLoading(true);
    try {
      const res = await api.getResearchStatus();
      setSettings(res.settings);
      setProviders(res.providers);
      setSearxUrl(res.settings.searxngBaseUrl ?? '');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to load web research settings');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const updatePolicy = async (patch: {
    freeOnlyMode?: boolean;
    allowPaidFallback?: boolean;
    searxngBaseUrl?: string;
    enabledProviders?: Partial<Record<ResearchProviderId, boolean>>;
    apiKeys?: Partial<Record<'tavily' | 'serpapi' | 'brave', string>>;
  }, successMsg: string) => {
    setSaving(true);
    try {
      const res = await api.updateResearchSettings(patch);
      setSettings(res.settings);
      setProviders(res.providers);
      setSearxUrl(res.settings.searxngBaseUrl ?? '');
      onNotify(successMsg);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to update research settings');
    } finally {
      setSaving(false);
    }
  };

  const handleSaveKey = async (providerId: 'tavily' | 'serpapi' | 'brave') => {
    const secret = (keyDrafts[providerId] ?? '').trim();
    if (!secret) return;
    await updatePolicy(
      { apiKeys: { [providerId]: secret } },
      `Saved ${providerId} API key in encrypted server vault`
    );
    setKeyDrafts((prev) => ({ ...prev, [providerId]: '' }));
  };

  const handleRemoveKey = async (providerId: 'tavily' | 'serpapi' | 'brave') => {
    await updatePolicy(
      { apiKeys: { [providerId]: '' } },
      `Removed ${providerId} API key from server vault`
    );
  };

  if (loading && !settings) {
    return (
      <div className="p-6 text-[12.5px] text-[var(--sx-text-muted)]">
        Loading web research providers...
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex items-start justify-between gap-4 border-b border-[var(--sx-border-subtle)] pb-4">
        <div>
          <h2 className="text-[16px] font-semibold tracking-tight text-[var(--sx-text-primary)]">
            Free-First Secure Web Research
          </h2>
          <p className="mt-1 text-[12.5px] text-[var(--sx-text-secondary)]">
            ShreyX Code searches the public web using zero-cost providers first and never upgrades to paid calls automatically.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void load()}
          disabled={loading}
          className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-strong)] bg-[var(--sx-raised)] px-3 text-[12px] font-medium text-[var(--sx-text-primary)] hover:bg-[var(--sx-hover)] disabled:opacity-50"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
          <span>Refresh</span>
        </button>
      </div>

      {/* Security & Cost Guardrails */}
      <section className="rounded-[var(--sx-radius-lg)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] p-4">
        <div className="flex items-start gap-2.5">
          <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-[var(--sx-text-secondary)]" aria-hidden="true" />
          <div className="min-w-0 flex-1 space-y-3">
            <div>
              <h3 className="text-[13px] font-semibold text-[var(--sx-text-primary)]">
                Cost & Network Safety Policy
              </h3>
              <p className="mt-0.5 text-[12px] text-[var(--sx-text-muted)]">
                All fetched URLs are restricted to public HTTP/HTTPS hosts (loopback, private LAN, and cloud metadata IPs are blocked), redirect chains are re-validated at every hop, and fetched content is isolated as untrusted data.
              </p>
            </div>

            {settings && (
              <div className="grid gap-2.5 pt-1 sm:grid-cols-2">
                <label className="flex cursor-pointer items-start justify-between gap-3 rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-canvas)] px-3 py-2.5">
                  <div>
                    <div className="text-[12.5px] font-medium text-[var(--sx-text-primary)]">
                      Free-only mode
                    </div>
                    <div className="mt-0.5 text-[11.5px] text-[var(--sx-text-muted)]">
                      Block any paid search requests when free monthly quotas are exhausted.
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={settings.freeOnlyMode}
                    disabled={saving}
                    onChange={(e) =>
                      void updatePolicy(
                        {
                          freeOnlyMode: e.target.checked,
                          ...(e.target.checked ? { allowPaidFallback: false } : {}),
                        },
                        e.target.checked ? 'Free-only web research enforced' : 'Free-only restriction relaxed'
                      )
                    }
                    className="mt-0.5 h-4 w-4 accent-[var(--sx-accent)]"
                  />
                </label>

                <label className="flex cursor-pointer items-start justify-between gap-3 rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-canvas)] px-3 py-2.5">
                  <div>
                    <div className="text-[12.5px] font-medium text-[var(--sx-text-primary)]">
                      Allow explicit paid fallback
                    </div>
                    <div className="mt-0.5 text-[11.5px] text-[var(--sx-text-muted)]">
                      Only allow billed search requests after you explicitly disable free-only mode.
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={settings.allowPaidFallback && !settings.freeOnlyMode}
                    disabled={saving || settings.freeOnlyMode}
                    onChange={(e) =>
                      void updatePolicy(
                        { allowPaidFallback: e.target.checked },
                        e.target.checked ? 'Paid fallback opted in' : 'Paid fallback disabled'
                      )
                    }
                    className="mt-0.5 h-4 w-4 accent-[var(--sx-accent)] disabled:opacity-40"
                  />
                </label>
              </div>
            )}
          </div>
        </div>
      </section>

      {/* Self-Hosted SearXNG */}
      <section className="rounded-[var(--sx-radius-lg)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] p-4">
        <div className="flex items-center gap-2">
          <Globe className="h-4 w-4 text-[var(--sx-text-secondary)]" aria-hidden="true" />
          <h3 className="text-[13px] font-semibold text-[var(--sx-text-primary)]">
            Self-Hosted SearXNG Endpoint (Optional, Unlimited Free)
          </h3>
        </div>
        <p className="mt-1 text-[12px] text-[var(--sx-text-muted)]">
          Point to a public HTTPS SearXNG instance with JSON search enabled to prioritize it ahead of DuckDuckGo Lite.
        </p>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void updatePolicy(
              { searxngBaseUrl: searxUrl.trim() },
              searxUrl.trim() ? 'Saved SearXNG endpoint' : 'Cleared SearXNG endpoint'
            );
          }}
          className="mt-3 flex flex-wrap items-center gap-2"
        >
          <input
            type="url"
            value={searxUrl}
            onChange={(e) => setSearxUrl(e.target.value)}
            placeholder="https://search.example.org"
            aria-label="SearXNG base URL"
            className="min-w-[240px] flex-1 rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-strong)] bg-[var(--sx-canvas)] px-3 py-1.5 font-mono text-[12px] text-[var(--sx-text-primary)] placeholder:text-[var(--sx-text-muted)] focus:outline-none"
          />
          <button
            type="submit"
            disabled={saving}
            className="inline-flex h-8 items-center gap-1.5 whitespace-nowrap rounded-[var(--sx-radius-sm)] bg-[var(--sx-accent)] px-3 text-[12px] font-semibold text-[var(--sx-accent-ink)] hover:bg-[var(--sx-accent-hover)] disabled:opacity-50"
          >
            <Check className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Save URL</span>
          </button>
        </form>
      </section>

      {/* Optional Free-Tier API Keys */}
      <section className="space-y-3 rounded-[var(--sx-radius-lg)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] p-4">
        <div className="flex items-center gap-2">
          <KeyRound className="h-4 w-4 text-[var(--sx-text-secondary)]" aria-hidden="true" />
          <h3 className="text-[13px] font-semibold text-[var(--sx-text-primary)]">
            Optional Search API Keys (Encrypted Server Vault)
          </h3>
        </div>
        <p className="text-[12px] text-[var(--sx-text-muted)]">
          Zero-key providers work immediately out of the box. Add optional free-tier keys below for richer search coverage; keys are stored encrypted on the server and never returned to the browser.
        </p>

        <div className="space-y-2.5">
          {API_KEY_PROVIDERS.map((item) => {
            const status = providers.find((p) => p.id === item.id);
            const configured = Boolean(status?.configured);
            return (
              <div
                key={item.id}
                className="rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-canvas)] p-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2 text-[12.5px] font-medium text-[var(--sx-text-primary)]">
                      <span>{item.label}</span>
                      <span aria-hidden="true" className="text-[var(--sx-text-muted)]">·</span>
                      <span className="text-[11.5px] font-normal text-[var(--sx-text-muted)]">
                        {configured ? 'Key stored in vault' : 'Not configured'}
                      </span>
                    </div>
                    <div className="mt-0.5 text-[11.5px] text-[var(--sx-text-muted)]">{item.tierNote}</div>
                  </div>
                  <a
                    href={item.signupUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-[11.5px] text-[var(--sx-text-secondary)] hover:text-[var(--sx-text-primary)] hover:underline"
                  >
                    <span>Provider docs</span>
                    <ExternalLink className="h-3 w-3" aria-hidden="true" />
                  </a>
                </div>

                <div className="mt-2.5 flex flex-wrap items-center gap-2">
                  <input
                    type="password"
                    value={keyDrafts[item.id] ?? ''}
                    onChange={(e) =>
                      setKeyDrafts((prev) => ({ ...prev, [item.id]: e.target.value }))
                    }
                    placeholder={configured ? 'Enter new key to replace stored key...' : `Paste ${item.label} API key...`}
                    aria-label={`${item.label} API key`}
                    className="min-w-[200px] flex-1 rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] px-2.5 py-1.5 font-mono text-[12px] text-[var(--sx-text-primary)] placeholder:text-[var(--sx-text-muted)] focus:border-[var(--sx-border-strong)] focus:outline-none"
                  />
                  <button
                    type="button"
                    disabled={saving || !(keyDrafts[item.id] ?? '').trim()}
                    onClick={() => void handleSaveKey(item.id)}
                    className="inline-flex h-8 items-center gap-1 whitespace-nowrap rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-strong)] bg-[var(--sx-raised)] px-3 text-[12px] font-medium text-[var(--sx-text-primary)] hover:bg-[var(--sx-hover)] disabled:opacity-45"
                  >
                    Save key
                  </button>
                  {configured && (
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => void handleRemoveKey(item.id)}
                      aria-label={`Remove ${item.label} API key`}
                      className="inline-flex h-8 items-center gap-1 whitespace-nowrap rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-canvas)] px-2.5 text-[11.5px] text-[var(--sx-text-muted)] hover:border-[var(--sx-border-strong)] hover:text-[var(--sx-danger)] disabled:opacity-45"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Remove</span>
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* Provider Priority & Monthly Quotas Table */}
      <section className="rounded-[var(--sx-radius-lg)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] p-4">
        <h3 className="text-[13px] font-semibold text-[var(--sx-text-primary)]">
          Research Providers & Monthly Usage
        </h3>
        <p className="mt-0.5 text-[12px] text-[var(--sx-text-muted)]">
          Routing runs in priority order across enabled, configured free providers before consulting optional keyed free tiers.
        </p>

        <div className="mt-3 overflow-x-auto rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)]">
          <table className="w-full border-collapse text-left text-[12px]">
            <thead>
              <tr className="border-b border-[var(--sx-border-subtle)] bg-[var(--sx-canvas)] text-[11px] font-medium text-[var(--sx-text-muted)]">
                <th className="px-3 py-2">Provider</th>
                <th className="px-3 py-2">Tier & Terms</th>
                <th className="px-3 py-2">Status</th>
                <th className="px-3 py-2 text-right">Monthly usage</th>
                <th className="px-3 py-2 text-right">Enabled</th>
              </tr>
            </thead>
            <tbody>
              {providers.map((p) => (
                <tr key={p.id} className="border-b border-[var(--sx-border-subtle)] last:border-b-0">
                  <td className="px-3 py-2">
                    <div className="font-medium text-[var(--sx-text-primary)]">{p.name}</div>
                    <div className="text-[11px] text-[var(--sx-text-muted)]">{p.notes}</div>
                  </td>
                  <td className="px-3 py-2 text-[11.5px] text-[var(--sx-text-secondary)]">
                    <div>
                      {p.tier === 'always_free'
                        ? 'Always free · no key'
                        : p.tier === 'self_hosted_free'
                          ? 'Self-hosted · free'
                          : p.tier === 'free_tier_api'
                            ? 'Free tier · no card'
                            : 'Free credit · card required'}
                    </div>
                    {p.requiresCreditCard && (
                      <div className="text-[11px] text-[var(--sx-warning)]">
                        Credit card required by provider
                      </div>
                    )}
                  </td>
                  <td className="px-3 py-2 text-[11.5px] text-[var(--sx-text-secondary)]">
                    {!p.configured
                      ? 'Not configured'
                      : p.exhausted
                        ? 'Monthly quota reached'
                        : p.enabled
                          ? 'Ready'
                          : 'Disabled'}
                  </td>
                  <td className="px-3 py-2 text-right font-mono text-[11.5px] text-[var(--sx-text-secondary)] tabular-nums">
                    {p.monthlyLimit !== null ? `${p.usedThisMonth} / ${p.monthlyLimit}` : `${p.usedThisMonth} / ∞`}
                  </td>
                  <td className="px-3 py-2 text-right">
                    <input
                      type="checkbox"
                      aria-label={`Enable ${p.name}`}
                      checked={p.enabled}
                      disabled={saving}
                      onChange={(e) =>
                        void updatePolicy(
                          { enabledProviders: { [p.id]: e.target.checked } },
                          `${p.name} ${e.target.checked ? 'enabled' : 'disabled'}`
                        )
                      }
                      className="h-4 w-4 accent-[var(--sx-accent)]"
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
};
