import type {
  AuthSessionRecord,
  AuthStateResponse,
  ShreyXAccount,
  VerificationChallengeResult,
} from '../core/auth/types';
import type {
  DeviceGitHubConnection,
  GitHubDeviceFlowStart,
  GitHubIssueSummary,
  GitHubOAuthConfigStatus,
  GitHubPostConnectSummary,
  GitHubPullRequestSummary,
  GitHubReleaseSummary,
  GitHubRepoSummary,
  GitHubWorkflowRunSummary,
} from '../core/github/types';
import type { GitHubMcpToolsetInfo } from '../core/github/githubMcpConfig';
import type { UnifiedConnectionHealthReport } from '../core/connections/types';
import type {
  InstalledMcpServer,
  McpAuthType,
  McpRegistryServerItem,
  McpScope,
  McpToolPermission,
  McpTransportType,
} from '../core/mcp/types';
import type {
  InstalledPluginRecord,
  PluginActivityLog,
  PluginCatalogItem,
  PluginCompatibilityReport,
  ShreyXPluginManifest,
} from '../core/plugins/types';
import type { AgentRole, ExecutionPhase } from '../core/types';

export type FileActivityOperation =
  | 'reading'
  | 'analyzing'
  | 'searching'
  | 'editing'
  | 'creating'
  | 'deleting'
  | 'formatting'
  | 'testing'
  | 'reviewing';

export interface LiveFileActivityEvent {
  id: string;
  fileName: string;
  relativePath: string;
  language: string;
  operation: FileActivityOperation;
  status: 'in_progress' | 'completed' | 'failed';
  agentRole: AgentRole;
  timestamp: string;
  durationMs?: number;
  diffAvailable?: boolean;
  summary?: string;
  content?: string;
}

export interface LiveProgressItem {
  id: string;
  stage: ExecutionPhase;
  summary: string;
  detail?: string;
  agentRole: AgentRole;
  modelName?: string;
  timestamp: string;
}

export interface LiveCommandProgressEvent {
  id: string;
  command: string;
  cwd: string;
  status: 'running' | 'waiting' | 'completed' | 'failed';
  phaseLabel: string;
  elapsedMs: number;
  outputTail: string;
  exitCode?: number | null;
  approvalId?: string | null;
  startedAt: string;
  updatedAt: string;
}

export interface BrowserPreviewEvent {
  sessionId: string;
  port: number | null;
  url: string;
  displayUrl: string;
  title: string;
  status: 'starting' | 'running' | 'stopped' | 'error';
  command?: string;
  cwd?: string;
  logs: string[];
  startedAt: string;
  error?: string;
}

export interface LiveSessionSnapshot {
  sessionId: string;
  running: boolean;
  phase: ExecutionPhase;
  progress: LiveProgressItem[];
  fileActivities: LiveFileActivityEvent[];
  activeCommand?: LiveCommandProgressEvent | null;
  browserPreview?: BrowserPreviewEvent | null;
  streamingAnswer: {
    active: boolean;
    text: string;
    modelUsed: string | null;
    streamed: boolean;
    aborted: boolean;
  };
  streamingThought?: {
    active: boolean;
    text: string;
    startedAt: string | null;
    durationMs: number | null;
    modelUsed: string | null;
  };
}

export interface DeviceSummaryResponse {
  device: {
    deviceId: string;
    deviceName: string;
    osPlatform: string;
    osArch: string;
    osRelease: string;
    osUserProfile: string;
    createdAt: string;
    credentialStorageBackend: string;
    scopeArchitecture: {
      accountScoped: string[];
      deviceScoped: string[];
      projectScoped: string[];
      sessionScoped: string[];
    };
  };
  counts: {
    githubConnections: number;
    mcpServers: number;
    mcpConnected: number;
    pluginsInstalled: number;
    pluginsEnabled: number;
    providersConfigured: number;
  };
  healthIssues: Array<{
    area: string;
    target: string;
    severity: 'warning' | 'error';
    message: string;
  }>;
}

export interface GitHubCapabilitiesSummaryResponse {
  connected: boolean;
  activeIdentity: string | null;
  scopes: string[];
  mcpServer: {
    id: string;
    status: InstalledMcpServer['status'];
    toolCount: number;
    enabledToolsets: string[];
    readOnly: boolean;
    lastError: string | null;
    remoteUrl: string | null;
  } | null;
  availableToolsets: GitHubMcpToolsetInfo[];
  restGraphqlAvailable: boolean;
  ghCli: { available: boolean; version: string | null };
  actions: Array<{
    action: string;
    domain: string;
    summary: string;
    readOnly: boolean;
    destructive: boolean;
    backing: string;
    entitlementNote?: string;
  }>;
}

export interface GitHubStatusResponse {
  osUserProfile: string;
  oauthConfig: GitHubOAuthConfigStatus;
  connections: DeviceGitHubConnection[];
  activeConnection: DeviceGitHubConnection | null;
  capabilities?: GitHubCapabilitiesSummaryResponse;
}

export interface GitHubRepoDetailsResponse {
  activeIdentity: string;
  branches: Array<{ name: string; protected: boolean; commitSha: string }>;
  pullRequests: GitHubPullRequestSummary[];
  issues: GitHubIssueSummary[];
  workflowRuns: GitHubWorkflowRunSummary[];
  releases: GitHubReleaseSummary[];
}

export interface McpRegistryResponse {
  servers: McpRegistryServerItem[];
  nextCursor: string | null;
  liveRegistryReachable: boolean;
  liveError: string | null;
  fetchedAt: string;
  categories: string[];
}

let ecoUnauthorizedHandler: ((message: string) => void) | null = null;

export function setEcosystemUnauthorizedHandler(handler: ((message: string) => void) | null): void {
  ecoUnauthorizedHandler = handler;
}

const PUBLIC_AUTH_ENDPOINTS = new Set([
  '/api/auth/state',
  '/api/auth/signin',
  '/api/auth/signup',
  '/api/auth/verify-email',
  '/api/auth/resend-verification',
  '/api/auth/otp/request',
  '/api/auth/otp/verify',
  '/api/auth/forgot-password',
  '/api/auth/reset-password',
  '/api/auth/refresh',
  '/api/auth/signout',
  '/api/auth/firebase',
  '/api/auth/google/start',
]);

async function ecoFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    credentials: 'include',
    ...init,
    headers: {
      'Content-Type': 'application/json',
      'X-Requested-With': 'ShreyX-Client',
      ...(init?.headers ?? {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const errObj = data as { error?: string; code?: string; requiresConfirmation?: boolean };
    const message = errObj.error || `Request failed (HTTP ${res.status})`;
    const pathname = url.split('?')[0];
    if (res.status === 401 && errObj.code === 'AUTH_REQUIRED' && !PUBLIC_AUTH_ENDPOINTS.has(pathname)) {
      ecoUnauthorizedHandler?.(message);
    }
    const err = new Error(message) as Error & {
      code?: string;
      requiresConfirmation?: boolean;
      status?: number;
    };
    err.code = errObj.code;
    err.requiresConfirmation = errObj.requiresConfirmation;
    err.status = res.status;
    throw err;
  }
  return data as T;
}

export const ecosystemApi = {
  // ---- Phase 1: ShreyX Account Authentication ----
  getAuthState: () => ecoFetch<AuthStateResponse>('/api/auth/state'),
  completeOnboarding: (body: {
    roleFocus?: 'software_engineering' | 'fullstack_systems' | 'devops_automation' | 'research_prototyping';
    defaultRunMode?: 'autonomous' | 'plan_only';
    preferredTheme?: 'graphite' | 'midnight' | 'charcoal' | 'porcelain';
    bio?: string;
  }) =>
    ecoFetch<{ ok: boolean; account: ShreyXAccount }>('/api/auth/onboarding', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  startGoogleOAuth: () =>
    ecoFetch<{ authorizeUrl: string; state: string; callbackUrl: string }>('/api/auth/google/start'),
  syncFirebaseSession: (body: {
    idToken: string;
    profile?: {
      displayName?: string;
      bio?: string;
      avatarColor?: string;
      onboardingCompleted?: boolean;
      roleFocus?: 'software_engineering' | 'fullstack_systems' | 'devops_automation' | 'research_prototyping';
      defaultRunMode?: 'autonomous' | 'plan_only';
      preferredTheme?: 'graphite' | 'midnight' | 'charcoal' | 'porcelain';
    };
  }) =>
    ecoFetch<{ account: ShreyXAccount; session: AuthSessionRecord; expiresAt: string }>('/api/auth/firebase', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  signUp: (body: { email: string; password: string; displayName: string }) =>
    ecoFetch<{ account: ShreyXAccount; verification: VerificationChallengeResult }>('/api/auth/signup', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  resendVerification: (email: string) =>
    ecoFetch<{ verification: VerificationChallengeResult }>('/api/auth/resend-verification', {
      method: 'POST',
      body: JSON.stringify({ email }),
    }),
  verifyEmail: (body: { email?: string; code?: string; token?: string; rememberMe?: boolean }) =>
    ecoFetch<{ account: ShreyXAccount; session: AuthSessionRecord; expiresAt: string }>('/api/auth/verify-email', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  signIn: (body: { email: string; password: string; rememberMe?: boolean }) =>
    ecoFetch<{ account: ShreyXAccount; session: AuthSessionRecord; expiresAt: string }>('/api/auth/signin', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  requestLoginOtp: (email: string) =>
    ecoFetch<{ verification: VerificationChallengeResult }>('/api/auth/otp/request', {
      method: 'POST',
      body: JSON.stringify({ email }),
    }),
  verifyLoginOtp: (body: { email: string; code: string; rememberMe?: boolean }) =>
    ecoFetch<{ account: ShreyXAccount; session: AuthSessionRecord; expiresAt: string }>('/api/auth/otp/verify', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  requestPasswordReset: (email: string) =>
    ecoFetch<{ verification: VerificationChallengeResult }>('/api/auth/forgot-password', {
      method: 'POST',
      body: JSON.stringify({ email }),
    }),
  resetPassword: (body: { email: string; code: string; newPassword: string }) =>
    ecoFetch<{ ok: boolean; message: string }>('/api/auth/reset-password', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  signOut: () =>
    ecoFetch<{ ok: boolean; deviceConnectionsPreserved: boolean }>('/api/auth/signout', { method: 'POST' }),
  updateProfile: (patch: { displayName?: string; bio?: string; avatarColor?: string }) =>
    ecoFetch<{ account: ShreyXAccount }>('/api/auth/profile', {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  changeEmail: (body: { newEmail: string; currentPassword: string }) =>
    ecoFetch<{ account: ShreyXAccount; verification: VerificationChallengeResult }>('/api/auth/change-email', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  changePassword: (body: { currentPassword: string; newPassword: string }) =>
    ecoFetch<{ ok: boolean; revokedOtherSessions: number }>('/api/auth/change-password', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  listAuthSessions: () => ecoFetch<{ sessions: AuthSessionRecord[] }>('/api/auth/sessions'),
  revokeAuthSession: (id: string) =>
    ecoFetch<{ ok: boolean }>(`/api/auth/sessions/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  revokeOtherAuthSessions: () =>
    ecoFetch<{ ok: boolean; revokedCount: number }>('/api/auth/sessions/revoke-others', { method: 'POST' }),
  deleteAccount: (payload: string | { currentPassword?: string; confirmPhrase?: string }) =>
    ecoFetch<{ ok: boolean; deviceConnectionsPreserved: boolean }>('/api/auth/account', {
      method: 'DELETE',
      body: JSON.stringify(
        typeof payload === 'string' ? { currentPassword: payload } : payload
      ),
    }),

  // ---- Phase 6: Device Manager & Non-Secret Backup ----
  getDeviceSummary: () => ecoFetch<DeviceSummaryResponse>('/api/device/summary'),
  renameDevice: (deviceName: string) =>
    ecoFetch<{ device: DeviceSummaryResponse['device'] }>('/api/device/name', {
      method: 'PATCH',
      body: JSON.stringify({ deviceName }),
    }),
  exportNonSecretBackup: () => ecoFetch<Record<string, unknown>>('/api/device/backup/export'),
  importNonSecretBackup: (payload: Record<string, unknown>) =>
    ecoFetch<{ ok: boolean; importedMcp: number }>('/api/device/backup/import', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  // ---- Unified Connection Manager ----
  getConnectionsOverview: (projectId?: string) =>
    ecoFetch<UnifiedConnectionHealthReport>(
      projectId ? `/api/connections/overview?projectId=${encodeURIComponent(projectId)}` : '/api/connections/overview'
    ),

  // ---- Phase 2: Device-Level GitHub ----
  getGitHubStatus: () => ecoFetch<GitHubStatusResponse>('/api/github/status'),
  getGitHubCapabilities: () => ecoFetch<GitHubCapabilitiesSummaryResponse>('/api/github/capabilities'),
  executeGitHubAction: (body: { action: string; params?: Record<string, unknown>; confirmedDestructive?: boolean }) =>
    ecoFetch<{
      ok: boolean;
      action: string;
      via: string;
      activeIdentity: string | null;
      requiresConfirmation?: boolean;
      entitlementRequired?: boolean;
      error?: string;
      data?: unknown;
    }>('/api/github/execute', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  updateGitHubMcpToolsets: (body: { toolsets: string[]; readOnly?: boolean }) =>
    ecoFetch<{ server: InstalledMcpServer }>('/api/github/mcp/toolsets', {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  connectGitHubToken: (body: { token: string; sharedAcrossAccounts?: boolean }) =>
    ecoFetch<GitHubPostConnectSummary>('/api/github/connect/token', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  startGitHubOAuth: (sharedAcrossAccounts = true, selectAccount = false) =>
    ecoFetch<
      | { mode: 'oauth'; flowId: string; authorizeUrl: string; state: string; redirectUri: string; codeChallenge: string }
      | { mode: 'manifest'; flowId: string; actionUrl: string; manifestJson: string; state: string; redirectUrl: string }
    >('/api/github/oauth/start', {
      method: 'POST',
      body: JSON.stringify({ sharedAcrossAccounts, selectAccount }),
    }),
  getGitHubOAuthStatus: (flowId: string) =>
    ecoFetch<{
      status: 'pending' | 'connected' | 'error';
      login?: string;
      discoveredRepoCount?: number;
      mcpStatus?: string;
      mcpToolCount?: number;
      error?: string;
    }>(`/api/github/oauth/status/${encodeURIComponent(flowId)}`),
  startGitHubDeviceFlow: (sharedAcrossAccounts = true) =>
    ecoFetch<GitHubDeviceFlowStart>('/api/github/device/start', {
      method: 'POST',
      body: JSON.stringify({ sharedAcrossAccounts }),
    }),
  pollGitHubDeviceFlow: (flowId: string) =>
    ecoFetch<
      | { status: 'pending' | 'slow_down' | 'expired'; message?: string }
      | ({ status: 'connected' } & GitHubPostConnectSummary)
    >('/api/github/device/poll', { method: 'POST', body: JSON.stringify({ flowId }) }),
  setActiveGitHubConnection: (id: string) =>
    ecoFetch<{ connection: DeviceGitHubConnection }>(`/api/github/connections/${encodeURIComponent(id)}/active`, {
      method: 'POST',
    }),
  updateGitHubSharing: (id: string, sharedAcrossAccounts: boolean) =>
    ecoFetch<{ connection: DeviceGitHubConnection }>(`/api/github/connections/${encodeURIComponent(id)}/sharing`, {
      method: 'PATCH',
      body: JSON.stringify({ sharedAcrossAccounts }),
    }),
  verifyGitHubHealth: (id: string) =>
    ecoFetch<{ connection: DeviceGitHubConnection }>(`/api/github/connections/${encodeURIComponent(id)}/health`, {
      method: 'POST',
    }),
  disconnectGitHub: (id: string) =>
    ecoFetch<{ ok: boolean }>(`/api/github/connections/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  listGitHubRepos: (search?: string) =>
    ecoFetch<{ activeIdentity: string; repos: GitHubRepoSummary[] }>(
      search ? `/api/github/repos?search=${encodeURIComponent(search)}` : '/api/github/repos'
    ),
  createGitHubRepo: (body: { name: string; description?: string; private?: boolean; autoInit?: boolean }) =>
    ecoFetch<{ activeIdentity: string; repo: GitHubRepoSummary }>('/api/github/repos', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  getGitHubRepoDetails: (owner: string, repo: string) =>
    ecoFetch<GitHubRepoDetailsResponse>(
      `/api/github/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/details`
    ),
  createGitHubPullRequest: (
    owner: string,
    repo: string,
    body: { title: string; head: string; base: string; body?: string; draft?: boolean }
  ) =>
    ecoFetch<{ activeIdentity: string; pullRequest: GitHubPullRequestSummary }>(
      `/api/github/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls`,
      { method: 'POST', body: JSON.stringify(body) }
    ),
  createGitHubIssue: (owner: string, repo: string, body: { title: string; body?: string; labels?: string[] }) =>
    ecoFetch<{ activeIdentity: string; issue: GitHubIssueSummary }>(
      `/api/github/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues`,
      { method: 'POST', body: JSON.stringify(body) }
    ),
  cloneGitHubRepo: (body: { fullName: string; targetParentDir?: string; folderName?: string; registerAsProject?: boolean }) =>
    ecoFetch<{ ok: boolean; clonedPath: string; activeIdentity: string; project?: unknown }>('/api/github/clone', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  pushGitHubWorkspace: (body: {
    projectId?: string;
    remote?: string;
    branch?: string;
    force?: boolean;
    confirmedDestructive?: boolean;
  }) =>
    ecoFetch<{ ok: boolean; output: string; activeIdentity: string; branch: string }>('/api/github/push', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  // ---- Phase 3: MCP Server Ecosystem ----
  browseMcpRegistry: (params?: {
    search?: string;
    category?: string;
    pricing?: string;
    cursor?: string;
    limit?: number;
    refresh?: boolean;
  }) => {
    const qs = new URLSearchParams();
    if (params?.search) qs.set('search', params.search);
    if (params?.category) qs.set('category', params.category);
    if (params?.pricing) qs.set('pricing', params.pricing);
    if (params?.cursor) qs.set('cursor', params.cursor);
    if (params?.limit) qs.set('limit', String(params.limit));
    if (params?.refresh) qs.set('refresh', '1');
    const query = qs.toString();
    return ecoFetch<McpRegistryResponse>(query ? `/api/mcp/registry?${query}` : '/api/mcp/registry');
  },
  connectMcpRegistryItem: (body: {
    item: McpRegistryServerItem;
    scope?: McpScope;
    projectId?: string | null;
    credential?: string;
    approveCommand?: boolean;
  }) =>
    ecoFetch<{
      ok: boolean;
      nextAction: 'none' | 'credential_required' | 'command_approval_required' | 'oauth_popup';
      message: string;
      server: InstalledMcpServer | null;
    }>('/api/mcp/connect-registry', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  listMcpServers: (projectId?: string) =>
    ecoFetch<{ servers: InstalledMcpServer[] }>(
      projectId ? `/api/mcp/servers?projectId=${encodeURIComponent(projectId)}` : '/api/mcp/servers'
    ),
  addMcpServer: (body: {
    name: string;
    registryName?: string | null;
    description?: string;
    version?: string;
    category?: string;
    publisher?: string;
    scope?: McpScope;
    projectId?: string | null;
    transport: McpTransportType;
    remoteUrl?: string | null;
    command?: string | null;
    args?: string[];
    envKeys?: string[];
    authType?: McpAuthType;
    authHeaderName?: string;
    pricingClass?: string;
    pricingNote?: string;
    credential?: string;
    commandApproved?: boolean;
    connectNow?: boolean;
    allowLocalhost?: boolean;
  }) =>
    ecoFetch<{ server: InstalledMcpServer }>('/api/mcp/servers', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  importMcpJson: (body: { json: string; scope?: McpScope; projectId?: string | null }) =>
    ecoFetch<{ servers: InstalledMcpServer[] }>('/api/mcp/servers/import-json', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  setMcpCredential: (id: string, credential: string) =>
    ecoFetch<{ server: InstalledMcpServer }>(`/api/mcp/servers/${encodeURIComponent(id)}/credential`, {
      method: 'POST',
      body: JSON.stringify({ credential }),
    }),
  connectMcpServer: (
    id: string,
    opts?: { approveCommand?: boolean; approveTools?: boolean; allowLocalhost?: boolean }
  ) =>
    ecoFetch<{ server: InstalledMcpServer }>(`/api/mcp/servers/${encodeURIComponent(id)}/connect`, {
      method: 'POST',
      body: JSON.stringify(opts ?? {}),
    }),
  disconnectMcpServer: (id: string) =>
    ecoFetch<{ server: InstalledMcpServer | null }>(`/api/mcp/servers/${encodeURIComponent(id)}/disconnect`, {
      method: 'POST',
    }),
  approveMcpIntegrity: (id: string) =>
    ecoFetch<{ server: InstalledMcpServer }>(`/api/mcp/servers/${encodeURIComponent(id)}/approve-integrity`, {
      method: 'POST',
    }),
  setMcpEnabled: (id: string, enabled: boolean) =>
    ecoFetch<{ server: InstalledMcpServer }>(`/api/mcp/servers/${encodeURIComponent(id)}/enabled`, {
      method: 'PATCH',
      body: JSON.stringify({ enabled }),
    }),
  setMcpToolPermission: (id: string, toolName: string, permission: McpToolPermission) =>
    ecoFetch<{ server: InstalledMcpServer }>(`/api/mcp/servers/${encodeURIComponent(id)}/permissions`, {
      method: 'PATCH',
      body: JSON.stringify({ toolName, permission }),
    }),
  callMcpTool: (id: string, toolName: string, args: Record<string, unknown>, confirmed = false) =>
    ecoFetch<{ ok: boolean; content: string; requiresApproval?: boolean }>(
      `/api/mcp/servers/${encodeURIComponent(id)}/call`,
      { method: 'POST', body: JSON.stringify({ toolName, arguments: args, confirmed }) }
    ),
  removeMcpServer: (id: string) =>
    ecoFetch<{ ok: boolean }>(`/api/mcp/servers/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  // ---- Phase 4: Plugin & Extension Marketplace ----
  listPluginCatalog: (params?: { search?: string; category?: string }) => {
    const qs = new URLSearchParams();
    if (params?.search) qs.set('search', params.search);
    if (params?.category) qs.set('category', params.category);
    const query = qs.toString();
    return ecoFetch<{ catalog: PluginCatalogItem[] }>(query ? `/api/plugins/catalog?${query}` : '/api/plugins/catalog');
  },
  listInstalledPlugins: () =>
    ecoFetch<{ installed: InstalledPluginRecord[]; logs: PluginActivityLog[] }>('/api/plugins/installed'),
  inspectPluginSource: (sourceType: 'local_path' | 'github_url' | 'manifest_json', value: string) =>
    ecoFetch<{ manifest: ShreyXPluginManifest; compatibility: PluginCompatibilityReport; installSource: string }>(
      '/api/plugins/inspect',
      { method: 'POST', body: JSON.stringify({ sourceType, value }) }
    ),
  installPlugin: (body: { manifest: ShreyXPluginManifest; installSource: string; permissionsApproved: boolean }) =>
    ecoFetch<{ plugin: InstalledPluginRecord }>('/api/plugins/install', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  setPluginEnabled: (id: string, enabled: boolean) =>
    ecoFetch<{ plugin: InstalledPluginRecord }>(`/api/plugins/installed/${encodeURIComponent(id)}/enabled`, {
      method: 'PATCH',
      body: JSON.stringify({ enabled }),
    }),
  setPluginHooksApproved: (id: string, approved: boolean) =>
    ecoFetch<{ plugin: InstalledPluginRecord }>(`/api/plugins/installed/${encodeURIComponent(id)}/hooks`, {
      method: 'PATCH',
      body: JSON.stringify({ approved }),
    }),
  rollbackPlugin: (id: string) =>
    ecoFetch<{ plugin: InstalledPluginRecord }>(`/api/plugins/installed/${encodeURIComponent(id)}/rollback`, {
      method: 'POST',
    }),
  uninstallPlugin: (id: string) =>
    ecoFetch<{ ok: boolean }>(`/api/plugins/installed/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  // ---- Managed In-App Browser Preview ----
  getSessionPreview: (sessionId: string) =>
    ecoFetch<{ preview: BrowserPreviewEvent | null }>(`/api/sessions/${encodeURIComponent(sessionId)}/preview`),
  stopSessionPreview: (sessionId: string) =>
    ecoFetch<{ ok: boolean; stopped: boolean }>(
      `/api/sessions/${encodeURIComponent(sessionId)}/preview/stop`,
      { method: 'POST' }
    ),
};
