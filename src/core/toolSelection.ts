import type { CanonicalToolDefinition } from './providers/types';
import { isChatEligibleModelId } from './providers/modelClassification';
import { STRICT_FREE_ONLY_CLASSIFICATIONS } from './freeFinder/types';
import type { ModelDefinition, ProviderWithStatus, ReasoningEffort } from './types';

const CONVERSATIONAL_PATTERNS: RegExp[] = [
  /^(hi|hey|hello|yo|hola|sup|greetings|howdy|good\s+(morning|afternoon|evening|night)|hi\s+there|hello\s+there|hey\s+there)[!.?\s]*$/i,
  /^(thanks|thank\s+you|thx|ty|cheers|appreciate\s+it|ok|okay|cool|nice|great|awesome|got\s+it|sounds\s+good|alright|sure|yep|yeah|yes|no|nope)[!.?\s]*$/i,
  /^(how\s+are\s+you|who\s+are\s+you|what\s+are\s+you|what\s+can\s+you\s+do|are\s+you\s+there|ping|test|testing|say\s+hi|say\s+hello)[!.?\s]*$/i,
];

const ENGINEERING_INTENT_PATTERN =
  /\b(read|edit|write|create|delete|remove|fix|debug|refactor|implement|build|test|run|check|inspect|search|find|list|analyze|analyse|explain|review|audit|deploy|install|update|change|add|modify|git|github|repo|repos|repository|repositories|branch|commit|push|pull|pr|prs|issue|issues|file|files|folder|directory|code|component|function|class|error|bug|crash|server|api|route|database|sql|schema|mcp|plugin|diff|status|log|package|project|workspace|terminal|command|lint|typecheck|compile|workflow|actions|release|research|web|docs|documentation|diagram|proposal|architecture|plan|walkthrough|npm|pypi|crates|latest|version|compare)\b/i;

const GITHUB_INTENT_PATTERN =
  /\b(github|gh|repo|repos|repository|repositories|pull\s*request|prs?|issues?|commits?|branch(?:es)?|workflow|workflows|actions|release|releases|gist|gists|dependabot|codeql|security\s*alert|secret\s*scanning|org|organization|merge|fork|star|clone|push|review(?:s|er)?|milestone|label|assignee|notification|discussion|copilot|mcp)\b/i;

const DEEP_REASONING_PATTERN =
  /\b(architect|architecture|root\s*cause|race\s*condition|security\s*audit|memory\s*leak|deadlock|refactor\s+entire|migrate|redesign|concurrency|performance\s+audit)\b/i;

const SIMPLE_LOOKUP_PATTERN =
  /^(read|show|list|print|get|check|what\s+is\s+in|open)\b/i;

const PLAN_ONLY_CORE_TOOLS = new Set([
  'list_files',
  'read_file',
  'read_files',
  'search_code',
  'git_status',
  'git_log',
  'update_plan',
  'ask_user_questions',
  'create_artifact',
  'update_artifact',
  'create_walkthrough',
  'search_web',
  'fetch_url',
  'browse_website',
  'extract_page_content',
  'search_documentation',
  'search_github',
  'inspect_package_registry',
  'compare_sources',
  'save_research_artifact',
]);

const GITHUB_DOMAIN_BOOSTS: Array<{ pattern: RegExp; toolKeywords: string[]; boost: number }> = [
  {
    pattern: /\b(pr|prs|pull\s*request|pull\s*requests|review|merge)\b/i,
    toolKeywords: ['pull_request', 'review', 'merge'],
    boost: 10,
  },
  {
    pattern: /\b(issue|issues|bug|ticket|label|milestone|assignee)\b/i,
    toolKeywords: ['issue', 'label', 'milestone', 'comment'],
    boost: 10,
  },
  {
    pattern: /\b(repo|repos|repository|repositories|file|branch|branches|commit|commits|tree|code)\b/i,
    toolKeywords: ['repository', 'repositories', 'file_contents', 'branch', 'commit', 'search_code'],
    boost: 8,
  },
  {
    pattern: /\b(action|actions|workflow|workflows|ci|cd|job|jobs|artifact|run|runs)\b/i,
    toolKeywords: ['workflow', 'job', 'artifact', 'action'],
    boost: 10,
  },
  {
    pattern: /\b(security|dependabot|codeql|secret|vulnerability|alert|alerts)\b/i,
    toolKeywords: ['alert', 'scanning', 'dependabot', 'code_scanning', 'secret'],
    boost: 10,
  },
  {
    pattern: /\b(release|releases|tag|tags)\b/i,
    toolKeywords: ['release', 'tag'],
    boost: 9,
  },
  {
    pattern: /\b(gist|gists)\b/i,
    toolKeywords: ['gist'],
    boost: 10,
  },
  {
    pattern: /\b(notification|notifications|discussion|discussions)\b/i,
    toolKeywords: ['notification', 'discussion'],
    boost: 9,
  },
  {
    pattern: /\b(me|my\s+account|whoami|profile|user|org|organization)\b/i,
    toolKeywords: ['get_me', 'search_users', 'list_repositories', 'search_repositories'],
    boost: 8,
  },
];

/**
 * Detects short, purely conversational prompts (e.g. "hi", "thanks", "what can you do?")
 * so we avoid injecting 100KB+ of tool schemas and heavy thinking overhead.
 */
export function isSimpleConversationalPrompt(prompt: string): boolean {
  const trimmed = prompt.trim();
  if (!trimmed || trimmed.length > 120) return false;
  if (trimmed.includes('```') || trimmed.includes('@') || /https?:\/\//i.test(trimmed)) return false;
  if (/\.[a-z0-9]{1,5}\b/i.test(trimmed)) return false; // file extension like package.json or App.tsx
  if (trimmed.includes('/') || trimmed.includes('\\')) return false;
  if (ENGINEERING_INTENT_PATTERN.test(trimmed)) return false;

  return CONVERSATIONAL_PATTERNS.some((re) => re.test(trimmed));
}

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 2);
}

function extractMcpServerSlug(toolName: string): string | null {
  const match = /^mcp__([^_]+(?:_[^_]+)*)__(.+)$/.exec(toolName);
  return match ? match[1].toLowerCase() : null;
}

function scoreMcpTool(tool: CanonicalToolDefinition, queryText: string, queryTokens: Set<string>): number {
  const nameLower = tool.name.toLowerCase();
  const descLower = (tool.description ?? '').toLowerCase();
  let score = 0;

  // Compact anchor tools get a gentle base preference when GitHub is active
  if (nameLower.endsWith('__get_me') || nameLower.endsWith('__search_repositories')) {
    score += 3;
  }

  for (const cluster of GITHUB_DOMAIN_BOOSTS) {
    if (cluster.pattern.test(queryText)) {
      for (const kw of cluster.toolKeywords) {
        if (nameLower.includes(kw)) {
          score += cluster.boost;
          break;
        }
      }
    }
  }

  for (const token of queryTokens) {
    if (token.length < 3) continue;
    if (nameLower.includes(token)) score += 5;
    else if (descLower.includes(token)) score += 1.5;
  }

  return score;
}

export interface ToolSelectionResult {
  tools: CanonicalToolDefinition[];
  conversationalFastPath: boolean;
  mcpToolCount: number;
  totalAvailableMcpTools: number;
}

/**
 * Selects only the tools needed for this turn:
 * - Pure greetings/conversational prompts get 0 tools for instant cloud responses.
 * - Normal local workspace prompts get the 11 compact core tools (~3 KB) instead of dumping
 *   90+ GitHub MCP schemas (~108 KB) on every request.
 * - GitHub/MCP-relevant prompts get core tools + the top relevant MCP tools (capped at maxMcpTools).
 */
export function selectToolsForTurn(params: {
  prompt: string;
  mode: 'autonomous' | 'plan_only';
  coreTools: CanonicalToolDefinition[];
  mcpTools: CanonicalToolDefinition[];
  allowedTools?: string[];
  recentContextText?: string;
  maxMcpTools?: number;
}): ToolSelectionResult {
  const {
    prompt,
    mode,
    coreTools,
    mcpTools,
    allowedTools,
    recentContextText = '',
    maxMcpTools = 14,
  } = params;

  if (allowedTools && allowedTools.length > 0) {
    const allowedSet = new Set(allowedTools);
    const all = [...coreTools, ...mcpTools];
    const filtered = all.filter((t) => allowedSet.has(t.name));
    const mcpCount = filtered.filter((t) => t.name.startsWith('mcp__')).length;
    return {
      tools: filtered,
      conversationalFastPath: false,
      mcpToolCount: mcpCount,
      totalAvailableMcpTools: mcpTools.length,
    };
  }

  if (isSimpleConversationalPrompt(prompt)) {
    return {
      tools: [],
      conversationalFastPath: true,
      mcpToolCount: 0,
      totalAvailableMcpTools: mcpTools.length,
    };
  }

  if (mode === 'plan_only') {
    return {
      tools: coreTools.filter((t) => PLAN_ONLY_CORE_TOOLS.has(t.name)),
      conversationalFastPath: false,
      mcpToolCount: 0,
      totalAvailableMcpTools: mcpTools.length,
    };
  }

  if (mcpTools.length === 0) {
    return {
      tools: coreTools,
      conversationalFastPath: false,
      mcpToolCount: 0,
      totalAvailableMcpTools: 0,
    };
  }

  const combinedIntentText = `${prompt}\n${recentContextText}`.trim();
  const hasGitHubIntent = GITHUB_INTENT_PATTERN.test(combinedIntentText);

  // Also detect explicit mentions of any non-GitHub installed MCP server slug
  const mentionedSlugs = new Set<string>();
  const lowerCombined = combinedIntentText.toLowerCase();
  for (const tool of mcpTools) {
    const slug = extractMcpServerSlug(tool.name);
    if (!slug) continue;
    const normalizedSlug = slug.replace(/_/g, ' ');
    if (lowerCombined.includes(slug) || lowerCombined.includes(normalizedSlug)) {
      mentionedSlugs.add(slug);
    }
  }

  if (!hasGitHubIntent && mentionedSlugs.size === 0) {
    return {
      tools: coreTools,
      conversationalFastPath: false,
      mcpToolCount: 0,
      totalAvailableMcpTools: mcpTools.length,
    };
  }

  const candidateMcpTools = mcpTools.filter((t) => {
    const slug = extractMcpServerSlug(t.name);
    if (slug && mentionedSlugs.has(slug)) return true;
    if (hasGitHubIntent && (!slug || slug.includes('github'))) return true;
    return false;
  });

  const queryTokens = new Set(tokenize(combinedIntentText));
  const scored = candidateMcpTools
    .map((tool) => ({ tool, score: scoreMcpTool(tool, combinedIntentText, queryTokens) }))
    .sort((a, b) => b.score - a.score);

  const selectedMcp = scored.slice(0, Math.max(1, maxMcpTools)).map((entry) => entry.tool);

  return {
    tools: [...coreTools, ...selectedMcp],
    conversationalFastPath: false,
    mcpToolCount: selectedMcp.length,
    totalAvailableMcpTools: mcpTools.length,
  };
}

const OPTIONAL_RESEARCH_TOOLS_ON_TIGHT_TPM = new Set([
  'browse_website',
  'browser_automate',
  'extract_page_content',
  'compare_sources',
  'inspect_package_registry',
  'search_github',
  'save_research_artifact',
]);

const RESEARCH_INTENT_PATTERN =
  /\b(search|web|internet|online|docs|documentation|official|latest|version|npm|pypi|crates|github|compare|benchmark|research|url|website|http|https|fetch|browse|browser|click|login|form|screenshot|ocr|preview|ui|api\s+reference)\b/i;

function compactJsonSchemaNode(node: unknown): unknown {
  if (!node || typeof node !== 'object') return node;
  if (Array.isArray(node)) {
    return node.map((item) => compactJsonSchemaNode(item));
  }
  const src = node as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(src)) {
    if (key === 'description') {
      continue;
    }
    if (key === 'properties' && val && typeof val === 'object' && !Array.isArray(val)) {
      const compactProps: Record<string, unknown> = {};
      for (const [propName, propVal] of Object.entries(val as Record<string, unknown>)) {
        compactProps[propName] = compactJsonSchemaNode(propVal);
      }
      out[key] = compactProps;
      continue;
    }
    if (key === 'items') {
      out[key] = compactJsonSchemaNode(val);
      continue;
    }
    out[key] = val;
  }
  return out;
}

/**
 * Compacts tool list and JSON schemas for tight-TPM providers (such as Groq free tier
 * with 6K-8K input tokens/min limits) so tool definitions fit comfortably without 413 errors.
 */
export function selectAndCompactToolsForTightTpm(params: {
  tools: CanonicalToolDefinition[];
  prompt: string;
  recentContextText?: string;
  aggressive?: boolean;
}): CanonicalToolDefinition[] {
  const { tools, prompt, recentContextText = '', aggressive = false } = params;
  const combined = `${prompt}\n${recentContextText}`;
  const wantsResearch = RESEARCH_INTENT_PATTERN.test(combined);

  const coreTools = tools.filter((t) => !t.name.startsWith('mcp__'));
  const mcpTools = tools.filter((t) => t.name.startsWith('mcp__')).slice(0, aggressive ? 2 : 4);

  const filteredCore = coreTools.filter((t) => {
    if (aggressive && (OPTIONAL_RESEARCH_TOOLS_ON_TIGHT_TPM.has(t.name) || t.name === 'fetch_url')) {
      return false;
    }
    if (!wantsResearch && OPTIONAL_RESEARCH_TOOLS_ON_TIGHT_TPM.has(t.name)) {
      return false;
    }
    return true;
  });

  return [...filteredCore, ...mcpTools].map((t) => {
    const cleanDesc = t.description.replace(/\s+/g, ' ').trim();
    const maxDesc = aggressive ? 56 : 76;
    return {
      name: t.name,
      description: cleanDesc.length > maxDesc ? `${cleanDesc.slice(0, maxDesc - 3)}...` : cleanDesc,
      parameters: compactJsonSchemaNode(t.parameters) as CanonicalToolDefinition['parameters'],
    };
  });
}

/**
 * Trims verbose repository/instruction sections in system prompts for tight-TPM providers
 * while preserving core operating principles, project identity, and active artifact list.
 */
export function compactSystemPromptForTightTpm(systemPrompt: string, maxChars = 2400): string {
  if (systemPrompt.length <= maxChars) return systemPrompt;
  const headSize = Math.floor(maxChars * 0.72);
  const tailSize = Math.max(300, maxChars - headSize - 64);
  return `${systemPrompt.slice(0, headSize).trimEnd()}\n\n...[trimmed ${
    systemPrompt.length - headSize - tailSize
  } chars of workspace context to fit provider token limit]...\n\n${systemPrompt.slice(-tailSize).trimStart()}`;
}

/**
 * Chooses the effective reasoning effort for an iteration so simple prompts stay snappy
 * while complex coding tasks still get thoughtful reasoning.
 */
export function resolveTurnReasoningEffort(params: {
  requestedEffort?: ReasoningEffort;
  iteration: number;
  isConversational: boolean;
  prompt: string;
}): 'low' | 'medium' | 'high' {
  const { requestedEffort = 'auto', iteration, isConversational, prompt } = params;

  if (requestedEffort === 'low' || requestedEffort === 'medium' || requestedEffort === 'high') {
    return requestedEffort;
  }

  if (isConversational) {
    return 'low';
  }

  const trimmed = prompt.trim();
  if (iteration === 1 && (DEEP_REASONING_PATTERN.test(trimmed) || trimmed.length > 420)) {
    return 'high';
  }

  if (iteration === 1 && trimmed.length <= 90 && SIMPLE_LOOKUP_PATTERN.test(trimmed)) {
    return 'low';
  }

  return iteration === 1 ? 'medium' : 'low';
}

export interface AlternateModelSelection {
  provider: ProviderWithStatus;
  model: ModelDefinition;
}

/**
 * When a model returns a transient 503 UNAVAILABLE / high-demand error, pick an alternate
 * enabled model on the same provider first (e.g. gemini-3.1-flash-lite <-> gemini-4-hydrogen),
 * or another healthy provider satisfying the same Free Only / tool-calling constraints.
 */
export function selectAlternateModelOnOverload(params: {
  providers: ProviderWithStatus[];
  currentProviderId: string;
  currentModelId: string;
  requireToolCalling: boolean;
  freeOnlyActive: boolean;
  exhaustedProviderIds?: Set<string>;
}): AlternateModelSelection | null {
  const {
    providers,
    currentProviderId,
    currentModelId,
    requireToolCalling,
    freeOnlyActive,
    exhaustedProviderIds = new Set(),
  } = params;

  const isEligibleModel = (provider: ProviderWithStatus, m: ModelDefinition): boolean => {
    if (!m.enabled) return false;
    if (!isChatEligibleModelId(m.modelId)) return false;
    if (provider.id === currentProviderId && m.id === currentModelId) return false;
    if (requireToolCalling && !m.capabilities.toolCalling) return false;
    if (freeOnlyActive && provider.locality === 'cloud') {
      const hasZeroCost = (m.costPer1kInputUsd ?? 0) === 0 && (m.costPer1kOutputUsd ?? 0) === 0;
      const isRecurringFree = m.freeClassification ? STRICT_FREE_ONLY_CLASSIFICATIONS.has(m.freeClassification) : false;
      if (!hasZeroCost && !isRecurringFree) return false;
    }
    return true;
  };

  // 1. Prefer another enabled model on the exact same provider (fastest, zero credential mismatch)
  const sameProvider = providers.find((p) => p.id === currentProviderId && p.enabled && p.credentialConfigured);
  if (sameProvider) {
    const altSameProvider = sameProvider.models
      .filter((m) => isEligibleModel(sameProvider, m))
      .sort((a, b) => (b.codingScore ?? 0) - (a.codingScore ?? 0));
    if (altSameProvider.length > 0) {
      return { provider: sameProvider, model: altSameProvider[0] };
    }
  }

  // 2. Otherwise check other healthy, enabled providers
  const otherCandidates: AlternateModelSelection[] = [];
  for (const p of providers) {
    if (p.id === currentProviderId || !p.enabled || !p.credentialConfigured) continue;
    if (exhaustedProviderIds.has(p.id)) continue;
    for (const m of p.models) {
      if (isEligibleModel(p, m)) {
        otherCandidates.push({ provider: p, model: m });
      }
    }
  }

  if (otherCandidates.length === 0) return null;
  otherCandidates.sort((a, b) => (b.model.codingScore ?? 0) - (a.model.codingScore ?? 0));
  return otherCandidates[0];
}
