export interface GitHubMcpToolsetInfo {
  id: string;
  label: string;
  group: 'default' | 'opt_in' | 'remote_only';
  description: string;
  requiresEntitlement?: string;
}

export const GITHUB_MCP_REMOTE_URL = 'https://api.githubcopilot.com/mcp/';
export const GITHUB_MCP_REGISTRY_NAME = 'com.github/github-mcp-server';

/**
 * Official GitHub MCP Server toolsets (github/github-mcp-server).
 * Covers default, opt-in, and entitlement-gated remote-only toolsets.
 */
export const GITHUB_MCP_TOOLSETS: GitHubMcpToolsetInfo[] = [
  // Default toolsets
  {
    id: 'context',
    label: 'Context',
    group: 'default',
    description: 'Authenticated user identity, teams, and current workspace context.',
  },
  {
    id: 'repos',
    label: 'Repositories',
    group: 'default',
    description: 'Browse repositories, read/write files, search code, commits, branches, and releases.',
  },
  {
    id: 'issues',
    label: 'Issues',
    group: 'default',
    description: 'List, create, update, comment on, and triage GitHub issues.',
  },
  {
    id: 'pull_requests',
    label: 'Pull Requests',
    group: 'default',
    description: 'Create, inspect diffs, review, comment on, check CI status, and merge PRs.',
  },
  {
    id: 'users',
    label: 'Users',
    group: 'default',
    description: 'Search GitHub users and inspect collaborator profiles.',
  },

  // Opt-in toolsets
  {
    id: 'git',
    label: 'Git Data',
    group: 'opt_in',
    description: 'Low-level Git trees, refs, tags, and blob inspection.',
  },
  {
    id: 'actions',
    label: 'GitHub Actions',
    group: 'opt_in',
    description: 'Inspect workflow runs, job logs, trigger dispatches, and diagnose CI failures.',
  },
  {
    id: 'code_quality',
    label: 'Code Quality',
    group: 'opt_in',
    description: 'Inspect code quality metrics and static analysis signals.',
  },
  {
    id: 'code_security',
    label: 'Code Security',
    group: 'opt_in',
    description: 'Inspect CodeQL / code-scanning security alerts.',
    requiresEntitlement: 'Requires Code Scanning / GitHub Advanced Security on private repositories.',
  },
  {
    id: 'dependabot',
    label: 'Dependabot',
    group: 'opt_in',
    description: 'Inspect vulnerable dependency alerts and remediation status.',
  },
  {
    id: 'secret_protection',
    label: 'Secret Protection',
    group: 'opt_in',
    description: 'Inspect secret-scanning alerts and push protection events.',
    requiresEntitlement: 'Remote-only; requires Secret Protection / GitHub Advanced Security.',
  },
  {
    id: 'security_advisories',
    label: 'Security Advisories',
    group: 'opt_in',
    description: 'Inspect repository and global GitHub security advisories.',
  },
  {
    id: 'discussions',
    label: 'Discussions',
    group: 'opt_in',
    description: 'Read and search repository and organization discussions.',
  },
  {
    id: 'gists',
    label: 'Gists',
    group: 'opt_in',
    description: 'List, read, and create GitHub Gists.',
  },
  {
    id: 'labels',
    label: 'Labels',
    group: 'opt_in',
    description: 'Manage repository labels and issue classification.',
  },
  {
    id: 'notifications',
    label: 'Notifications',
    group: 'opt_in',
    description: 'Read and manage GitHub inbox notifications and thread subscriptions.',
  },
  {
    id: 'orgs',
    label: 'Organizations',
    group: 'opt_in',
    description: 'Inspect organization teams, repositories, and membership.',
  },
  {
    id: 'projects',
    label: 'Projects',
    group: 'opt_in',
    description: 'Inspect and manage GitHub Projects v2 boards and items.',
  },
  {
    id: 'governance',
    label: 'Governance & Rulesets',
    group: 'opt_in',
    description: 'Inspect repository rulesets, branch protection, and governance policies.',
  },
  {
    id: 'stargazers',
    label: 'Stargazers',
    group: 'opt_in',
    description: 'Inspect starred repositories and stargazer lists.',
  },

  // Remote-only entitlement-gated toolsets
  {
    id: 'copilot_spaces',
    label: 'Copilot Spaces',
    group: 'remote_only',
    description: 'Query shared Copilot Spaces knowledge contexts.',
    requiresEntitlement: 'Requires an active GitHub Copilot plan with Copilot Spaces enabled.',
  },
  {
    id: 'github_support_docs_search',
    label: 'GitHub Docs Search',
    group: 'remote_only',
    description: 'Search official GitHub platform documentation.',
    requiresEntitlement: 'Remote-only GitHub MCP capability.',
  },
];

export const DEFAULT_GITHUB_MCP_TOOLSETS: string[] = GITHUB_MCP_TOOLSETS.filter(
  (t) => t.group === 'default' || t.group === 'opt_in'
).map((t) => t.id);

export const VALID_GITHUB_TOOLSET_IDS = new Set(GITHUB_MCP_TOOLSETS.map((t) => t.id));

export function normalizeGitHubToolsets(toolsets?: string[]): string[] {
  if (!Array.isArray(toolsets) || toolsets.length === 0) {
    return [...DEFAULT_GITHUB_MCP_TOOLSETS];
  }
  const filtered = toolsets.map((t) => t.trim()).filter((t) => VALID_GITHUB_TOOLSET_IDS.has(t));
  return filtered.length > 0 ? Array.from(new Set(filtered)) : [...DEFAULT_GITHUB_MCP_TOOLSETS];
}

export function buildGitHubMcpHeaders(options: {
  toolsets?: string[];
  readOnly?: boolean;
  insiders?: boolean;
}): Record<string, string> {
  const activeToolsets = normalizeGitHubToolsets(options.toolsets);
  const headers: Record<string, string> = {
    'X-MCP-Toolsets': activeToolsets.join(','),
  };
  if (options.readOnly) {
    headers['X-MCP-Readonly'] = 'true';
  }
  if (options.insiders) {
    headers['X-MCP-Insiders'] = 'true';
  }
  return headers;
}
