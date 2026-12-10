import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { ShreyXDatabase } from '../db';
import type { CredentialVault } from '../freeFinder/vault';
import type {
  ArtifactCitation,
  ResearchProviderId,
  ResearchProviderStatus,
  ResearchSearchResult,
  ResearchSettings,
} from '../types';
import { wrapUntrustedContent } from '../sandbox';
import {
  extractReadablePageContent,
  safePublicFetch,
  validateAndResolvePublicUrl,
  type SafeFetchOptions,
} from './urlSecurity';

const execFileAsync = promisify(execFile);

export interface SearchProviderAdapter {
  id: ResearchProviderId;
  name: string;
  tier: ResearchProviderStatus['tier'];
  requiresApiKey: boolean;
  requiresCreditCard: boolean;
  monthlyLimit: number | null;
  notes: string;
  isConfigured: () => boolean;
  search: (query: string, maxResults: number, sessionKey: string) => Promise<ResearchSearchResult[]>;
}

const SETTING_FREE_ONLY = 'research.free_only_mode';
const SETTING_ALLOW_PAID = 'research.allow_paid_fallback';
const SETTING_SEARXNG_URL = 'research.searxng_base_url';
const SETTING_ENABLED_PROVIDERS = 'research.enabled_providers';

const VAULT_KEYS: Partial<Record<ResearchProviderId, { vaultId: string; envVar: string }>> = {
  tavily: { vaultId: 'research_tavily', envVar: 'TAVILY_API_KEY' },
  serpapi: { vaultId: 'research_serpapi', envVar: 'SERPAPI_API_KEY' },
  brave: { vaultId: 'research_brave', envVar: 'BRAVE_SEARCH_API_KEY' },
};

function makeCitation(input: {
  title: string;
  url: string;
  publisher?: string;
  publishedAt?: string;
  excerpt?: string;
  retrievedAt?: string;
}): ArtifactCitation {
  let publisher = input.publisher;
  if (!publisher) {
    try {
      publisher = new URL(input.url).hostname.replace(/^www\./i, '');
    } catch {
      publisher = 'web';
    }
  }
  return {
    id: `cit_${crypto.randomBytes(4).toString('hex')}`,
    title: input.title.trim() || publisher,
    url: input.url,
    publisher,
    publishedAt: input.publishedAt,
    retrievedAt: input.retrievedAt ?? new Date().toISOString(),
    excerpt: input.excerpt?.slice(0, 300),
  };
}

function parseDuckDuckGoLiteHtml(html: string, maxResults: number): ResearchSearchResult[] {
  const results: ResearchSearchResult[] = [];
  const seen = new Set<string>();

  // Match result links from DuckDuckGo Lite/HTML
  const linkRx =
    /<a\b[^>]*class=["'][^"']*(?:result-link|result__a)[^"']*["'][^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  const snippetRx =
    /<(?:td|a|div)\b[^>]*class=["'][^"']*(?:result-snippet|result__snippet)[^"']*["'][^>]*>([\s\S]*?)<\/(?:td|a|div)>/gi;

  const snippets: string[] = [];
  let sm: RegExpExecArray | null;
  while ((sm = snippetRx.exec(html)) !== null) {
    snippets.push(sm[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
  }

  let lm: RegExpExecArray | null;
  let idx = 0;
  while ((lm = linkRx.exec(html)) !== null && results.length < maxResults) {
    let href = lm[1].trim();
    // Unwrap DuckDuckGo uddg redirect links when present
    if (href.includes('uddg=')) {
      try {
        const parsed = new URL(href.startsWith('//') ? `https:${href}` : href, 'https://duckduckgo.com');
        const uddg = parsed.searchParams.get('uddg');
        if (uddg) href = uddg;
      } catch {
        // Keep href
      }
    }
    if (!/^https?:\/\//i.test(href) || seen.has(href)) {
      idx += 1;
      continue;
    }
    seen.add(href);
    const title = lm[2].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    let publisher = '';
    try {
      publisher = new URL(href).hostname.replace(/^www\./i, '');
    } catch {
      publisher = 'web';
    }
    results.push({
      title: title || publisher,
      url: href,
      snippet: snippets[idx] ?? '',
      publisher,
      providerId: 'duckduckgo_lite',
    });
    idx += 1;
  }

  return results;
}

/**
 * Independent, free-first, SSRF-hardened Web Research module for ShreyX Code.
 * Enforces free-first routing, quota accounting, honest exhaustion disclosure,
 * and strict untrusted-content fencing against prompt injection.
 */
export class WebResearchService {
  private readonly db: ShreyXDatabase;
  private readonly vault: CredentialVault | null;
  private readonly fetchOptionsOverride?: Partial<SafeFetchOptions>;

  constructor(
    db: ShreyXDatabase,
    vault: CredentialVault | null = null,
    fetchOptionsOverride?: Partial<SafeFetchOptions>
  ) {
    this.db = db;
    this.vault = vault;
    this.fetchOptionsOverride = fetchOptionsOverride;
  }

  getSettings(): ResearchSettings {
    const freeOnlyRaw = this.db.getAppSetting(SETTING_FREE_ONLY);
    const allowPaidRaw = this.db.getAppSetting(SETTING_ALLOW_PAID);
    const searxngRaw = this.db.getAppSetting(SETTING_SEARXNG_URL) ?? process.env.SEARXNG_BASE_URL ?? '';
    let enabledProviders: Partial<Record<ResearchProviderId, boolean>> = {};
    try {
      const rawMap = this.db.getAppSetting(SETTING_ENABLED_PROVIDERS);
      if (rawMap) enabledProviders = JSON.parse(rawMap) as Partial<Record<ResearchProviderId, boolean>>;
    } catch {
      enabledProviders = {};
    }
    return {
      freeOnlyMode: freeOnlyRaw === null ? true : freeOnlyRaw !== 'false',
      allowPaidFallback: allowPaidRaw === 'true',
      searxngBaseUrl: searxngRaw.trim(),
      enabledProviders,
    };
  }

  updateSettings(patch: {
    freeOnlyMode?: boolean;
    allowPaidFallback?: boolean;
    searxngBaseUrl?: string;
    enabledProviders?: Partial<Record<ResearchProviderId, boolean>>;
    apiKeys?: Partial<Record<'tavily' | 'serpapi' | 'brave', string>>;
  }): ResearchSettings {
    if (patch.freeOnlyMode !== undefined) {
      this.db.setAppSetting(SETTING_FREE_ONLY, patch.freeOnlyMode ? 'true' : 'false');
    }
    if (patch.allowPaidFallback !== undefined) {
      this.db.setAppSetting(SETTING_ALLOW_PAID, patch.allowPaidFallback ? 'true' : 'false');
    }
    if (patch.searxngBaseUrl !== undefined) {
      this.db.setAppSetting(SETTING_SEARXNG_URL, patch.searxngBaseUrl.trim());
    }
    if (patch.enabledProviders !== undefined) {
      const current = this.getSettings().enabledProviders;
      this.db.setAppSetting(
        SETTING_ENABLED_PROVIDERS,
        JSON.stringify({ ...current, ...patch.enabledProviders })
      );
    }
    if (patch.apiKeys && this.vault) {
      for (const [providerId, rawKey] of Object.entries(patch.apiKeys)) {
        const meta = VAULT_KEYS[providerId as ResearchProviderId];
        if (!meta) continue;
        const trimmed = (rawKey ?? '').trim();
        if (trimmed) {
          this.vault.setSecret({
            providerId: meta.vaultId,
            secret: trimmed,
            authMethod: 'manual_api_key',
          });
        } else {
          this.vault.deleteSecret(meta.vaultId);
        }
      }
    }
    return this.getSettings();
  }

  private getProviderApiKey(providerId: ResearchProviderId): string | null {
    const meta = VAULT_KEYS[providerId];
    if (!meta) return null;
    const fromVault = this.vault?.getSecret(meta.vaultId)?.secret;
    if (fromVault && fromVault.trim()) return fromVault.trim();
    const fromEnv = process.env[meta.envVar];
    return fromEnv && fromEnv.trim() ? fromEnv.trim() : null;
  }

  private buildAdapters(): SearchProviderAdapter[] {
    const settings = this.getSettings();

    const searxngAdapter: SearchProviderAdapter = {
      id: 'searxng',
      name: 'SearXNG (Self-Hosted)',
      tier: 'self_hosted_free',
      requiresApiKey: false,
      requiresCreditCard: false,
      monthlyLimit: null,
      notes: '100% open-source, self-hosted metasearch engine with no API fees or card required.',
      isConfigured: () => Boolean(settings.searxngBaseUrl),
      search: async (query, maxResults, sessionKey) => {
        const base = settings.searxngBaseUrl.replace(/\/+$/, '');
        const url = `${base}/search?q=${encodeURIComponent(query)}&format=json`;
        const res = await safePublicFetch(url, { sessionKey, ...this.fetchOptionsOverride });
        const parsed = JSON.parse(res.body) as { results?: Array<Record<string, unknown>> };
        return (parsed.results ?? []).slice(0, maxResults).map((item) => ({
          title: String(item.title ?? item.url ?? ''),
          url: String(item.url ?? ''),
          snippet: String(item.content ?? ''),
          publisher: item.engine ? String(item.engine) : undefined,
          publishedAt: item.publishedDate ? String(item.publishedDate) : undefined,
          providerId: 'searxng',
        }));
      },
    };

    const ddgAdapter: SearchProviderAdapter = {
      id: 'duckduckgo_lite',
      name: 'DuckDuckGo Public Search',
      tier: 'always_free',
      requiresApiKey: false,
      requiresCreditCard: false,
      monthlyLimit: null,
      notes: 'Zero-key public web search via DuckDuckGo Lite/HTML. Always free.',
      isConfigured: () => true,
      search: async (query, maxResults, sessionKey) => {
        const url = `https://lite.duckduckgo.com/lite/?q=${encodeURIComponent(query)}`;
        const res = await safePublicFetch(url, { sessionKey, ...this.fetchOptionsOverride });
        return parseDuckDuckGoLiteHtml(res.body, maxResults);
      },
    };

    const wikiAdapter: SearchProviderAdapter = {
      id: 'wikipedia',
      name: 'Wikipedia Public API',
      tier: 'always_free',
      requiresApiKey: false,
      requiresCreditCard: false,
      monthlyLimit: null,
      notes: 'Free public MediaWiki search API for factual background and technical concepts.',
      isConfigured: () => true,
      search: async (query, maxResults, sessionKey) => {
        const url = `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(query)}&srlimit=${maxResults}&format=json`;
        const res = await safePublicFetch(url, { sessionKey, ...this.fetchOptionsOverride });
        const parsed = JSON.parse(res.body) as {
          query?: { search?: Array<{ title: string; snippet?: string; timestamp?: string }> };
        };
        return (parsed.query?.search ?? []).slice(0, maxResults).map((item) => ({
          title: item.title,
          url: `https://en.wikipedia.org/wiki/${encodeURIComponent(item.title.replace(/\s+/g, '_'))}`,
          snippet: (item.snippet ?? '').replace(/<[^>]+>/g, ''),
          publisher: 'wikipedia.org',
          publishedAt: item.timestamp,
          providerId: 'wikipedia',
        }));
      },
    };

    const tavilyAdapter: SearchProviderAdapter = {
      id: 'tavily',
      name: 'Tavily Search API',
      tier: 'free_tier_api',
      requiresApiKey: true,
      requiresCreditCard: false,
      monthlyLimit: 1000,
      notes: 'Optional free tier: 1,000 API credits/month, no credit card required.',
      isConfigured: () => Boolean(this.getProviderApiKey('tavily')),
      search: async (query, maxResults) => {
        const apiKey = this.getProviderApiKey('tavily');
        if (!apiKey) throw new Error('Tavily API key not configured.');
        await validateAndResolvePublicUrl('https://api.tavily.com/search', this.fetchOptionsOverride?.lookupFn);
        const fetchImpl = this.fetchOptionsOverride?.fetchFn ?? fetch;
        const res = await fetchImpl('https://api.tavily.com/search', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            api_key: apiKey,
            query,
            max_results: maxResults,
            search_depth: 'basic',
          }),
        });
        if (!res.ok) throw new Error(`Tavily returned HTTP ${res.status}`);
        const data = (await res.json()) as {
          results?: Array<{ title: string; url: string; content?: string; published_date?: string }>;
        };
        return (data.results ?? []).slice(0, maxResults).map((r) => ({
          title: r.title,
          url: r.url,
          snippet: r.content ?? '',
          publishedAt: r.published_date,
          providerId: 'tavily',
        }));
      },
    };

    const serpApiAdapter: SearchProviderAdapter = {
      id: 'serpapi',
      name: 'SerpAPI',
      tier: 'free_tier_api',
      requiresApiKey: true,
      requiresCreditCard: false,
      monthlyLimit: 250,
      notes: 'Optional free tier: 250 searches/month, no credit card required.',
      isConfigured: () => Boolean(this.getProviderApiKey('serpapi')),
      search: async (query, maxResults, sessionKey) => {
        const apiKey = this.getProviderApiKey('serpapi');
        if (!apiKey) throw new Error('SerpAPI key not configured.');
        const url = `https://serpapi.com/search.json?q=${encodeURIComponent(query)}&num=${maxResults}&api_key=${encodeURIComponent(apiKey)}`;
        const res = await safePublicFetch(url, { sessionKey, ...this.fetchOptionsOverride });
        const data = JSON.parse(res.body) as {
          organic_results?: Array<{ title: string; link: string; snippet?: string; date?: string }>;
        };
        return (data.organic_results ?? []).slice(0, maxResults).map((r) => ({
          title: r.title,
          url: r.link,
          snippet: r.snippet ?? '',
          publishedAt: r.date,
          providerId: 'serpapi',
        }));
      },
    };

    const braveAdapter: SearchProviderAdapter = {
      id: 'brave',
      name: 'Brave Search API',
      tier: 'free_credit_card_required',
      requiresApiKey: true,
      requiresCreditCard: true,
      monthlyLimit: 1000,
      notes: 'Optional $5/month free credit (~1,000 requests), but Brave requires a credit card on file for verification.',
      isConfigured: () => Boolean(this.getProviderApiKey('brave')),
      search: async (query, maxResults, sessionKey) => {
        const apiKey = this.getProviderApiKey('brave');
        if (!apiKey) throw new Error('Brave Search API key not configured.');
        const url = `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=${maxResults}`;
        const res = await safePublicFetch(url, {
          sessionKey,
          headers: { 'X-Subscription-Token': apiKey },
          ...this.fetchOptionsOverride,
        });
        const data = JSON.parse(res.body) as {
          web?: { results?: Array<{ title: string; url: string; description?: string; age?: string }> };
        };
        return (data.web?.results ?? []).slice(0, maxResults).map((r) => ({
          title: r.title,
          url: r.url,
          snippet: r.description ?? '',
          publishedAt: r.age,
          providerId: 'brave',
        }));
      },
    };

    // Strict free-first ordering: self-hosted SearXNG -> zero-key public search -> optional free-tier APIs
    return [searxngAdapter, ddgAdapter, wikiAdapter, tavilyAdapter, serpApiAdapter, braveAdapter];
  }

  getProviderStatuses(): ResearchProviderStatus[] {
    const settings = this.getSettings();
    const usage = this.db.getAllResearchUsageThisMonth();
    const alwaysFreeMeta: ResearchProviderStatus[] = [
      {
        id: 'direct_fetch',
        name: 'Direct HTTP/HTTPS Fetch',
        tier: 'always_free',
        configured: true,
        enabled: settings.enabledProviders.direct_fetch !== false,
        requiresApiKey: false,
        requiresCreditCard: false,
        monthlyLimit: null,
        usedThisMonth: usage.direct_fetch ?? 0,
        exhausted: false,
        notes: 'Direct SSRF-protected fetch of official docs, blogs, changelogs, and public web pages.',
      },
      {
        id: 'github_public',
        name: 'GitHub Public API',
        tier: 'always_free',
        configured: true,
        enabled: settings.enabledProviders.github_public !== false,
        requiresApiKey: false,
        requiresCreditCard: false,
        monthlyLimit: null,
        usedThisMonth: usage.github_public ?? 0,
        exhausted: false,
        notes: 'Free public search across repositories, issues, and releases (60 req/hr unauthenticated).',
      },
      {
        id: 'package_registry',
        name: 'Package Registries (npm / PyPI / crates.io)',
        tier: 'always_free',
        configured: true,
        enabled: settings.enabledProviders.package_registry !== false,
        requiresApiKey: false,
        requiresCreditCard: false,
        monthlyLimit: null,
        usedThisMonth: usage.package_registry ?? 0,
        exhausted: false,
        notes: 'Free official registry APIs for checking latest versions, licenses, and metadata.',
      },
    ];

    const adapterStatuses = this.buildAdapters().map((adapter): ResearchProviderStatus => {
      const used = usage[adapter.id] ?? 0;
      const configured = adapter.isConfigured();
      const enabled = settings.enabledProviders[adapter.id] !== false;
      const exhausted = adapter.monthlyLimit !== null && used >= adapter.monthlyLimit;
      return {
        id: adapter.id,
        name: adapter.name,
        tier: adapter.tier,
        configured,
        enabled,
        requiresApiKey: adapter.requiresApiKey,
        requiresCreditCard: adapter.requiresCreditCard,
        monthlyLimit: adapter.monthlyLimit,
        usedThisMonth: used,
        exhausted,
        notes: adapter.notes,
      };
    });

    return [...alwaysFreeMeta, ...adapterStatuses];
  }

  /**
   * 1. search_web — Free-first web search across configured providers with quota tracking
   *    and honest exhaustion disclosure (never switches to paid billing automatically).
   */
  async searchWeb(params: {
    query: string;
    maxResults?: number;
    preferredProvider?: ResearchProviderId;
    sessionKey?: string;
  }): Promise<{
    results: ResearchSearchResult[];
    citations: ArtifactCitation[];
    providerUsed: ResearchProviderId | null;
    exhaustedProviders: string[];
    notice?: string;
    fencedOutput: string;
  }> {
    const query = params.query.trim();
    const maxResults = Math.min(10, Math.max(1, params.maxResults ?? 6));
    const sessionKey = params.sessionKey ?? 'global';
    const settings = this.getSettings();
    const usage = this.db.getAllResearchUsageThisMonth();

    let adapters = this.buildAdapters();
    if (params.preferredProvider) {
      adapters = [
        ...adapters.filter((a) => a.id === params.preferredProvider),
        ...adapters.filter((a) => a.id !== params.preferredProvider),
      ];
    }

    const exhaustedProviders: string[] = [];
    const errors: string[] = [];
    let attemptedCount = 0;

    for (const adapter of adapters) {
      if (settings.enabledProviders[adapter.id] === false) continue;
      if (!adapter.isConfigured()) continue;

      // Enforce free-only quota boundaries strictly (never auto-incur paid overages)
      const used = usage[adapter.id] ?? 0;
      if (adapter.monthlyLimit !== null && used >= adapter.monthlyLimit) {
        if (settings.freeOnlyMode || !settings.allowPaidFallback) {
          exhaustedProviders.push(
            `${adapter.name} (${used}/${adapter.monthlyLimit} monthly free quota reached)`
          );
          continue;
        }
      }

      attemptedCount += 1;
      try {
        const results = await adapter.search(query, maxResults, sessionKey);
        this.db.incrementResearchUsage(adapter.id, 1);
        if (results.length > 0) {
          const citations = results.map((r) =>
            makeCitation({
              title: r.title,
              url: r.url,
              publisher: r.publisher,
              publishedAt: r.publishedAt,
              excerpt: r.snippet,
            })
          );
          const rawText = results
            .map(
              (r, i) =>
                `${i + 1}. ${r.title}\n   URL: ${r.url}\n   Snippet: ${r.snippet || '(no snippet)'}`
            )
            .join('\n\n');

          return {
            results,
            citations,
            providerUsed: adapter.id,
            exhaustedProviders,
            notice:
              exhaustedProviders.length > 0
                ? `Skipped exhausted free-tier provider(s): ${exhaustedProviders.join('; ')}.`
                : undefined,
            fencedOutput: wrapUntrustedContent(`web-search:${adapter.id}`, rawText),
          };
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        errors.push(`${adapter.name}: ${msg}`);
      }
    }

    const notice =
      exhaustedProviders.length > 0
        ? `Free search quota exhausted for ${exhaustedProviders.join(', ')}. ShreyX will not enable paid billing automatically — configure a self-hosted SearXNG instance or direct documentation URLs in Settings > Web Research.`
        : attemptedCount === 0
          ? 'No enabled free search providers are currently available. Enable a free search provider (such as DuckDuckGo Public Search or self-hosted SearXNG) in Settings > Web Research.'
          : errors.length > 0
            ? `Search providers unavailable (${errors.join('; ')}). You can still fetch official documentation URLs directly via fetch_url.`
            : 'No search results found for that query.';

    return {
      results: [],
      citations: [],
      providerUsed: null,
      exhaustedProviders,
      notice,
      fencedOutput: wrapUntrustedContent('web-search:none', notice),
    };
  }

  /**
   * 2. fetch_url — Directly fetches a public URL with SSRF/redirect/size/content-type protections.
   */
  async fetchUrl(params: { url: string; sessionKey?: string }): Promise<{
    url: string;
    finalUrl: string;
    status: number;
    title: string;
    citation: ArtifactCitation;
    extractedText: string;
    fencedOutput: string;
  }> {
    const res = await safePublicFetch(params.url, {
      sessionKey: params.sessionKey ?? 'global',
      ...this.fetchOptionsOverride,
    });
    this.db.incrementResearchUsage('direct_fetch', 1);
    const extracted = extractReadablePageContent(res.body, res.finalUrl);
    const citation = makeCitation({
      title: extracted.title,
      url: res.finalUrl,
      publisher: extracted.publisher,
      publishedAt: extracted.publishedAt,
      excerpt: extracted.excerpt,
      retrievedAt: res.retrievedAt,
    });
    const payload = [
      `Title: ${extracted.title}`,
      `URL: ${res.finalUrl}`,
      `HTTP Status: ${res.status}`,
      extracted.publishedAt ? `Published: ${extracted.publishedAt}` : null,
      extracted.headings.length > 0 ? `Headings: ${extracted.headings.slice(0, 12).join(' | ')}` : null,
      '',
      extracted.text,
    ]
      .filter(Boolean)
      .join('\n');

    return {
      url: params.url,
      finalUrl: res.finalUrl,
      status: res.status,
      title: extracted.title,
      citation,
      extractedText: extracted.text,
      fencedOutput: wrapUntrustedContent(`web-page:${res.finalUrl}`, payload),
    };
  }

  /**
   * 3. extract_page_content — Fetches and returns structured headings, links, and readable text.
   */
  async extractPageContent(params: { url: string; sessionKey?: string }) {
    const res = await safePublicFetch(params.url, {
      sessionKey: params.sessionKey ?? 'global',
      ...this.fetchOptionsOverride,
    });
    this.db.incrementResearchUsage('direct_fetch', 1);
    const extracted = extractReadablePageContent(res.body, res.finalUrl);
    const citation = makeCitation({
      title: extracted.title,
      url: res.finalUrl,
      publisher: extracted.publisher,
      publishedAt: extracted.publishedAt,
      excerpt: extracted.excerpt,
      retrievedAt: res.retrievedAt,
    });
    const summaryPayload = JSON.stringify(
      {
        title: extracted.title,
        url: res.finalUrl,
        description: extracted.description,
        publishedAt: extracted.publishedAt,
        headings: extracted.headings.slice(0, 20),
        links: extracted.links.slice(0, 20),
        text: extracted.text.slice(0, 16_000),
      },
      null,
      2
    );
    return {
      extracted,
      citation,
      fencedOutput: wrapUntrustedContent(`page-extract:${res.finalUrl}`, summaryPayload),
    };
  }

  /**
   * 4. browse_website — Opens a dynamic JS page in an isolated headless Playwright session
   *    (no user cookies/credentials, strict SSRF URL validation first, always closed in finally).
   */
  async browseWebsite(params: { url: string; sessionKey?: string }): Promise<{
    url: string;
    title: string;
    citation: ArtifactCitation;
    fencedOutput: string;
  }> {
    const validated = await validateAndResolvePublicUrl(params.url, this.fetchOptionsOverride?.lookupFn);
    const isolatedSession = `shreyx-res-${crypto.randomBytes(4).toString('hex')}`;
    const targetUrl = validated.url.toString();

    try {
      await execFileAsync('playwright-cli', [`-s=${isolatedSession}`, 'open', targetUrl], {
        timeout: 20_000,
        maxBuffer: 2 * 1024 * 1024,
      });

      const { stdout } = await execFileAsync(
        'playwright-cli',
        [
          `-s=${isolatedSession}`,
          'eval',
          '() => ({ title: document.title, url: location.href, text: (document.body?.innerText || "").slice(0, 18000) })',
        ],
        { timeout: 15_000, maxBuffer: 2 * 1024 * 1024 }
      );

      this.db.incrementResearchUsage('direct_fetch', 1);
      const cleaned = stdout.trim();
      const citation = makeCitation({
        title: validated.url.hostname,
        url: targetUrl,
        excerpt: cleaned.slice(0, 260),
      });
      return {
        url: targetUrl,
        title: citation.title,
        citation,
        fencedOutput: wrapUntrustedContent(`browser:${targetUrl}`, cleaned),
      };
    } catch {
      // Fallback cleanly to SSRF-safe direct HTTP fetch if headless browser isn't available
      const fetched = await this.fetchUrl({ url: targetUrl, sessionKey: params.sessionKey });
      return {
        url: fetched.finalUrl,
        title: fetched.title,
        citation: fetched.citation,
        fencedOutput: fetched.fencedOutput,
      };
    } finally {
      try {
        await execFileAsync('playwright-cli', [`-s=${isolatedSession}`, 'close'], { timeout: 5000 });
      } catch {
        // Ignore cleanup errors
      }
    }
  }

  /**
   * 5. search_documentation — Biases free search toward official documentation domains.
   */
  async searchDocumentation(params: {
    topic: string;
    technology?: string;
    officialDomain?: string;
    sessionKey?: string;
  }) {
    const parts = [params.technology?.trim(), params.topic.trim(), 'official documentation'];
    if (params.officialDomain?.trim()) {
      parts.push(`site:${params.officialDomain.trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '')}`);
    }
    const query = parts.filter(Boolean).join(' ');
    return this.searchWeb({ query, maxResults: 6, sessionKey: params.sessionKey });
  }

  /**
   * 6. search_github — Uses GitHub's free public search API (repositories or issues).
   */
  async searchGitHub(params: {
    query: string;
    kind?: 'repositories' | 'issues';
    maxResults?: number;
    sessionKey?: string;
  }): Promise<{
    items: Array<Record<string, unknown>>;
    citations: ArtifactCitation[];
    fencedOutput: string;
  }> {
    const kind = params.kind === 'issues' ? 'issues' : 'repositories';
    const perPage = Math.min(10, Math.max(1, params.maxResults ?? 5));
    const url = `https://api.github.com/search/${kind}?q=${encodeURIComponent(params.query.trim())}&per_page=${perPage}`;
    const res = await safePublicFetch(url, {
      sessionKey: params.sessionKey ?? 'global',
      headers: { Accept: 'application/vnd.github+json' },
      ...this.fetchOptionsOverride,
    });
    this.db.incrementResearchUsage('github_public', 1);

    const parsed = JSON.parse(res.body) as { items?: Array<Record<string, unknown>> };
    const items = (parsed.items ?? []).slice(0, perPage);
    const citations = items.map((item) =>
      makeCitation({
        title: String(item.full_name ?? item.title ?? 'GitHub item'),
        url: String(item.html_url ?? 'https://github.com'),
        publisher: 'github.com',
        publishedAt: item.updated_at ? String(item.updated_at) : undefined,
        excerpt: item.description ? String(item.description) : undefined,
      })
    );

    const summary = items
      .map((item, i) => {
        if (kind === 'issues') {
          return `${i + 1}. [${item.state}] ${item.title}\n   URL: ${item.html_url}\n   Updated: ${item.updated_at}`;
        }
        return `${i + 1}. ${item.full_name} (★ ${item.stargazers_count ?? 0})\n   URL: ${item.html_url}\n   Description: ${item.description ?? '(none)'}\n   Updated: ${item.updated_at}`;
      })
      .join('\n\n');

    return {
      items,
      citations,
      fencedOutput: wrapUntrustedContent(`github-search:${kind}`, summary || 'No GitHub results found.'),
    };
  }

  /**
   * 7. inspect_package_registry — Free official API inspection for npm, PyPI, or crates.io.
   */
  async inspectPackageRegistry(params: {
    registry: 'npm' | 'pypi' | 'crates';
    packageName: string;
    sessionKey?: string;
  }): Promise<{
    registry: 'npm' | 'pypi' | 'crates';
    packageName: string;
    metadata: Record<string, unknown>;
    citation: ArtifactCitation;
    fencedOutput: string;
  }> {
    const pkg = params.packageName.trim();
    if (!/^[a-zA-Z0-9@._/-]{1,120}$/.test(pkg)) {
      throw new Error(`Invalid package name "${pkg}".`);
    }

    let apiUrl = '';
    let pageUrl = '';
    if (params.registry === 'npm') {
      apiUrl = `https://registry.npmjs.org/${encodeURIComponent(pkg)}`;
      pageUrl = `https://www.npmjs.com/package/${pkg}`;
    } else if (params.registry === 'pypi') {
      apiUrl = `https://pypi.org/pypi/${encodeURIComponent(pkg)}/json`;
      pageUrl = `https://pypi.org/project/${pkg}/`;
    } else {
      apiUrl = `https://crates.io/api/v1/crates/${encodeURIComponent(pkg)}`;
      pageUrl = `https://crates.io/crates/${pkg}`;
    }

    const res = await safePublicFetch(apiUrl, {
      sessionKey: params.sessionKey ?? 'global',
      ...this.fetchOptionsOverride,
    });
    this.db.incrementResearchUsage('package_registry', 1);

    const raw = JSON.parse(res.body) as Record<string, unknown>;
    let metadata: Record<string, unknown>;

    if (params.registry === 'npm') {
      const distTags = (raw['dist-tags'] ?? {}) as Record<string, string>;
      const latest = distTags.latest ?? '';
      const versions = (raw.versions ?? {}) as Record<string, Record<string, unknown>>;
      const latestInfo = versions[latest] ?? {};
      metadata = {
        name: raw.name ?? pkg,
        latestVersion: latest,
        description: raw.description ?? latestInfo.description ?? '',
        license: raw.license ?? latestInfo.license ?? '',
        homepage: raw.homepage ?? latestInfo.homepage ?? '',
        modified: (raw.time as Record<string, string> | undefined)?.modified,
      };
    } else if (params.registry === 'pypi') {
      const info = (raw.info ?? {}) as Record<string, unknown>;
      metadata = {
        name: info.name ?? pkg,
        latestVersion: info.version ?? '',
        description: info.summary ?? '',
        license: info.license ?? '',
        requiresPython: info.requires_python ?? '',
        homepage: info.home_page ?? info.project_url ?? '',
      };
    } else {
      const crate = (raw.crate ?? {}) as Record<string, unknown>;
      metadata = {
        name: crate.name ?? pkg,
        latestVersion: crate.max_stable_version ?? crate.newest_version ?? '',
        description: crate.description ?? '',
        downloads: crate.downloads ?? 0,
        updatedAt: crate.updated_at ?? '',
        homepage: crate.homepage ?? crate.documentation ?? '',
      };
    }

    const citation = makeCitation({
      title: `${pkg} (${params.registry})`,
      url: pageUrl,
      publisher: params.registry,
      excerpt: String(metadata.description ?? `Latest version: ${metadata.latestVersion ?? 'unknown'}`),
    });

    return {
      registry: params.registry,
      packageName: pkg,
      metadata,
      citation,
      fencedOutput: wrapUntrustedContent(
        `package-registry:${params.registry}:${pkg}`,
        JSON.stringify(metadata, null, 2)
      ),
    };
  }

  /**
   * 8. compare_sources — Fetches up to 4 public URLs and returns a structured comparison table + citations.
   */
  async compareSources(params: { urls: string[]; focus?: string; sessionKey?: string }): Promise<{
    sources: Array<{
      url: string;
      title: string;
      publishedAt?: string;
      headings: string[];
      excerpt: string;
      error?: string;
    }>;
    citations: ArtifactCitation[];
    fencedOutput: string;
  }> {
    const urls = params.urls.slice(0, 4);
    const sources: Array<{
      url: string;
      title: string;
      publishedAt?: string;
      headings: string[];
      excerpt: string;
      error?: string;
    }> = [];
    const citations: ArtifactCitation[] = [];

    for (const url of urls) {
      try {
        const res = await this.extractPageContent({ url, sessionKey: params.sessionKey });
        sources.push({
          url: res.citation.url,
          title: res.extracted.title,
          publishedAt: res.extracted.publishedAt,
          headings: res.extracted.headings.slice(0, 8),
          excerpt: res.extracted.text.slice(0, 1400),
        });
        citations.push(res.citation);
      } catch (err) {
        sources.push({
          url,
          title: url,
          headings: [],
          excerpt: '',
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    const payload = JSON.stringify({ focus: params.focus ?? '', sources }, null, 2);
    return {
      sources,
      citations,
      fencedOutput: wrapUntrustedContent('compare-sources', payload),
    };
  }
}
