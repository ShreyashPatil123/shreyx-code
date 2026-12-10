import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { redactSecrets } from '../sandbox';
import type { DeviceGitHubService } from './githubService';
import type { McpService } from '../mcp/mcpService';
import { GITHUB_MCP_REGISTRY_NAME, GITHUB_MCP_TOOLSETS } from './githubMcpConfig';

const execFileAsync = promisify(execFile);

export type GitHubCapabilityDomain =
  | 'repos'
  | 'issues'
  | 'pull_requests'
  | 'actions'
  | 'security'
  | 'collaboration';

export interface GitHubCapabilityActionSpec {
  action: string;
  domain: GitHubCapabilityDomain;
  summary: string;
  readOnly: boolean;
  destructive: boolean;
  backing: 'mcp_or_rest' | 'rest' | 'graphql' | 'cli_or_rest';
  entitlementNote?: string;
}

export const GITHUB_CAPABILITY_CATALOG: GitHubCapabilityActionSpec[] = [
  // Repos & Git
  { action: 'list_repos', domain: 'repos', summary: 'List accessible repositories', readOnly: true, destructive: false, backing: 'mcp_or_rest' },
  { action: 'get_repo', domain: 'repos', summary: 'Inspect repository metadata and permissions', readOnly: true, destructive: false, backing: 'mcp_or_rest' },
  { action: 'get_file_contents', domain: 'repos', summary: 'Read file or directory contents from a repository', readOnly: true, destructive: false, backing: 'mcp_or_rest' },
  { action: 'list_commits', domain: 'repos', summary: 'Inspect repository commit history', readOnly: true, destructive: false, backing: 'mcp_or_rest' },
  { action: 'list_branches', domain: 'repos', summary: 'List repository branches and protection flags', readOnly: true, destructive: false, backing: 'mcp_or_rest' },
  { action: 'create_branch', domain: 'repos', summary: 'Create a new remote branch', readOnly: false, destructive: false, backing: 'mcp_or_rest' },
  { action: 'delete_branch', domain: 'repos', summary: 'Delete a remote branch', readOnly: false, destructive: true, backing: 'rest' },
  { action: 'compare_branches', domain: 'repos', summary: 'Compare commits and files between two refs', readOnly: true, destructive: false, backing: 'mcp_or_rest' },
  { action: 'update_file', domain: 'repos', summary: 'Create or update a file directly on a branch', readOnly: false, destructive: false, backing: 'mcp_or_rest' },
  { action: 'list_releases', domain: 'repos', summary: 'List releases and tags', readOnly: true, destructive: false, backing: 'mcp_or_rest' },
  { action: 'create_release', domain: 'repos', summary: 'Create a draft or published release', readOnly: false, destructive: true, backing: 'rest' },
  { action: 'update_repo_settings', domain: 'repos', summary: 'Update repository description, homepage, or merge settings', readOnly: false, destructive: true, backing: 'rest' },
  { action: 'list_collaborators', domain: 'repos', summary: 'List repository collaborators and permissions', readOnly: true, destructive: false, backing: 'rest' },
  { action: 'search_code', domain: 'repos', summary: 'Search code across authorized repositories', readOnly: true, destructive: false, backing: 'mcp_or_rest' },

  // Issues & triage
  { action: 'list_issues', domain: 'issues', summary: 'List repository issues with state and label filters', readOnly: true, destructive: false, backing: 'mcp_or_rest' },
  { action: 'get_issue', domain: 'issues', summary: 'Read full issue body and comments', readOnly: true, destructive: false, backing: 'mcp_or_rest' },
  { action: 'create_issue', domain: 'issues', summary: 'Create a new issue with labels and assignees', readOnly: false, destructive: false, backing: 'mcp_or_rest' },
  { action: 'update_issue', domain: 'issues', summary: 'Update issue state, title, body, labels, or assignees', readOnly: false, destructive: false, backing: 'mcp_or_rest' },
  { action: 'add_issue_comment', domain: 'issues', summary: 'Post a comment on an issue or pull request', readOnly: false, destructive: false, backing: 'mcp_or_rest' },
  { action: 'add_issue_reaction', domain: 'issues', summary: 'Add a reaction (+1, heart, rocket, eyes) to an issue', readOnly: false, destructive: false, backing: 'rest' },
  { action: 'list_labels', domain: 'issues', summary: 'List repository labels', readOnly: true, destructive: false, backing: 'rest' },
  { action: 'list_milestones', domain: 'issues', summary: 'List repository milestones', readOnly: true, destructive: false, backing: 'rest' },

  // Pull requests & review
  { action: 'list_pull_requests', domain: 'pull_requests', summary: 'List pull requests', readOnly: true, destructive: false, backing: 'mcp_or_rest' },
  { action: 'get_pull_request', domain: 'pull_requests', summary: 'Inspect pull request metadata, status, and reviewers', readOnly: true, destructive: false, backing: 'mcp_or_rest' },
  { action: 'get_pull_request_files', domain: 'pull_requests', summary: 'Inspect changed files and patch diffs in a pull request', readOnly: true, destructive: false, backing: 'mcp_or_rest' },
  { action: 'create_pull_request', domain: 'pull_requests', summary: 'Open a pull request', readOnly: false, destructive: false, backing: 'mcp_or_rest' },
  { action: 'update_pull_request', domain: 'pull_requests', summary: 'Edit pull request title, body, base branch, or state', readOnly: false, destructive: false, backing: 'mcp_or_rest' },
  { action: 'create_pull_request_review', domain: 'pull_requests', summary: 'Submit a PR review (COMMENT, APPROVE, REQUEST_CHANGES)', readOnly: false, destructive: false, backing: 'mcp_or_rest' },
  { action: 'merge_pull_request', domain: 'pull_requests', summary: 'Merge an approved pull request', readOnly: false, destructive: true, backing: 'mcp_or_rest' },
  { action: 'get_commit_checks', domain: 'pull_requests', summary: 'Inspect CI check runs and combined commit status', readOnly: true, destructive: false, backing: 'rest' },

  // GitHub Actions
  { action: 'list_workflow_runs', domain: 'actions', summary: 'List recent GitHub Actions workflow runs', readOnly: true, destructive: false, backing: 'mcp_or_rest' },
  { action: 'get_workflow_run_jobs', domain: 'actions', summary: 'Inspect jobs and failed steps for a workflow run', readOnly: true, destructive: false, backing: 'rest' },
  { action: 'dispatch_workflow', domain: 'actions', summary: 'Trigger a workflow_dispatch event on a branch', readOnly: false, destructive: true, backing: 'rest' },
  { action: 'rerun_failed_jobs', domain: 'actions', summary: 'Rerun failed jobs for a workflow run', readOnly: false, destructive: false, backing: 'rest' },

  // Security & Governance
  {
    action: 'list_code_scanning_alerts',
    domain: 'security',
    summary: 'Inspect CodeQL / code-scanning alerts',
    readOnly: true,
    destructive: false,
    backing: 'rest',
    entitlementNote: 'Requires Code Scanning enabled on the repository.',
  },
  {
    action: 'list_dependabot_alerts',
    domain: 'security',
    summary: 'Inspect Dependabot vulnerable dependency alerts',
    readOnly: true,
    destructive: false,
    backing: 'rest',
    entitlementNote: 'Requires Dependabot alerts enabled on the repository.',
  },
  {
    action: 'list_secret_scanning_alerts',
    domain: 'security',
    summary: 'Inspect secret-scanning alerts',
    readOnly: true,
    destructive: false,
    backing: 'rest',
    entitlementNote: 'Requires Secret Scanning / GitHub Advanced Security.',
  },
  {
    action: 'list_security_advisories',
    domain: 'security',
    summary: 'Inspect repository security advisories',
    readOnly: true,
    destructive: false,
    backing: 'rest',
  },
  {
    action: 'list_rulesets',
    domain: 'security',
    summary: 'Inspect repository governance rulesets and branch protections',
    readOnly: true,
    destructive: false,
    backing: 'rest',
  },

  // Discussions, Notifications, Orgs, Projects, Gists
  { action: 'list_discussions', domain: 'collaboration', summary: 'List repository discussions via GitHub GraphQL API', readOnly: true, destructive: false, backing: 'graphql' },
  { action: 'list_notifications', domain: 'collaboration', summary: 'List authenticated user GitHub notifications', readOnly: true, destructive: false, backing: 'rest' },
  { action: 'list_orgs', domain: 'collaboration', summary: 'List organizations accessible to the active identity', readOnly: true, destructive: false, backing: 'rest' },
  { action: 'list_org_projects', domain: 'collaboration', summary: 'List GitHub Projects v2 for a user or organization via GraphQL', readOnly: true, destructive: false, backing: 'graphql' },
  { action: 'list_gists', domain: 'collaboration', summary: 'List user GitHub Gists', readOnly: true, destructive: false, backing: 'rest' },
];

export interface GitHubCapabilityExecutionResult {
  ok: boolean;
  action: string;
  via: 'github_mcp' | 'github_rest' | 'github_graphql' | 'none';
  activeIdentity: string | null;
  requiresConfirmation?: boolean;
  entitlementRequired?: boolean;
  error?: string;
  data?: unknown;
}

export class GitHubCapabilityLayer {
  private fetchImpl: typeof fetch;
  private cachedGhCli: { checkedAt: number; available: boolean; version: string | null } | null = null;

  constructor(
    private githubService: DeviceGitHubService,
    private mcpService: McpService,
    options?: { fetchImpl?: typeof fetch }
  ) {
    this.fetchImpl = options?.fetchImpl ?? fetch;
  }

  async detectGhCli(): Promise<{ available: boolean; version: string | null }> {
    if (this.cachedGhCli && Date.now() - this.cachedGhCli.checkedAt < 60_000) {
      return { available: this.cachedGhCli.available, version: this.cachedGhCli.version };
    }
    try {
      const { stdout } = await execFileAsync('gh', ['--version'], { timeout: 3000 });
      const firstLine = stdout.split('\n')[0]?.trim() || 'gh';
      this.cachedGhCli = { checkedAt: Date.now(), available: true, version: firstLine };
      return { available: true, version: firstLine };
    } catch {
      this.cachedGhCli = { checkedAt: Date.now(), available: false, version: null };
      return { available: false, version: null };
    }
  }

  async getCapabilitySummary(currentAccountId: string | null) {
    const active = this.githubService.getActiveConnection(currentAccountId);
    const mcpServers = this.mcpService.listInstalled({ accountId: currentAccountId });
    const githubMcp = mcpServers.find((s) => s.registryName === GITHUB_MCP_REGISTRY_NAME) ?? null;
    const ghCli = await this.detectGhCli();

    return {
      connected: Boolean(active && active.status === 'connected'),
      activeIdentity: active?.login ?? null,
      scopes: active?.scopes ?? [],
      mcpServer: githubMcp
        ? {
            id: githubMcp.id,
            status: githubMcp.status,
            toolCount: githubMcp.tools.length,
            enabledToolsets: githubMcp.toolsets,
            readOnly: githubMcp.extraHeaders['X-MCP-Readonly'] === 'true',
            lastError: githubMcp.lastError,
            remoteUrl: githubMcp.remoteUrl,
          }
        : null,
      availableToolsets: GITHUB_MCP_TOOLSETS,
      restGraphqlAvailable: Boolean(active),
      ghCli,
      actions: GITHUB_CAPABILITY_CATALOG,
    };
  }

  private async restCall<T>(
    token: string,
    apiPath: string,
    init: RequestInit = {}
  ): Promise<{ ok: true; data: T } | { ok: false; status: number; message: string; entitlementRequired?: boolean }> {
    const url = apiPath.startsWith('http') ? apiPath : `https://api.github.com${apiPath}`;
    const res = await this.fetchImpl(url, {
      ...init,
      headers: {
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'ShreyX-Code/1.0',
        Authorization: `Bearer ${token}`,
        ...(init.body ? { 'Content-Type': 'application/json' } : {}),
        ...(init.headers as Record<string, string> | undefined),
      },
      signal: AbortSignal.timeout(15000),
    });

    if (res.status === 204) {
      return { ok: true, data: {} as T };
    }

    const text = await res.text();
    let parsed: unknown = {};
    try {
      parsed = text ? JSON.parse(text) : {};
    } catch {
      parsed = { message: text };
    }

    if (!res.ok) {
      const msg = redactSecrets(
        (parsed as { message?: string })?.message || `GitHub API returned HTTP ${res.status}`
      );
      const entitlementRequired =
        res.status === 403 ||
        (res.status === 404 && /advanced security|code scanning|secret scanning|dependabot|not enabled/i.test(msg));
      return { ok: false, status: res.status, message: msg, entitlementRequired };
    }

    return { ok: true, data: parsed as T };
  }

  private async graphqlCall<T>(
    token: string,
    query: string,
    variables: Record<string, unknown>
  ): Promise<{ ok: true; data: T } | { ok: false; message: string }> {
    const res = await this.fetchImpl('https://api.github.com/graphql', {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'User-Agent': 'ShreyX-Code/1.0',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ query, variables }),
      signal: AbortSignal.timeout(15000),
    });

    const parsed = (await res.json().catch(() => ({}))) as {
      data?: T;
      errors?: Array<{ message?: string }>;
      message?: string;
    };

    if (!res.ok || parsed.errors?.length) {
      const msg = redactSecrets(
        parsed.errors?.[0]?.message || parsed.message || `GitHub GraphQL returned HTTP ${res.status}`
      );
      return { ok: false, message: msg };
    }

    return { ok: true, data: (parsed.data ?? {}) as T };
  }

  async execute(
    action: string,
    args: Record<string, unknown>,
    options: { currentAccountId: string | null; confirmedDestructive?: boolean }
  ): Promise<GitHubCapabilityExecutionResult> {
    const spec = GITHUB_CAPABILITY_CATALOG.find((c) => c.action === action);
    if (!spec) {
      return {
        ok: false,
        action,
        via: 'none',
        activeIdentity: null,
        error: `Unknown GitHub capability action "${action}".`,
      };
    }

    const activeCred = await this.githubService.getActiveToken(options.currentAccountId);
    if (!activeCred) {
      return {
        ok: false,
        action,
        via: 'none',
        activeIdentity: null,
        error: 'No authorized GitHub connection on this device. Connect GitHub in Connections Center first.',
      };
    }

    if (spec.destructive && !options.confirmedDestructive) {
      return {
        ok: false,
        action,
        via: 'none',
        activeIdentity: activeCred.connection.login,
        requiresConfirmation: true,
        error: `GitHub action "${action}" modifies or publishes sensitive remote state and requires explicit confirmation.`,
      };
    }

    const { connection, token } = activeCred;
    const owner = String(args.owner ?? '').trim();
    const repo = String(args.repo ?? '').trim();
    const encOwner = encodeURIComponent(owner);
    const encRepo = encodeURIComponent(repo);

    const requireRepo = (): GitHubCapabilityExecutionResult | null => {
      if (!owner || !repo) {
        return {
          ok: false,
          action,
          via: 'none',
          activeIdentity: connection.login,
          error: `Parameters "owner" and "repo" are required for "${action}".`,
        };
      }
      return null;
    };

    try {
      switch (action) {
        case 'list_repos': {
          const result = await this.githubService.listRepos(connection.id, options.currentAccountId, {
            search: typeof args.search === 'string' ? args.search : undefined,
            perPage: typeof args.perPage === 'number' ? args.perPage : 40,
          });
          return { ok: true, action, via: 'github_rest', activeIdentity: connection.login, data: result.repos };
        }
        case 'get_repo': {
          const err = requireRepo();
          if (err) return err;
          const r = await this.restCall(token, `/repos/${encOwner}/${encRepo}`);
          return r.ok
            ? { ok: true, action, via: 'github_rest', activeIdentity: connection.login, data: r.data }
            : { ok: false, action, via: 'github_rest', activeIdentity: connection.login, error: r.message };
        }
        case 'get_file_contents': {
          const err = requireRepo();
          if (err) return err;
          const filePath = String(args.path ?? '').replace(/^\/+/, '');
          const ref = typeof args.ref === 'string' && args.ref.trim() ? `?ref=${encodeURIComponent(args.ref.trim())}` : '';
          const encodedPath = filePath
            .split('/')
            .filter(Boolean)
            .map((s) => encodeURIComponent(s))
            .join('/');
          const r = await this.restCall<{ content?: string; encoding?: string; [k: string]: unknown }>(
            token,
            `/repos/${encOwner}/${encRepo}/contents/${encodedPath}${ref}`
          );
          if (!r.ok) return { ok: false, action, via: 'github_rest', activeIdentity: connection.login, error: r.message };
          const payload = r.data;
          if (!Array.isArray(payload) && payload.encoding === 'base64' && typeof payload.content === 'string') {
            return {
              ok: true,
              action,
              via: 'github_rest',
              activeIdentity: connection.login,
              data: {
                ...payload,
                decodedContent: Buffer.from(payload.content, 'base64').toString('utf8'),
              },
            };
          }
          return { ok: true, action, via: 'github_rest', activeIdentity: connection.login, data: payload };
        }
        case 'list_commits': {
          const err = requireRepo();
          if (err) return err;
          const sha = typeof args.sha === 'string' && args.sha.trim() ? `&sha=${encodeURIComponent(args.sha.trim())}` : '';
          const perPage = Math.min(50, Math.max(1, Number(args.limit ?? 15)));
          const r = await this.restCall(token, `/repos/${encOwner}/${encRepo}/commits?per_page=${perPage}${sha}`);
          return r.ok
            ? { ok: true, action, via: 'github_rest', activeIdentity: connection.login, data: r.data }
            : { ok: false, action, via: 'github_rest', activeIdentity: connection.login, error: r.message };
        }
        case 'list_branches': {
          const err = requireRepo();
          if (err) return err;
          const result = await this.githubService.listBranches(connection.id, options.currentAccountId, owner, repo);
          return { ok: true, action, via: 'github_rest', activeIdentity: connection.login, data: result.branches };
        }
        case 'create_branch': {
          const err = requireRepo();
          if (err) return err;
          const result = await this.githubService.createBranch(connection.id, options.currentAccountId, owner, repo, {
            branchName: String(args.branchName ?? ''),
            fromSha: String(args.fromSha ?? ''),
          });
          return { ok: true, action, via: 'github_rest', activeIdentity: connection.login, data: result };
        }
        case 'delete_branch': {
          const err = requireRepo();
          if (err) return err;
          const result = await this.githubService.deleteBranch(
            connection.id,
            options.currentAccountId,
            owner,
            repo,
            String(args.branchName ?? ''),
            true
          );
          return { ok: true, action, via: 'github_rest', activeIdentity: connection.login, data: result };
        }
        case 'compare_branches': {
          const err = requireRepo();
          if (err) return err;
          const result = await this.githubService.compareBranches(
            connection.id,
            options.currentAccountId,
            owner,
            repo,
            String(args.base ?? 'main'),
            String(args.head ?? 'HEAD')
          );
          return { ok: true, action, via: 'github_rest', activeIdentity: connection.login, data: result };
        }
        case 'update_file': {
          const err = requireRepo();
          if (err) return err;
          const result = await this.githubService.updateFileContents(connection.id, options.currentAccountId, owner, repo, {
            filePath: String(args.path ?? args.filePath ?? ''),
            content: String(args.content ?? ''),
            message: String(args.message ?? 'Update file via ShreyX Code'),
            branch: typeof args.branch === 'string' ? args.branch : undefined,
            sha: typeof args.sha === 'string' ? args.sha : undefined,
          });
          return { ok: true, action, via: 'github_rest', activeIdentity: connection.login, data: result };
        }
        case 'list_releases': {
          const err = requireRepo();
          if (err) return err;
          const result = await this.githubService.listReleases(connection.id, options.currentAccountId, owner, repo);
          return { ok: true, action, via: 'github_rest', activeIdentity: connection.login, data: result.releases };
        }
        case 'create_release': {
          const err = requireRepo();
          if (err) return err;
          const result = await this.githubService.createRelease(connection.id, options.currentAccountId, owner, repo, {
            tagName: String(args.tagName ?? ''),
            name: String(args.name ?? args.tagName ?? ''),
            body: typeof args.body === 'string' ? args.body : '',
            draft: Boolean(args.draft),
            confirmedDestructive: true,
          });
          return { ok: true, action, via: 'github_rest', activeIdentity: connection.login, data: result.release };
        }
        case 'update_repo_settings': {
          const err = requireRepo();
          if (err) return err;
          const patch: Record<string, unknown> = {};
          for (const key of ['description', 'homepage', 'private', 'has_issues', 'has_projects', 'has_wiki', 'default_branch']) {
            if (args[key] !== undefined) patch[key] = args[key];
          }
          const r = await this.restCall(token, `/repos/${encOwner}/${encRepo}`, {
            method: 'PATCH',
            body: JSON.stringify(patch),
          });
          return r.ok
            ? { ok: true, action, via: 'github_rest', activeIdentity: connection.login, data: r.data }
            : { ok: false, action, via: 'github_rest', activeIdentity: connection.login, error: r.message };
        }
        case 'list_collaborators': {
          const err = requireRepo();
          if (err) return err;
          const r = await this.restCall(token, `/repos/${encOwner}/${encRepo}/collaborators?per_page=50`);
          return r.ok
            ? { ok: true, action, via: 'github_rest', activeIdentity: connection.login, data: r.data }
            : { ok: false, action, via: 'github_rest', activeIdentity: connection.login, error: r.message, entitlementRequired: r.entitlementRequired };
        }
        case 'search_code': {
          const q = String(args.query ?? '').trim();
          if (!q) return { ok: false, action, via: 'none', activeIdentity: connection.login, error: 'query is required.' };
          const scopedQ = owner && repo ? `${q} repo:${owner}/${repo}` : q;
          const r = await this.restCall(token, `/search/code?q=${encodeURIComponent(scopedQ)}&per_page=20`);
          return r.ok
            ? { ok: true, action, via: 'github_rest', activeIdentity: connection.login, data: r.data }
            : { ok: false, action, via: 'github_rest', activeIdentity: connection.login, error: r.message };
        }
        case 'list_issues': {
          const err = requireRepo();
          if (err) return err;
          const result = await this.githubService.listIssues(connection.id, options.currentAccountId, owner, repo);
          return { ok: true, action, via: 'github_rest', activeIdentity: connection.login, data: result.issues };
        }
        case 'get_issue': {
          const err = requireRepo();
          if (err) return err;
          const num = Number(args.issueNumber ?? args.number);
          const [issueRes, commentsRes] = await Promise.all([
            this.restCall(token, `/repos/${encOwner}/${encRepo}/issues/${num}`),
            this.restCall(token, `/repos/${encOwner}/${encRepo}/issues/${num}/comments?per_page=30`),
          ]);
          if (!issueRes.ok) return { ok: false, action, via: 'github_rest', activeIdentity: connection.login, error: issueRes.message };
          return {
            ok: true,
            action,
            via: 'github_rest',
            activeIdentity: connection.login,
            data: { issue: issueRes.data, comments: commentsRes.ok ? commentsRes.data : [] },
          };
        }
        case 'create_issue': {
          const err = requireRepo();
          if (err) return err;
          const result = await this.githubService.createIssue(connection.id, options.currentAccountId, owner, repo, {
            title: String(args.title ?? ''),
            body: typeof args.body === 'string' ? args.body : '',
            labels: Array.isArray(args.labels) ? args.labels.map(String) : undefined,
          });
          return { ok: true, action, via: 'github_rest', activeIdentity: connection.login, data: result.issue };
        }
        case 'update_issue': {
          const err = requireRepo();
          if (err) return err;
          const num = Number(args.issueNumber ?? args.number);
          const patch: Record<string, unknown> = {};
          for (const key of ['title', 'body', 'state', 'labels', 'assignees', 'milestone']) {
            if (args[key] !== undefined) patch[key] = args[key];
          }
          const r = await this.restCall(token, `/repos/${encOwner}/${encRepo}/issues/${num}`, {
            method: 'PATCH',
            body: JSON.stringify(patch),
          });
          return r.ok
            ? { ok: true, action, via: 'github_rest', activeIdentity: connection.login, data: r.data }
            : { ok: false, action, via: 'github_rest', activeIdentity: connection.login, error: r.message };
        }
        case 'add_issue_comment': {
          const err = requireRepo();
          if (err) return err;
          const num = Number(args.issueNumber ?? args.number);
          const r = await this.restCall(token, `/repos/${encOwner}/${encRepo}/issues/${num}/comments`, {
            method: 'POST',
            body: JSON.stringify({ body: String(args.body ?? '') }),
          });
          return r.ok
            ? { ok: true, action, via: 'github_rest', activeIdentity: connection.login, data: r.data }
            : { ok: false, action, via: 'github_rest', activeIdentity: connection.login, error: r.message };
        }
        case 'add_issue_reaction': {
          const err = requireRepo();
          if (err) return err;
          const num = Number(args.issueNumber ?? args.number);
          const content = String(args.reaction ?? '+1');
          const r = await this.restCall(token, `/repos/${encOwner}/${encRepo}/issues/${num}/reactions`, {
            method: 'POST',
            body: JSON.stringify({ content }),
          });
          return r.ok
            ? { ok: true, action, via: 'github_rest', activeIdentity: connection.login, data: r.data }
            : { ok: false, action, via: 'github_rest', activeIdentity: connection.login, error: r.message };
        }
        case 'list_labels': {
          const err = requireRepo();
          if (err) return err;
          const r = await this.restCall(token, `/repos/${encOwner}/${encRepo}/labels?per_page=50`);
          return r.ok
            ? { ok: true, action, via: 'github_rest', activeIdentity: connection.login, data: r.data }
            : { ok: false, action, via: 'github_rest', activeIdentity: connection.login, error: r.message };
        }
        case 'list_milestones': {
          const err = requireRepo();
          if (err) return err;
          const r = await this.restCall(token, `/repos/${encOwner}/${encRepo}/milestones?per_page=30`);
          return r.ok
            ? { ok: true, action, via: 'github_rest', activeIdentity: connection.login, data: r.data }
            : { ok: false, action, via: 'github_rest', activeIdentity: connection.login, error: r.message };
        }
        case 'list_pull_requests': {
          const err = requireRepo();
          if (err) return err;
          const state = args.state === 'closed' || args.state === 'all' ? args.state : 'open';
          const result = await this.githubService.listPullRequests(connection.id, options.currentAccountId, owner, repo, state);
          return { ok: true, action, via: 'github_rest', activeIdentity: connection.login, data: result.pullRequests };
        }
        case 'get_pull_request': {
          const err = requireRepo();
          if (err) return err;
          const num = Number(args.pullNumber ?? args.number);
          const r = await this.restCall(token, `/repos/${encOwner}/${encRepo}/pulls/${num}`);
          return r.ok
            ? { ok: true, action, via: 'github_rest', activeIdentity: connection.login, data: r.data }
            : { ok: false, action, via: 'github_rest', activeIdentity: connection.login, error: r.message };
        }
        case 'get_pull_request_files': {
          const err = requireRepo();
          if (err) return err;
          const num = Number(args.pullNumber ?? args.number);
          const r = await this.restCall(token, `/repos/${encOwner}/${encRepo}/pulls/${num}/files?per_page=50`);
          return r.ok
            ? { ok: true, action, via: 'github_rest', activeIdentity: connection.login, data: r.data }
            : { ok: false, action, via: 'github_rest', activeIdentity: connection.login, error: r.message };
        }
        case 'create_pull_request': {
          const err = requireRepo();
          if (err) return err;
          const result = await this.githubService.createPullRequest(connection.id, options.currentAccountId, owner, repo, {
            title: String(args.title ?? ''),
            body: typeof args.body === 'string' ? args.body : '',
            head: String(args.head ?? ''),
            base: String(args.base ?? 'main'),
            draft: Boolean(args.draft),
          });
          return { ok: true, action, via: 'github_rest', activeIdentity: connection.login, data: result.pullRequest };
        }
        case 'update_pull_request': {
          const err = requireRepo();
          if (err) return err;
          const num = Number(args.pullNumber ?? args.number);
          const patch: Record<string, unknown> = {};
          for (const key of ['title', 'body', 'state', 'base']) {
            if (args[key] !== undefined) patch[key] = args[key];
          }
          const r = await this.restCall(token, `/repos/${encOwner}/${encRepo}/pulls/${num}`, {
            method: 'PATCH',
            body: JSON.stringify(patch),
          });
          return r.ok
            ? { ok: true, action, via: 'github_rest', activeIdentity: connection.login, data: r.data }
            : { ok: false, action, via: 'github_rest', activeIdentity: connection.login, error: r.message };
        }
        case 'create_pull_request_review': {
          const err = requireRepo();
          if (err) return err;
          const num = Number(args.pullNumber ?? args.number);
          const event = ['APPROVE', 'REQUEST_CHANGES', 'COMMENT'].includes(String(args.event))
            ? String(args.event)
            : 'COMMENT';
          const r = await this.restCall(token, `/repos/${encOwner}/${encRepo}/pulls/${num}/reviews`, {
            method: 'POST',
            body: JSON.stringify({ body: String(args.body ?? ''), event }),
          });
          return r.ok
            ? { ok: true, action, via: 'github_rest', activeIdentity: connection.login, data: r.data }
            : { ok: false, action, via: 'github_rest', activeIdentity: connection.login, error: r.message };
        }
        case 'merge_pull_request': {
          const err = requireRepo();
          if (err) return err;
          const num = Number(args.pullNumber ?? args.number);
          const mergeMethod = ['merge', 'squash', 'rebase'].includes(String(args.mergeMethod))
            ? String(args.mergeMethod)
            : 'squash';
          const r = await this.restCall(token, `/repos/${encOwner}/${encRepo}/pulls/${num}/merge`, {
            method: 'PUT',
            body: JSON.stringify({
              merge_method: mergeMethod,
              ...(typeof args.commitTitle === 'string' ? { commit_title: args.commitTitle } : {}),
            }),
          });
          return r.ok
            ? { ok: true, action, via: 'github_rest', activeIdentity: connection.login, data: r.data }
            : { ok: false, action, via: 'github_rest', activeIdentity: connection.login, error: r.message };
        }
        case 'get_commit_checks': {
          const err = requireRepo();
          if (err) return err;
          const ref = encodeURIComponent(String(args.ref ?? 'HEAD'));
          const [checksRes, statusRes] = await Promise.all([
            this.restCall(token, `/repos/${encOwner}/${encRepo}/commits/${ref}/check-runs`),
            this.restCall(token, `/repos/${encOwner}/${encRepo}/commits/${ref}/status`),
          ]);
          return {
            ok: checksRes.ok || statusRes.ok,
            action,
            via: 'github_rest',
            activeIdentity: connection.login,
            data: {
              checkRuns: checksRes.ok ? checksRes.data : null,
              combinedStatus: statusRes.ok ? statusRes.data : null,
            },
            error: !checksRes.ok && !statusRes.ok ? checksRes.message : undefined,
          };
        }
        case 'list_workflow_runs': {
          const err = requireRepo();
          if (err) return err;
          const result = await this.githubService.listWorkflowRuns(connection.id, options.currentAccountId, owner, repo);
          return { ok: true, action, via: 'github_rest', activeIdentity: connection.login, data: result.runs };
        }
        case 'get_workflow_run_jobs': {
          const err = requireRepo();
          if (err) return err;
          const runId = Number(args.runId);
          const r = await this.restCall(token, `/repos/${encOwner}/${encRepo}/actions/runs/${runId}/jobs`);
          return r.ok
            ? { ok: true, action, via: 'github_rest', activeIdentity: connection.login, data: r.data }
            : { ok: false, action, via: 'github_rest', activeIdentity: connection.login, error: r.message };
        }
        case 'dispatch_workflow': {
          const err = requireRepo();
          if (err) return err;
          const workflowId = encodeURIComponent(String(args.workflowId ?? ''));
          const r = await this.restCall(token, `/repos/${encOwner}/${encRepo}/actions/workflows/${workflowId}/dispatches`, {
            method: 'POST',
            body: JSON.stringify({
              ref: String(args.ref ?? 'main'),
              inputs: (args.inputs as Record<string, unknown> | undefined) ?? {},
            }),
          });
          return r.ok
            ? { ok: true, action, via: 'github_rest', activeIdentity: connection.login, data: { dispatched: true } }
            : { ok: false, action, via: 'github_rest', activeIdentity: connection.login, error: r.message };
        }
        case 'rerun_failed_jobs': {
          const err = requireRepo();
          if (err) return err;
          const runId = Number(args.runId);
          const r = await this.restCall(token, `/repos/${encOwner}/${encRepo}/actions/runs/${runId}/rerun-failed-jobs`, {
            method: 'POST',
          });
          return r.ok
            ? { ok: true, action, via: 'github_rest', activeIdentity: connection.login, data: { rerunRequested: true } }
            : { ok: false, action, via: 'github_rest', activeIdentity: connection.login, error: r.message };
        }
        case 'list_code_scanning_alerts': {
          const err = requireRepo();
          if (err) return err;
          const r = await this.restCall(token, `/repos/${encOwner}/${encRepo}/code-scanning/alerts?per_page=30`);
          return r.ok
            ? { ok: true, action, via: 'github_rest', activeIdentity: connection.login, data: r.data }
            : { ok: false, action, via: 'github_rest', activeIdentity: connection.login, error: r.message, entitlementRequired: r.entitlementRequired };
        }
        case 'list_dependabot_alerts': {
          const err = requireRepo();
          if (err) return err;
          const r = await this.restCall(token, `/repos/${encOwner}/${encRepo}/dependabot/alerts?per_page=30`);
          return r.ok
            ? { ok: true, action, via: 'github_rest', activeIdentity: connection.login, data: r.data }
            : { ok: false, action, via: 'github_rest', activeIdentity: connection.login, error: r.message, entitlementRequired: r.entitlementRequired };
        }
        case 'list_secret_scanning_alerts': {
          const err = requireRepo();
          if (err) return err;
          const r = await this.restCall(token, `/repos/${encOwner}/${encRepo}/secret-scanning/alerts?per_page=30`);
          return r.ok
            ? { ok: true, action, via: 'github_rest', activeIdentity: connection.login, data: r.data }
            : { ok: false, action, via: 'github_rest', activeIdentity: connection.login, error: r.message, entitlementRequired: r.entitlementRequired };
        }
        case 'list_security_advisories': {
          const err = requireRepo();
          if (err) return err;
          const r = await this.restCall(token, `/repos/${encOwner}/${encRepo}/security-advisories?per_page=20`);
          return r.ok
            ? { ok: true, action, via: 'github_rest', activeIdentity: connection.login, data: r.data }
            : { ok: false, action, via: 'github_rest', activeIdentity: connection.login, error: r.message, entitlementRequired: r.entitlementRequired };
        }
        case 'list_rulesets': {
          const err = requireRepo();
          if (err) return err;
          const r = await this.restCall(token, `/repos/${encOwner}/${encRepo}/rulesets?per_page=25`);
          return r.ok
            ? { ok: true, action, via: 'github_rest', activeIdentity: connection.login, data: r.data }
            : { ok: false, action, via: 'github_rest', activeIdentity: connection.login, error: r.message, entitlementRequired: r.entitlementRequired };
        }
        case 'list_discussions': {
          const err = requireRepo();
          if (err) return err;
          const query = `
            query($owner: String!, $repo: String!) {
              repository(owner: $owner, name: $repo) {
                discussions(first: 20, orderBy: { field: UPDATED_AT, direction: DESC }) {
                  nodes { number title url createdAt updatedAt author { login } category { name } }
                }
              }
            }
          `;
          const r = await this.graphqlCall(token, query, { owner, repo });
          return r.ok
            ? { ok: true, action, via: 'github_graphql', activeIdentity: connection.login, data: r.data }
            : { ok: false, action, via: 'github_graphql', activeIdentity: connection.login, error: r.message };
        }
        case 'list_notifications': {
          const r = await this.restCall(token, '/notifications?per_page=30');
          return r.ok
            ? { ok: true, action, via: 'github_rest', activeIdentity: connection.login, data: r.data }
            : { ok: false, action, via: 'github_rest', activeIdentity: connection.login, error: r.message, entitlementRequired: r.entitlementRequired };
        }
        case 'list_orgs': {
          const r = await this.restCall(token, '/user/orgs?per_page=30');
          return r.ok
            ? { ok: true, action, via: 'github_rest', activeIdentity: connection.login, data: r.data }
            : { ok: false, action, via: 'github_rest', activeIdentity: connection.login, error: r.message };
        }
        case 'list_org_projects': {
          const login = String(args.org ?? args.login ?? connection.login).trim();
          const query = `
            query($login: String!) {
              repositoryOwner(login: $login) {
                ... on Organization { projectsV2(first: 20) { nodes { id number title url closed } } }
                ... on User { projectsV2(first: 20) { nodes { id number title url closed } } }
              }
            }
          `;
          const r = await this.graphqlCall(token, query, { login });
          return r.ok
            ? { ok: true, action, via: 'github_graphql', activeIdentity: connection.login, data: r.data }
            : { ok: false, action, via: 'github_graphql', activeIdentity: connection.login, error: r.message };
        }
        case 'list_gists': {
          const r = await this.restCall(token, '/gists?per_page=20');
          return r.ok
            ? { ok: true, action, via: 'github_rest', activeIdentity: connection.login, data: r.data }
            : { ok: false, action, via: 'github_rest', activeIdentity: connection.login, error: r.message };
        }
        default:
          return { ok: false, action, via: 'none', activeIdentity: connection.login, error: `Unsupported action "${action}".` };
      }
    } catch (err) {
      return {
        ok: false,
        action,
        via: 'github_rest',
        activeIdentity: connection.login,
        error: redactSecrets(err instanceof Error ? err.message : 'GitHub capability execution error.'),
      };
    }
  }
}
