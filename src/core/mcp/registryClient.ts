import {
  MCP_MARKETPLACE_CATEGORIES,
  type McpAuthType,
  type McpPricingClassification,
  type McpRegistryServerItem,
  type McpTransportType,
} from './types';

const OFFICIAL_REGISTRY_BASE = 'https://registry.modelcontextprotocol.io/v0.1';

interface RawRegistryEntry {
  server?: {
    name?: string;
    title?: string;
    description?: string;
    version?: string;
    websiteUrl?: string;
    repository?: { url?: string };
    remotes?: Array<{
      type?: string;
      url?: string;
      headers?: Array<{ name?: string; isSecret?: boolean; isRequired?: boolean }>;
    }>;
    packages?: Array<{
      registryType?: string;
      identifier?: string;
      runtimeHint?: string;
      transport?: { type?: string };
      environmentVariables?: Array<{ name?: string; isSecret?: boolean; isRequired?: boolean }>;
    }>;
  };
  _meta?: {
    'io.modelcontextprotocol.registry/official'?: {
      status?: string;
      isLatest?: boolean;
      updatedAt?: string;
    };
  };
}

/**
 * Curated verified MCP servers spanning all 12 marketplace categories,
 * merged with live discovery from the Official MCP Registry (`registry.modelcontextprotocol.io`).
 */
export const CURATED_MCP_SERVERS: McpRegistryServerItem[] = [
  // 1. GitHub and Git
  {
    id: 'curated_github_mcp',
    registryName: 'com.github/github-mcp-server',
    title: 'GitHub Official MCP',
    description: 'Official GitHub MCP server for repositories, code search, issues, pull requests, Actions, and security alerts.',
    version: 'latest',
    category: 'GitHub and Git',
    publisher: 'GitHub',
    verifiedOfficial: true,
    source: 'curated_directory',
    websiteUrl: 'https://github.com/github/github-mcp-server',
    repositoryUrl: 'https://github.com/github/github-mcp-server',
    transport: 'streamable-http',
    remoteUrl: 'https://api.githubcopilot.com/mcp/',
    authType: 'oauth',
    authPromptHint: 'Connects automatically using your device-level GitHub OAuth connection.',
    pricingClass: 'USER_SUBSCRIPTION',
    pricingNote: 'Uses your GitHub account; Copilot-specific remote toolsets require an eligible GitHub plan.',
  },
  {
    id: 'curated_git',
    registryName: 'io.modelcontextprotocol/server-git',
    title: 'Git Repository Tools',
    description: 'Inspect local Git repositories, diffs, branches, commit logs, and working tree status.',
    version: 'latest',
    category: 'GitHub and Git',
    publisher: 'Model Context Protocol',
    verifiedOfficial: true,
    source: 'curated_directory',
    websiteUrl: 'https://modelcontextprotocol.io',
    repositoryUrl: 'https://github.com/modelcontextprotocol/servers',
    transport: 'stdio',
    command: 'uvx',
    args: ['mcp-server-git'],
    envKeys: [],
    authType: 'none',
    pricingClass: 'FREE_OPEN_SOURCE',
    pricingNote: '100% free open-source local stdio server.',
  },

  // 2. Development
  {
    id: 'curated_context7',
    registryName: 'com.upstash/context7',
    title: 'Context7 Documentation',
    description: 'Fetch up-to-date, version-specific documentation and code examples for libraries and frameworks.',
    version: 'latest',
    category: 'Development',
    publisher: 'Upstash',
    verifiedOfficial: true,
    source: 'curated_directory',
    websiteUrl: 'https://context7.com',
    repositoryUrl: 'https://github.com/upstash/context7',
    transport: 'streamable-http',
    remoteUrl: 'https://mcp.context7.com/mcp',
    authType: 'none',
    pricingClass: 'FREE_HOSTED',
    pricingNote: 'Free hosted documentation MCP endpoint (no API key required).',
  },
  {
    id: 'curated_sequential_thinking',
    registryName: 'io.modelcontextprotocol/server-sequential-thinking',
    title: 'Sequential Thinking',
    description: 'Structured step-by-step problem decomposition, hypothesis verification, and revision tool.',
    version: 'latest',
    category: 'Development',
    publisher: 'Model Context Protocol',
    verifiedOfficial: true,
    source: 'curated_directory',
    websiteUrl: 'https://modelcontextprotocol.io',
    repositoryUrl: 'https://github.com/modelcontextprotocol/servers',
    transport: 'stdio',
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-sequential-thinking'],
    envKeys: [],
    authType: 'none',
    pricingClass: 'FREE_OPEN_SOURCE',
    pricingNote: 'Free open-source local stdio server.',
  },

  // 3. Databases
  {
    id: 'curated_postgres',
    registryName: 'io.modelcontextprotocol/server-postgres',
    title: 'PostgreSQL Inspector',
    description: 'Read-only schema inspection and parameterized SQL queries for local or remote PostgreSQL.',
    version: 'latest',
    category: 'Databases',
    publisher: 'Model Context Protocol',
    verifiedOfficial: true,
    source: 'curated_directory',
    repositoryUrl: 'https://github.com/modelcontextprotocol/servers',
    transport: 'stdio',
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-postgres'],
    envKeys: ['POSTGRES_URL'],
    authType: 'api_key',
    authPromptHint: 'Paste your PostgreSQL connection URI (stored encrypted in device vault).',
    pricingClass: 'LOCAL_SELF_HOSTED',
    pricingNote: 'Free open-source connector for your own PostgreSQL instance.',
  },
  {
    id: 'curated_supabase',
    registryName: 'com.supabase/mcp',
    title: 'Supabase',
    description: 'Inspect tables, run SQL migrations, manage edge functions, and query Supabase logs.',
    version: 'latest',
    category: 'Databases',
    publisher: 'Supabase',
    verifiedOfficial: true,
    source: 'curated_directory',
    websiteUrl: 'https://supabase.com/docs/guides/getting-started/mcp',
    transport: 'streamable-http',
    remoteUrl: 'https://mcp.supabase.com/mcp',
    authType: 'bearer',
    authPromptHint: 'Paste a Supabase Personal Access Token from supabase.com/dashboard/account/tokens.',
    pricingClass: 'RECURRING_FREE_QUOTA',
    pricingNote: 'Free Supabase developer tier available; requires Supabase access token.',
  },
  {
    id: 'curated_neon',
    registryName: 'tech.neon/mcp',
    title: 'Neon Serverless Postgres',
    description: 'Create Postgres branches, inspect schemas, and run SQL queries against Neon databases.',
    version: 'latest',
    category: 'Databases',
    publisher: 'Neon',
    verifiedOfficial: true,
    source: 'curated_directory',
    websiteUrl: 'https://neon.tech/docs/ai/neon-mcp-server',
    transport: 'streamable-http',
    remoteUrl: 'https://mcp.neon.tech/mcp',
    authType: 'bearer',
    authPromptHint: 'Paste your Neon API key from console.neon.tech.',
    pricingClass: 'RECURRING_FREE_QUOTA',
    pricingNote: 'Free Neon developer tier available; requires Neon API key.',
  },

  // 4. Browsers
  {
    id: 'curated_playwright',
    registryName: 'com.microsoft/playwright-mcp',
    title: 'Playwright Browser',
    description: 'Control headless or headed Chromium for accessibility snapshots, UI inspection, and E2E testing.',
    version: 'latest',
    category: 'Browsers',
    publisher: 'Microsoft',
    verifiedOfficial: true,
    source: 'curated_directory',
    websiteUrl: 'https://github.com/microsoft/playwright-mcp',
    repositoryUrl: 'https://github.com/microsoft/playwright-mcp',
    transport: 'stdio',
    command: 'npx',
    args: ['-y', '@playwright/mcp@latest'],
    envKeys: [],
    authType: 'none',
    pricingClass: 'FREE_OPEN_SOURCE',
    pricingNote: 'Free open-source local browser automation server.',
  },
  {
    id: 'curated_fetch',
    registryName: 'io.modelcontextprotocol/server-fetch',
    title: 'Web Fetch',
    description: 'Fetch web pages and convert HTML documentation into clean markdown for coding context.',
    version: 'latest',
    category: 'Browsers',
    publisher: 'Model Context Protocol',
    verifiedOfficial: true,
    source: 'curated_directory',
    repositoryUrl: 'https://github.com/modelcontextprotocol/servers',
    transport: 'stdio',
    command: 'uvx',
    args: ['mcp-server-fetch'],
    envKeys: [],
    authType: 'none',
    pricingClass: 'FREE_OPEN_SOURCE',
    pricingNote: 'Free open-source local web fetch server.',
  },

  // 5. Cloud and infrastructure
  {
    id: 'curated_cloudflare',
    registryName: 'com.cloudflare/mcp-docs',
    title: 'Cloudflare Docs & Workers',
    description: 'Search Cloudflare Workers, Pages, R2, D1, and Zero Trust documentation directly.',
    version: 'latest',
    category: 'Cloud and infrastructure',
    publisher: 'Cloudflare',
    verifiedOfficial: true,
    source: 'curated_directory',
    websiteUrl: 'https://developers.cloudflare.com/agents/model-context-protocol/',
    transport: 'streamable-http',
    remoteUrl: 'https://docs.mcp.cloudflare.com/mcp',
    authType: 'none',
    pricingClass: 'FREE_HOSTED',
    pricingNote: 'Free public Cloudflare documentation MCP server (no key required).',
  },
  {
    id: 'curated_stripe',
    registryName: 'com.stripe/mcp',
    title: 'Stripe API & Sandbox',
    description: 'Search Stripe API documentation and inspect authorized Stripe sandbox resources.',
    version: 'latest',
    category: 'Cloud and infrastructure',
    publisher: 'Stripe',
    verifiedOfficial: true,
    source: 'curated_directory',
    websiteUrl: 'https://docs.stripe.com/mcp',
    transport: 'streamable-http',
    remoteUrl: 'https://mcp.stripe.com',
    authType: 'bearer',
    authPromptHint: 'Paste a restricted Stripe API key (recommended: sandbox test key).',
    pricingClass: 'PAID_API',
    pricingNote: 'Sandbox testing is free; live transactions incur Stripe processing fees.',
  },

  // 6. Productivity
  {
    id: 'curated_linear',
    registryName: 'app.linear/mcp',
    title: 'Linear',
    description: 'Read, create, and update Linear issues, cycles, projects, and comments.',
    version: 'latest',
    category: 'Productivity',
    publisher: 'Linear',
    verifiedOfficial: true,
    source: 'curated_directory',
    websiteUrl: 'https://linear.app/docs/mcp',
    transport: 'streamable-http',
    remoteUrl: 'https://mcp.linear.app/mcp',
    authType: 'bearer',
    authPromptHint: 'Paste your Linear personal API key from linear.app/settings/api.',
    pricingClass: 'USER_SUBSCRIPTION',
    pricingNote: 'Requires a Linear account (Linear free plan supported).',
  },
  {
    id: 'curated_notion',
    registryName: 'com.notion/mcp',
    title: 'Notion Workspace',
    description: 'Search pages, read technical specs, and update databases inside Notion.',
    version: 'latest',
    category: 'Productivity',
    publisher: 'Notion',
    verifiedOfficial: true,
    source: 'curated_directory',
    websiteUrl: 'https://developers.notion.com/docs/mcp',
    transport: 'streamable-http',
    remoteUrl: 'https://mcp.notion.com/mcp',
    authType: 'bearer',
    authPromptHint: 'Paste a Notion internal integration token.',
    pricingClass: 'USER_SUBSCRIPTION',
    pricingNote: 'Requires a Notion account (Notion free plan supported).',
  },

  // 7. Search and research
  {
    id: 'curated_exa',
    registryName: 'ai.exa/mcp',
    title: 'Exa Web & Code Search',
    description: 'Semantic web, academic paper, and live technical documentation search.',
    version: 'latest',
    category: 'Search and research',
    publisher: 'Exa',
    verifiedOfficial: true,
    source: 'curated_directory',
    websiteUrl: 'https://docs.exa.ai',
    transport: 'streamable-http',
    remoteUrl: 'https://mcp.exa.ai/mcp',
    authType: 'none',
    pricingClass: 'RECURRING_FREE_QUOTA',
    pricingNote: 'Hosted Exa MCP endpoint with free quota; optional Exa API key for higher volume.',
  },
  {
    id: 'curated_brave_search',
    registryName: 'com.brave/brave-search-mcp',
    title: 'Brave Search',
    description: 'Privacy-first web and local search for up-to-date engineering research.',
    version: 'latest',
    category: 'Search and research',
    publisher: 'Brave',
    verifiedOfficial: true,
    source: 'curated_directory',
    websiteUrl: 'https://brave.com/search/api/',
    transport: 'stdio',
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-brave-search'],
    envKeys: ['BRAVE_API_KEY'],
    authType: 'api_key',
    authPromptHint: 'Paste your Brave Search API key (free developer quota available).',
    pricingClass: 'RECURRING_FREE_QUOTA',
    pricingNote: 'Brave Search API offers a recurring monthly free tier.',
  },

  // 8. File systems
  {
    id: 'curated_filesystem',
    registryName: 'io.modelcontextprotocol/server-filesystem',
    title: 'Local Filesystem',
    description: 'Scoped local filesystem read, search, and edit tools with explicit directory boundaries.',
    version: 'latest',
    category: 'File systems',
    publisher: 'Model Context Protocol',
    verifiedOfficial: true,
    source: 'curated_directory',
    websiteUrl: 'https://modelcontextprotocol.io',
    repositoryUrl: 'https://github.com/modelcontextprotocol/servers',
    transport: 'stdio',
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-filesystem', '.'],
    envKeys: [],
    authType: 'none',
    pricingClass: 'FREE_OPEN_SOURCE',
    pricingNote: '100% free open-source local stdio server.',
  },

  // 9. Design tools
  {
    id: 'curated_figma',
    registryName: 'com.figma/mcp',
    title: 'Figma Design Context',
    description: 'Inspect Figma frames, design tokens, variables, and component specs directly in ShreyX Code.',
    version: 'latest',
    category: 'Design tools',
    publisher: 'Figma',
    verifiedOfficial: true,
    source: 'curated_directory',
    websiteUrl: 'https://help.figma.com/hc/en-us/articles/32132100833559',
    transport: 'streamable-http',
    remoteUrl: 'https://mcp.figma.com/mcp',
    authType: 'bearer',
    authPromptHint: 'Paste a Figma personal access token with file_content:read scope.',
    pricingClass: 'USER_SUBSCRIPTION',
    pricingNote: 'Requires a Figma account with Dev Mode / API access.',
  },

  // 10. Communication
  {
    id: 'curated_slack',
    registryName: 'com.slack/mcp-server',
    title: 'Slack Workspace',
    description: 'Search channels, read engineering threads, and post authorized status updates to Slack.',
    version: 'latest',
    category: 'Communication',
    publisher: 'Slack / MCP',
    verifiedOfficial: true,
    source: 'curated_directory',
    repositoryUrl: 'https://github.com/modelcontextprotocol/servers',
    transport: 'stdio',
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-slack'],
    envKeys: ['SLACK_BOT_TOKEN'],
    authType: 'api_key',
    authPromptHint: 'Paste your Slack Bot User OAuth Token (xoxb-...).',
    pricingClass: 'USER_SUBSCRIPTION',
    pricingNote: 'Uses your existing Slack workspace plan.',
  },

  // 11. Monitoring and observability
  {
    id: 'curated_sentry',
    registryName: 'io.sentry/mcp',
    title: 'Sentry',
    description: 'Query production exceptions, stack traces, breadcrumbs, and releases from Sentry.',
    version: 'latest',
    category: 'Monitoring and observability',
    publisher: 'Sentry',
    verifiedOfficial: true,
    source: 'curated_directory',
    websiteUrl: 'https://docs.sentry.io/product/sentry-mcp/',
    transport: 'streamable-http',
    remoteUrl: 'https://mcp.sentry.dev/mcp',
    authType: 'bearer',
    authPromptHint: 'Paste a Sentry auth token from sentry.io/settings/account/api/auth-tokens/.',
    pricingClass: 'RECURRING_FREE_QUOTA',
    pricingNote: 'Free Sentry developer tier available; requires Sentry auth token.',
  },
  {
    id: 'curated_grafana',
    registryName: 'com.grafana/mcp-grafana',
    title: 'Grafana & Prometheus',
    description: 'Inspect dashboards, PromQL/LogQL queries, and active alerts in Grafana.',
    version: 'latest',
    category: 'Monitoring and observability',
    publisher: 'Grafana Labs',
    verifiedOfficial: true,
    source: 'curated_directory',
    repositoryUrl: 'https://github.com/grafana/mcp-grafana',
    transport: 'stdio',
    command: 'uvx',
    args: ['mcp-grafana'],
    envKeys: ['GRAFANA_API_KEY'],
    authType: 'api_key',
    authPromptHint: 'Paste your Grafana service account token.',
    pricingClass: 'LOCAL_SELF_HOSTED',
    pricingNote: 'Free open-source connector for self-hosted Grafana or Grafana Cloud free tier.',
  },

  // 12. AI services
  {
    id: 'curated_memory',
    registryName: 'io.modelcontextprotocol/server-memory',
    title: 'Knowledge Graph Memory',
    description: 'Persistent local entity-relation memory store for long-running engineering workflows.',
    version: 'latest',
    category: 'AI services',
    publisher: 'Model Context Protocol',
    verifiedOfficial: true,
    source: 'curated_directory',
    websiteUrl: 'https://modelcontextprotocol.io',
    repositoryUrl: 'https://github.com/modelcontextprotocol/servers',
    transport: 'stdio',
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-memory'],
    envKeys: [],
    authType: 'none',
    pricingClass: 'FREE_OPEN_SOURCE',
    pricingNote: 'Free open-source local memory MCP server.',
  },
  {
    id: 'curated_huggingface',
    registryName: 'co.huggingface/mcp',
    title: 'Hugging Face Hub',
    description: 'Search open models, datasets, Spaces, and research papers on Hugging Face Hub.',
    version: 'latest',
    category: 'AI services',
    publisher: 'Hugging Face',
    verifiedOfficial: true,
    source: 'curated_directory',
    websiteUrl: 'https://huggingface.co/mcp',
    transport: 'streamable-http',
    remoteUrl: 'https://huggingface.co/mcp',
    authType: 'none',
    pricingClass: 'FREE_HOSTED',
    pricingNote: 'Free public Hugging Face MCP endpoint (optional HF token for private repos).',
  },
];

export function classifyRegistryServer(entry: {
  name: string;
  description: string;
  transport: McpTransportType;
  authType: McpAuthType;
  hasRepository: boolean;
}): { pricingClass: McpPricingClassification; pricingNote: string; category: string } {
  const hay = `${entry.name} ${entry.description}`.toLowerCase();

  let category: string = 'Development';
  if (/github|gitlab|bitbucket|\bgit\b|pull request|commit/.test(hay)) {
    category = 'GitHub and Git';
  } else if (/postgres|mysql|sqlite|mongo|redis|supabase|neon|database|sql|bigquery|snowflake|clickhouse/.test(hay)) {
    category = 'Databases';
  } else if (/playwright|puppeteer|selenium|browser|chromium|webdriver|fetch|scrape/.test(hay)) {
    category = 'Browsers';
  } else if (/aws|gcp|azure|cloudflare|vercel|netlify|docker|kubernetes|terraform|stripe|cloud|infra/.test(hay)) {
    category = 'Cloud and infrastructure';
  } else if (/filesystem|file system|directory|local files|s3|drive|dropbox/.test(hay)) {
    category = 'File systems';
  } else if (/figma|sketch|canva|design|storybook|framer|blender/.test(hay)) {
    category = 'Design tools';
  } else if (/slack|discord|teams|email|gmail|twilio|telegram|whatsapp|chat/.test(hay)) {
    category = 'Communication';
  } else if (/sentry|datadog|grafana|prometheus|newrelic|otel|trace|monitor|alert|observability|log/.test(hay)) {
    category = 'Monitoring and observability';
  } else if (/search|exa|brave|tavily|perplexity|arxiv|wikipedia|research|crawl/.test(hay)) {
    category = 'Search and research';
  } else if (/linear|jira|notion|confluence|asana|trello|calendar|todo|productivity|ticket/.test(hay)) {
    category = 'Productivity';
  } else if (/huggingface|openai|anthropic|gemini|vector|embedding|memory|rag|llm|\bai\b/.test(hay)) {
    category = 'AI services';
  }

  if (entry.transport === 'stdio' && entry.authType === 'none') {
    return {
      pricingClass: 'FREE_OPEN_SOURCE',
      pricingNote: 'Runs locally via stdio with no API key required.',
      category,
    };
  }
  if (entry.transport === 'stdio') {
    return {
      pricingClass: 'LOCAL_SELF_HOSTED',
      pricingNote: 'Local stdio server; requires configured credentials for external service.',
      category,
    };
  }
  if (entry.authType === 'none') {
    return {
      pricingClass: 'FREE_HOSTED',
      pricingNote: 'Public remote MCP endpoint requiring no API key.',
      category,
    };
  }
  if (/free tier|free quota|free plan/i.test(hay)) {
    return {
      pricingClass: 'RECURRING_FREE_QUOTA',
      pricingNote: 'Remote server advertising a free tier; requires account credentials.',
      category,
    };
  }
  if (/subscription|pro plan|workspace|enterprise/i.test(hay)) {
    return {
      pricingClass: 'USER_SUBSCRIPTION',
      pricingNote: 'Remote server tied to an existing provider account or subscription.',
      category,
    };
  }
  return {
    pricingClass: 'UNVERIFIED_PRICING',
    pricingNote: 'Remote server requiring authentication; verify provider pricing before connecting.',
    category,
  };
}

export class McpRegistryClient {
  private cache: { items: McpRegistryServerItem[]; fetchedAt: number; nextCursor: string | null } | null = null;
  private fetchImpl: typeof fetch;

  constructor(options?: { fetchImpl?: typeof fetch }) {
    this.fetchImpl = options?.fetchImpl ?? fetch;
  }

  async browse(options: {
    search?: string;
    category?: string;
    pricing?: string;
    limit?: number;
    cursor?: string;
    forceRefresh?: boolean;
  } = {}): Promise<{
    servers: McpRegistryServerItem[];
    nextCursor: string | null;
    liveRegistryStatus: 'live' | 'cached' | 'offline_fallback';
    liveRegistryCount: number;
    categories: string[];
    error?: string;
  }> {
    const limit = Math.max(10, Math.min(100, options.limit ?? 50));
    const search = (options.search || '').trim();
    const useCache =
      !search && !options.cursor && !options.forceRefresh && this.cache && Date.now() - this.cache.fetchedAt < 10 * 60 * 1000;

    let liveItems: McpRegistryServerItem[] = [];
    let nextCursor: string | null = null;
    let liveRegistryStatus: 'live' | 'cached' | 'offline_fallback' = 'live';
    let errorMsg: string | undefined;

    if (useCache && this.cache) {
      liveItems = this.cache.items;
      nextCursor = this.cache.nextCursor;
      liveRegistryStatus = 'cached';
    } else {
      try {
        const url = new URL(`${OFFICIAL_REGISTRY_BASE}/servers`);
        url.searchParams.set('limit', String(limit));
        if (search) url.searchParams.set('search', search);
        if (options.cursor) url.searchParams.set('cursor', options.cursor);

        const res = await this.fetchImpl(url.toString(), {
          headers: { Accept: 'application/json', 'User-Agent': 'ShreyX-Code/1.0' },
          signal: AbortSignal.timeout(9000),
        });

        if (!res.ok) {
          throw new Error(`Official MCP Registry returned HTTP ${res.status}`);
        }

        const data = (await res.json()) as {
          servers?: RawRegistryEntry[];
          metadata?: { nextCursor?: string };
        };
        nextCursor = data.metadata?.nextCursor ?? null;

        const seenNames = new Set<string>();
        for (const raw of data.servers ?? []) {
          const s = raw.server;
          if (!s?.name) continue;
          const isLatest = raw._meta?.['io.modelcontextprotocol.registry/official']?.isLatest;
          if (isLatest === false && seenNames.has(s.name)) continue;

          const parsed = this.mapRawServer(raw);
          if (!parsed) continue;
          if (seenNames.has(parsed.registryName) && isLatest !== true) continue;
          seenNames.add(parsed.registryName);
          const existingIdx = liveItems.findIndex((i) => i.registryName === parsed.registryName);
          if (existingIdx >= 0) {
            if (isLatest === true) liveItems[existingIdx] = parsed;
          } else {
            liveItems.push(parsed);
          }
        }

        if (!search && !options.cursor) {
          this.cache = { items: liveItems, fetchedAt: Date.now(), nextCursor };
        }
      } catch (err) {
        liveRegistryStatus = 'offline_fallback';
        errorMsg = err instanceof Error ? err.message : 'Unable to reach registry.modelcontextprotocol.io';
        liveItems = this.cache?.items ?? [];
      }
    }

    const mergedMap = new Map<string, McpRegistryServerItem>();
    for (const c of CURATED_MCP_SERVERS) {
      mergedMap.set(c.registryName, c);
    }
    for (const item of liveItems) {
      if (!mergedMap.has(item.registryName)) {
        mergedMap.set(item.registryName, item);
      }
    }

    const q = search.toLowerCase();
    const cat = (options.category || '').trim().toLowerCase();
    const pricing = (options.pricing || '').trim().toUpperCase();

    const filtered = Array.from(mergedMap.values()).filter((item) => {
      if (q) {
        const match =
          item.title.toLowerCase().includes(q) ||
          item.registryName.toLowerCase().includes(q) ||
          item.description.toLowerCase().includes(q) ||
          item.publisher.toLowerCase().includes(q) ||
          item.category.toLowerCase().includes(q);
        if (!match) return false;
      }
      if (cat && cat !== 'all' && item.category.toLowerCase() !== cat) {
        return false;
      }
      if (pricing && pricing !== 'ALL' && item.pricingClass !== pricing) {
        return false;
      }
      return true;
    });

    return {
      servers: filtered,
      nextCursor,
      liveRegistryStatus,
      liveRegistryCount: liveItems.length,
      categories: [...MCP_MARKETPLACE_CATEGORIES],
      error: errorMsg,
    };
  }

  private mapRawServer(raw: RawRegistryEntry): McpRegistryServerItem | null {
    const s = raw.server;
    if (!s?.name) return null;

    const remote = s.remotes?.find((r) => r.url) ?? null;
    const pkg = s.packages?.[0] ?? null;

    let transport: McpTransportType = 'streamable-http';
    let remoteUrl: string | undefined;
    let command: string | undefined;
    let args: string[] | undefined;
    let envKeys: string[] = [];
    let authType: McpAuthType = 'none';

    if (remote?.url) {
      transport = remote.type === 'sse' ? 'sse' : 'streamable-http';
      remoteUrl = remote.url;
      if (remote.headers && remote.headers.some((h) => h.isSecret || h.isRequired)) {
        authType = 'bearer';
      }
    } else if (pkg?.identifier) {
      transport = 'stdio';
      if (pkg.registryType === 'pypi') {
        command = pkg.runtimeHint || 'uvx';
        args = [pkg.identifier];
      } else if (pkg.registryType === 'oci' || pkg.registryType === 'docker') {
        command = 'docker';
        args = ['run', '-i', '--rm', pkg.identifier];
      } else {
        command = pkg.runtimeHint || 'npx';
        args = ['-y', pkg.identifier];
      }
      envKeys = (pkg.environmentVariables ?? []).map((e) => e.name || '').filter(Boolean);
      if (pkg.environmentVariables?.some((e) => e.isSecret || e.isRequired)) {
        authType = 'api_key';
      }
    } else {
      return null;
    }

    const publisher = s.name.includes('/') ? s.name.split('/')[0] : 'community';
    const classification = classifyRegistryServer({
      name: s.name,
      description: s.description || '',
      transport,
      authType,
      hasRepository: Boolean(s.repository?.url),
    });

    return {
      id: `reg_${s.name.replace(/[^a-zA-Z0-9_-]/g, '_')}`,
      registryName: s.name,
      title: s.title || s.name.split('/').pop() || s.name,
      description: s.description || 'MCP server from the official Model Context Protocol Registry.',
      version: s.version || 'latest',
      category: classification.category,
      publisher,
      verifiedOfficial: true,
      source: 'official_mcp_registry',
      websiteUrl: s.websiteUrl,
      repositoryUrl: s.repository?.url,
      transport,
      remoteUrl,
      command,
      args,
      envKeys,
      authType,
      pricingClass: classification.pricingClass,
      pricingNote: classification.pricingNote,
      updatedAt: raw._meta?.['io.modelcontextprotocol.registry/official']?.updatedAt,
    };
  }
}
