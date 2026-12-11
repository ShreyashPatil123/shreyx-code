import type {
  AgentRole,
  ApprovalRequest,
  ApprovalScopeMode,
  ArtifactComment,
  ArtifactRecord,
  ArtifactReviewAction,
  ArtifactVersion,
  AuditEvent,
  EvaluationRun,
  GitWorktreeInfo,
  ModelDefinition,
  PermissionMode,
  ProjectFolder,
  ProjectIconId,
  ProjectRecord,
  ProjectSettings,
  ProviderLocality,
  ProviderProtocol,
  ProviderWithStatus,
  QuestionAnswerItem,
  ReasoningEffort,
  ResearchProviderId,
  ResearchProviderStatus,
  ResearchSettings,
  RoutingDecision,
  RoutingMode,
  RoutingPolicy,
  SandboxDisclosure,
  ScheduledTaskRecord,
  ScopedPermissionRecord,
  SessionMessage,
  SessionRecord,
  SubagentRun,
  UserQuestionRequest,
} from '../core/types';
import type { EnrichedFreeProvider, FreeRegistrySnapshot } from '../core/freeFinder/types';
import type { LiveSessionSnapshot } from './ecosystemClient';

let unauthorizedHandler: ((message: string) => void) | null = null;

export function setApiUnauthorizedHandler(handler: ((message: string) => void) | null): void {
  unauthorizedHandler = handler;
}

export interface DebugLogClientEntry {
  id: string;
  timestamp: string;
  level: 'info' | 'warn' | 'error';
  source: 'server' | 'client' | 'agent' | 'manual';
  category: 'api' | 'agent' | 'test' | 'provider' | 'git' | 'project' | 'client' | 'manual' | 'system';
  message: string;
  details: Record<string, unknown> | string | null;
}

export interface DebugLogsResponse {
  entries: DebugLogClientEntry[];
  total: number;
  sizeBytes: number;
  relativePath: string;
}

export function reportClientDiagnostic(payload: {
  level?: 'info' | 'warn' | 'error';
  source?: 'client' | 'manual';
  category?: DebugLogClientEntry['category'];
  message: string;
  details?: Record<string, unknown> | string | null;
}): void {
  try {
    void fetch('/api/debug/logs', {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'ShreyX-Client',
      },
      body: JSON.stringify(payload),
    }).catch(() => undefined);
  } catch {
    // Best-effort client telemetry never disrupts user flow
  }
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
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
    const errCode = (data as { code?: string }).code;
    const message = (data as { error?: string }).error || `Request failed (HTTP ${res.status})`;
    if (res.status === 401 && errCode === 'AUTH_REQUIRED') {
      unauthorizedHandler?.(message);
    } else if (!url.startsWith('/api/debug/logs')) {
      reportClientDiagnostic({
        level: res.status >= 500 ? 'error' : 'warn',
        source: 'client',
        category: 'api',
        message: `Client request failed: ${init?.method ?? 'GET'} ${url} (HTTP ${res.status}): ${message}`,
        details: { url, method: init?.method ?? 'GET', status: res.status },
      });
    }
    const err = new Error(message) as Error & { status?: number; code?: string };
    err.status = res.status;
    err.code = errCode;
    throw err;
  }
  return data as T;
}

export interface HealthResponse {
  status: string;
  platform: string;
  version: string;
  sandbox: SandboxDisclosure;
  repoContext: {
    instructionFiles: Array<{ file: string; content: string }>;
    packageSummary: string | null;
    topLevelFiles: string[];
  } | null;
  ecosystem: {
    mcpSupport: string;
    acpSupport: string;
    bridgeAdapter: string;
  };
}

export interface WorkspaceFileEntry {
  name: string;
  path: string;
  type: 'directory' | 'file';
  size: number;
}

export interface GitRemoteClientEntry {
  name: string;
  url: string;
}

export interface GitBranchClientEntry {
  name: string;
  current: boolean;
  commit: string;
  subject: string;
  isAgentBranch: boolean;
}

export interface LocalSnapshotClientRecord {
  id: string;
  projectId: string;
  label: string;
  createdAt: string;
  gitBranch: string | null;
  gitRef: string | null;
  fileCount: number;
  totalBytes: number;
  kind: 'manual' | 'auto_safety' | 'checkpoint';
}

export interface GitBranchCompareClientResult {
  ok: boolean;
  baseRef: string;
  targetRef: string;
  commits: Array<{ hash: string; author: string; date: string; subject: string }>;
  stat: string;
  diff: string;
  error?: string;
}

export interface GitStatusClientSummary {
  isGitRepo: boolean;
  branch: string;
  clean: boolean;
  modified: string[];
  untracked: string[];
  staged: string[];
  remoteOrigin?: string | null;
  remotes?: GitRemoteClientEntry[];
  hasCommits?: boolean;
  hasCommitIdentity?: boolean;
  authorName?: string | null;
  authorEmail?: string | null;
  lastCommit?: { hash: string; author: string; date: string; subject: string } | null;
}

export interface WorkspaceGitResponse {
  status: GitStatusClientSummary;
  diff: string;
  log: Array<{ hash: string; author: string; date: string; subject: string }>;
  branches?: GitBranchClientEntry[];
  checkpoints?: LocalSnapshotClientRecord[];
}

export interface EnrichedProjectFolderClient extends ProjectFolder {
  exists: boolean;
  git: GitStatusClientSummary;
}

export interface EnrichedProjectClient extends ProjectRecord {
  exists: boolean;
  sessionCount: number;
  activeSessionCount: number;
  lastActivityAt: string;
  git: GitStatusClientSummary;
  worktrees: GitWorktreeInfo[];
  secondaryFolderStatuses: EnrichedProjectFolderClient[];
}

export interface DirectoryBrowseResponse {
  currentPath: string;
  parentPath: string | null;
  defaultProjectsDir: string;
  homeDir: string;
  entries: Array<{
    name: string;
    path: string;
    isGitRepo: boolean;
    hasPackageJson: boolean;
  }>;
}

export interface CreateProjectPayload {
  mode: 'new_folder' | 'existing_folder' | 'clone_github';
  name: string;
  description?: string;
  icon?: ProjectIconId;
  color?: string;
  category?: string;
  parentDir?: string;
  folderName?: string;
  initGit?: boolean;
  existingPath?: string;
  repoUrl?: string;
  cloneParentDir?: string;
  cloneFolderName?: string;
  secondaryFolders?: Array<{ name?: string; path: string; role?: string }>;
  settings?: Partial<ProjectSettings>;
  allowNetwork?: boolean;
  autoApproveSafeCommands?: boolean;
}

export interface SessionDetailResponse {
  session: SessionRecord;
  messages: SessionMessage[];
  totalMessages?: number;
  hasEarlierMessages?: boolean;
  approvals: ApprovalRequest[];
  questions?: UserQuestionRequest[];
  artifacts?: ArtifactRecord[];
  subagents: SubagentRun[];
  backups: Array<{ relativePath: string; timestamp: string }>;
  running: boolean;
  liveSnapshot?: LiveSessionSnapshot;
}

export interface FreeFinderRegistryResponse {
  snapshot: FreeRegistrySnapshot;
  providers: EnrichedFreeProvider[];
  policy: RoutingPolicy;
  stats: {
    totalProviders: number;
    connectedFreeProviders: number;
    recurringFreeModels: number;
    trialModels: number;
    unverifiedProviders: number;
    requestsLast24h: number;
  };
}

export interface FreeFinderConnectResponse {
  ok: boolean;
  provider: EnrichedFreeProvider;
  registeredModelsCount: number;
  latencyMs: number;
  inferenceVerified: boolean;
  planQuotaInfo: string | null;
  error?: string;
}

export const api = {
  getHealth: () => requestJson<HealthResponse>('/api/health'),

  browseDirectory: (dirPath?: string) =>
    requestJson<DirectoryBrowseResponse>(
      dirPath ? `/api/fs/browse?path=${encodeURIComponent(dirPath)}` : '/api/fs/browse'
    ),
  getDefaultProjectsDir: () => requestJson<{ defaultProjectsDir: string }>('/api/settings/projects-dir'),
  setDefaultProjectsDir: (defaultProjectsDir: string) =>
    requestJson<{ defaultProjectsDir: string }>('/api/settings/projects-dir', {
      method: 'PATCH',
      body: JSON.stringify({ defaultProjectsDir }),
    }),

  listProjects: () =>
    requestJson<{ projects: EnrichedProjectClient[]; defaultProjectsDir: string }>('/api/projects'),
  getProject: (projectId: string) =>
    requestJson<{ project: EnrichedProjectClient; detectedInstructionFiles: string[] }>(
      `/api/projects/${encodeURIComponent(projectId)}`
    ),
  createProject: (body: CreateProjectPayload | { name: string; rootPath: string; description?: string }) =>
    requestJson<{ project: EnrichedProjectClient }>('/api/projects', { method: 'POST', body: JSON.stringify(body) }),
  updateProject: (
    projectId: string,
    patch: Partial<{
      name: string;
      description: string;
      defaultBranch: string;
      allowNetwork: boolean;
      autoApproveReadTools: boolean;
      autoApproveSafeCommands: boolean;
      icon: ProjectIconId;
      color: string;
      category: string;
      pinned: boolean;
      favorite: boolean;
      settings: Partial<ProjectSettings>;
    }>
  ) =>
    requestJson<{ project: EnrichedProjectClient }>(`/api/projects/${encodeURIComponent(projectId)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  markProjectOpened: (projectId: string) =>
    requestJson<{ project: EnrichedProjectClient }>(`/api/projects/${encodeURIComponent(projectId)}/open`, {
      method: 'POST',
    }),
  deleteProject: (projectId: string, options?: { deleteFiles?: boolean; confirmName?: string }) =>
    requestJson<{ ok: boolean; deletedFiles: boolean; message: string }>(
      `/api/projects/${encodeURIComponent(projectId)}`,
      {
        method: 'DELETE',
        body: JSON.stringify(options ?? {}),
      }
    ),
  attachProjectFolder: (projectId: string, body: { path: string; name?: string; role?: string }) =>
    requestJson<{ project: EnrichedProjectClient }>(`/api/projects/${encodeURIComponent(projectId)}/folders`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  detachProjectFolder: (projectId: string, folderId: string) =>
    requestJson<{ project: EnrichedProjectClient }>(
      `/api/projects/${encodeURIComponent(projectId)}/folders/${encodeURIComponent(folderId)}`,
      { method: 'DELETE' }
    ),
  getProjectGit: (projectId: string) =>
    requestJson<
      WorkspaceGitResponse & {
        worktrees: GitWorktreeInfo[];
        secondaryGit: Array<{ folderId: string; name: string; path: string; git: GitStatusClientSummary }>;
      }
    >(`/api/projects/${encodeURIComponent(projectId)}/git`),
  initProjectGit: (projectId: string) =>
    requestJson<{ ok: boolean; initialized?: boolean; message: string; project: EnrichedProjectClient }>(
      `/api/projects/${encodeURIComponent(projectId)}/git/init`,
      { method: 'POST' }
    ),
  stageProjectFiles: (projectId: string, paths?: string[]) =>
    requestJson<{ ok: boolean; message: string; status: GitStatusClientSummary; diff: string }>(
      `/api/projects/${encodeURIComponent(projectId)}/git/stage`,
      { method: 'POST', body: JSON.stringify({ paths }) }
    ),
  unstageProjectFiles: (projectId: string, paths?: string[]) =>
    requestJson<{ ok: boolean; message: string; status: GitStatusClientSummary; diff: string }>(
      `/api/projects/${encodeURIComponent(projectId)}/git/unstage`,
      { method: 'POST', body: JSON.stringify({ paths }) }
    ),
  commitProjectChanges: (
    projectId: string,
    body: {
      message: string;
      stageAll?: boolean;
      authorName?: string;
      authorEmail?: string;
      saveRepoLocalIdentity?: boolean;
    }
  ) =>
    requestJson<{
      ok: boolean;
      hash?: string;
      message: string;
      needsIdentity?: boolean;
      status: GitStatusClientSummary;
      diff: string;
      log: Array<{ hash: string; author: string; date: string; subject: string }>;
      branches: GitBranchClientEntry[];
    }>(`/api/projects/${encodeURIComponent(projectId)}/git/commit`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  createProjectBranch: (
    projectId: string,
    body: { name?: string; checkout?: boolean; agentBranch?: boolean; taskSlug?: string }
  ) =>
    requestJson<{
      ok: boolean;
      branch?: string;
      message: string;
      status: GitStatusClientSummary;
      branches: GitBranchClientEntry[];
    }>(`/api/projects/${encodeURIComponent(projectId)}/git/branches`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  switchProjectBranch: (projectId: string, branch: string) =>
    requestJson<{
      ok: boolean;
      branch?: string;
      message: string;
      status: GitStatusClientSummary;
      diff: string;
      log: Array<{ hash: string; author: string; date: string; subject: string }>;
      branches: GitBranchClientEntry[];
    }>(`/api/projects/${encodeURIComponent(projectId)}/git/checkout`, {
      method: 'POST',
      body: JSON.stringify({ branch }),
    }),
  compareProjectBranches: (projectId: string, base: string, target: string) =>
    requestJson<GitBranchCompareClientResult>(
      `/api/projects/${encodeURIComponent(projectId)}/git/compare?base=${encodeURIComponent(base)}&target=${encodeURIComponent(target)}`
    ),
  revertProjectFile: (projectId: string, filePath: string) =>
    requestJson<{
      ok: boolean;
      message: string;
      backupSnapshotId: string | null;
      status: GitStatusClientSummary;
      diff: string;
      checkpoints: LocalSnapshotClientRecord[];
    }>(`/api/projects/${encodeURIComponent(projectId)}/git/revert`, {
      method: 'POST',
      body: JSON.stringify({ path: filePath }),
    }),
  createProjectCheckpoint: (projectId: string, label: string) =>
    requestJson<{
      ok: boolean;
      snapshot: LocalSnapshotClientRecord;
      gitCheckpoint: { ok: boolean; ref: string; message: string };
      checkpoints: LocalSnapshotClientRecord[];
      message: string;
    }>(`/api/projects/${encodeURIComponent(projectId)}/git/checkpoints`, {
      method: 'POST',
      body: JSON.stringify({ label }),
    }),
  restoreProjectCheckpoint: (projectId: string, snapshotId: string) =>
    requestJson<{
      ok: boolean;
      restoredFiles: number;
      safetySnapshotId: string;
      message: string;
      status: GitStatusClientSummary;
      diff: string;
      checkpoints: LocalSnapshotClientRecord[];
    }>(
      `/api/projects/${encodeURIComponent(projectId)}/git/checkpoints/${encodeURIComponent(snapshotId)}/restore`,
      { method: 'POST' }
    ),
  createProjectWorktree: (projectId: string, branchSlug: string) =>
    requestJson<{ ok: boolean; path?: string; branch?: string; worktrees: GitWorktreeInfo[] }>(
      `/api/projects/${encodeURIComponent(projectId)}/worktrees`,
      { method: 'POST', body: JSON.stringify({ branchSlug }) }
    ),
  removeProjectWorktree: (projectId: string, worktreePath: string, force = false) =>
    requestJson<{ ok: boolean; message: string; worktrees: GitWorktreeInfo[] }>(
      `/api/projects/${encodeURIComponent(projectId)}/worktrees`,
      { method: 'DELETE', body: JSON.stringify({ worktreePath, force }) }
    ),
  updateProjectPolicy: (
    projectId: string,
    patch: { allowNetwork?: boolean; autoApproveReadTools?: boolean; autoApproveSafeCommands?: boolean }
  ) =>
    requestJson<{ project: EnrichedProjectClient }>(`/api/projects/${encodeURIComponent(projectId)}/policy`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  listWorkspaceFiles: (projectId: string, dir = '.', sessionId?: string) =>
    requestJson<{ directory: string; entries: WorkspaceFileEntry[] }>(
      `/api/workspace/files?projectId=${encodeURIComponent(projectId)}&dir=${encodeURIComponent(dir)}${
        sessionId ? `&sessionId=${encodeURIComponent(sessionId)}` : ''
      }`
    ),
  readWorkspaceFile: (projectId: string, relPath: string, sessionId?: string) =>
    requestJson<{ path: string; size: number; content: string }>(
      `/api/workspace/file?projectId=${encodeURIComponent(projectId)}&path=${encodeURIComponent(relPath)}${
        sessionId ? `&sessionId=${encodeURIComponent(sessionId)}` : ''
      }`
    ),
  writeWorkspaceFile: (projectId: string, relPath: string, content: string, sessionId?: string) =>
    requestJson<{ ok: boolean; path: string; size: number }>('/api/workspace/file', {
      method: 'PUT',
      body: JSON.stringify({ projectId, sessionId, path: relPath, content }),
    }),
  getWorkspaceGit: (projectId: string, sessionId?: string, opts?: { includeDiff?: boolean }) =>
    requestJson<WorkspaceGitResponse>(
      `/api/workspace/git?projectId=${encodeURIComponent(projectId)}${
        sessionId ? `&sessionId=${encodeURIComponent(sessionId)}` : ''
      }${opts?.includeDiff === false ? '&includeDiff=false' : ''}`
    ),
  getWorkspaceFileDiff: (projectId: string, relPath: string, sessionId?: string) =>
    requestJson<{ path: string; diff: string }>(
      `/api/workspace/git/diff?projectId=${encodeURIComponent(projectId)}&path=${encodeURIComponent(relPath)}${
        sessionId ? `&sessionId=${encodeURIComponent(sessionId)}` : ''
      }`
    ),
  createCheckpoint: (projectId: string, label: string) =>
    requestJson<{ ok: boolean; ref: string; message: string }>('/api/workspace/checkpoint', {
      method: 'POST',
      body: JSON.stringify({ projectId, label }),
    }),
  runTerminalCommand: (projectId: string, sessionId: string, command: string) =>
    requestJson<{ ok: boolean; output: string; durationMs?: number; approvalRequired?: ApprovalRequest }>(
      '/api/workspace/terminal',
      { method: 'POST', body: JSON.stringify({ projectId, sessionId, command }) }
    ),
  rollbackFile: (projectId: string, sessionId: string, relativePath: string) =>
    requestJson<{ ok: boolean; message: string }>('/api/workspace/rollback', {
      method: 'POST',
      body: JSON.stringify({ projectId, sessionId, relativePath }),
    }),

  listProviders: () => requestJson<{ providers: ProviderWithStatus[] }>('/api/providers'),
  createProvider: (body: {
    name: string;
    vendor: string;
    protocol: ProviderProtocol;
    locality: ProviderLocality;
    baseUrl: string;
    apiKeyEnvVar: string | null;
    apiKey?: string;
    modelId?: string;
    autoTest?: boolean;
    enabled?: boolean;
  }) =>
    requestJson<{
      provider: ProviderWithStatus;
      testResult?: { ok: boolean; latencyMs: number; discoveredModels: unknown[]; error?: string } | null;
    }>('/api/providers', { method: 'POST', body: JSON.stringify(body) }),
  updateProvider: (id: string, patch: Record<string, unknown>) =>
    requestJson<{
      provider: ProviderWithStatus;
      testResult?: { ok: boolean; latencyMs: number; discoveredModels: unknown[]; error?: string } | null;
    }>(`/api/providers/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  deleteProvider: (id: string) =>
    requestJson<{ ok: boolean }>(`/api/providers/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  testProvider: (id: string) =>
    requestJson<{
      provider: ProviderWithStatus;
      result: { ok: boolean; latencyMs: number; discoveredModels: unknown[]; error?: string };
    }>(`/api/providers/${encodeURIComponent(id)}/test`, { method: 'POST' }),
  registerModel: (
    providerId: string,
    body: {
      modelId: string;
      displayName: string;
      contextLength: number;
      toolCalling: boolean;
      reasoning: boolean;
      vision: boolean;
      codingScore: number;
    }
  ) =>
    requestJson<{ model: ModelDefinition; provider: ProviderWithStatus }>(
      `/api/providers/${encodeURIComponent(providerId)}/models`,
      { method: 'POST', body: JSON.stringify(body) }
    ),
  deleteModel: (modelId: string) =>
    requestJson<{ ok: boolean }>(`/api/models/${encodeURIComponent(modelId)}`, { method: 'DELETE' }),

  getRoutingPolicy: () => requestJson<{ policy: RoutingPolicy }>('/api/router/policy'),
  updateRoutingPolicy: (patch: Partial<RoutingPolicy>) =>
    requestJson<{ policy: RoutingPolicy }>('/api/router/policy', { method: 'PATCH', body: JSON.stringify(patch) }),
  previewRoute: (body: { role: AgentRole; mode?: RoutingMode; requireToolCalling?: boolean }) =>
    requestJson<{ ok: boolean; decision?: RoutingDecision; error?: string }>('/api/router/preview', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  listSessions: (projectId?: string, includeArchived = true) =>
    requestJson<{ sessions: SessionRecord[] }>(
      projectId
        ? `/api/sessions?projectId=${encodeURIComponent(projectId)}&includeArchived=${includeArchived}`
        : `/api/sessions?includeArchived=${includeArchived}`
    ),
  createSession: (body: {
    projectId?: string;
    noProject?: boolean;
    title: string;
    mode?: 'autonomous' | 'plan_only';
    permissionMode?: PermissionMode;
    routingMode?: RoutingMode;
    executionTarget?: 'local' | 'worktree';
  }) => requestJson<{ session: SessionRecord }>('/api/sessions', { method: 'POST', body: JSON.stringify(body) }),
  getSession: (id: string, opts?: { messageLimit?: number | 'all' }) =>
    requestJson<SessionDetailResponse>(
      `/api/sessions/${encodeURIComponent(id)}${
        opts?.messageLimit !== undefined ? `?messageLimit=${encodeURIComponent(String(opts.messageLimit))}` : ''
      }`
    ),
  updateSession: (id: string, patch: Record<string, unknown>) =>
    requestJson<{ session: SessionRecord }>(`/api/sessions/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  attachSessionProject: (id: string, projectId: string) =>
    requestJson<{ session: SessionRecord; project: EnrichedProjectClient }>(
      `/api/sessions/${encodeURIComponent(id)}/project`,
      {
        method: 'PATCH',
        body: JSON.stringify({ projectId }),
      }
    ),
  deleteSession: (id: string) =>
    requestJson<{ ok: boolean }>(`/api/sessions/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  runSessionTurn: (
    sessionId: string,
    body: {
      prompt?: string;
      mode: 'autonomous' | 'plan_only';
      permissionMode?: PermissionMode;
      role?: AgentRole;
      modelOverrideId?: string | null;
      reasoningEffort?: ReasoningEffort;
      resumeFromCheckpoint?: boolean;
    }
  ) =>
    requestJson<{ ok: boolean; status: string }>(`/api/sessions/${encodeURIComponent(sessionId)}/run`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  pauseSession: (id: string) => requestJson<{ ok: boolean }>(`/api/sessions/${encodeURIComponent(id)}/pause`, { method: 'POST' }),
  resumeSession: (id: string) =>
    requestJson<{ ok: boolean }>(`/api/sessions/${encodeURIComponent(id)}/resume`, { method: 'POST' }),
  cancelSession: (id: string) =>
    requestJson<{ ok: boolean }>(`/api/sessions/${encodeURIComponent(id)}/cancel`, { method: 'POST' }),
  redirectSession: (id: string, instruction: string) =>
    requestJson<{ ok: boolean }>(`/api/sessions/${encodeURIComponent(id)}/redirect`, {
      method: 'POST',
      body: JSON.stringify({ instruction }),
    }),

  spawnSubagent: (sessionId: string, body: { role: AgentRole; task: string; targetFiles?: string[] }) =>
    requestJson<{ subagent: SubagentRun }>(`/api/sessions/${encodeURIComponent(sessionId)}/subagents`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  cancelSubagent: (id: string) =>
    requestJson<{ ok: boolean }>(`/api/subagents/${encodeURIComponent(id)}/cancel`, { method: 'POST' }),
  retrySubagent: (id: string) =>
    requestJson<{ subagent: SubagentRun }>(`/api/subagents/${encodeURIComponent(id)}/retry`, { method: 'POST' }),

  listApprovals: (sessionId?: string) =>
    requestJson<{ approvals: ApprovalRequest[] }>(
      sessionId ? `/api/approvals?sessionId=${encodeURIComponent(sessionId)}` : '/api/approvals'
    ),
  resolveApproval: (
    id: string,
    decision: 'approved' | 'denied',
    reason?: string,
    options?: { autoResume?: boolean; scopeMode?: ApprovalScopeMode }
  ) =>
    requestJson<{
      ok: boolean;
      message: string;
      toolOutput?: string;
      toolOk?: boolean;
      command?: string;
      resumed?: boolean;
      scopedPermissionSaved?: boolean;
    }>(`/api/approvals/${encodeURIComponent(id)}/resolve`, {
      method: 'POST',
      body: JSON.stringify({
        decision,
        reason,
        autoResume: Boolean(options?.autoResume),
        scopeMode: options?.scopeMode,
      }),
    }),
  listScopedPermissions: (projectId?: string) =>
    requestJson<{ permissions: ScopedPermissionRecord[] }>(
      projectId
        ? `/api/permissions/scoped?projectId=${encodeURIComponent(projectId)}`
        : '/api/permissions/scoped'
    ),
  revokeScopedPermission: (id: string) =>
    requestJson<{ ok: boolean }>(`/api/permissions/scoped/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  // ---- Interactive Artifacts & Visual Proposals ----
  listArtifacts: (params?: { sessionId?: string; projectId?: string }) => {
    const qs = new URLSearchParams();
    if (params?.sessionId) qs.set('sessionId', params.sessionId);
    if (params?.projectId) qs.set('projectId', params.projectId);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return requestJson<{ artifacts: ArtifactRecord[] }>(`/api/artifacts${suffix}`);
  },
  getArtifact: (id: string) =>
    requestJson<{ artifact: ArtifactRecord; versions: ArtifactVersion[] }>(
      `/api/artifacts/${encodeURIComponent(id)}`
    ),
  listArtifactVersions: (id: string) =>
    requestJson<{ versions: ArtifactVersion[] }>(`/api/artifacts/${encodeURIComponent(id)}/versions`),
  addArtifactComment: (
    artifactId: string,
    body: { sectionId: string; sectionTitle: string; content: string }
  ) =>
    requestJson<{ comment: ArtifactComment; artifact: ArtifactRecord }>(
      `/api/artifacts/${encodeURIComponent(artifactId)}/comments`,
      { method: 'POST', body: JSON.stringify(body) }
    ),
  resolveArtifactComment: (artifactId: string, commentId: string, resolved: boolean) =>
    requestJson<{ ok: boolean; artifact: ArtifactRecord }>(
      `/api/artifacts/${encodeURIComponent(artifactId)}/comments/${encodeURIComponent(commentId)}`,
      { method: 'PATCH', body: JSON.stringify({ resolved }) }
    ),
  reviewArtifact: (artifactId: string, action: ArtifactReviewAction, feedback?: string) =>
    requestJson<{ ok: boolean; artifact: ArtifactRecord; message: string; resumed?: boolean }>(
      `/api/artifacts/${encodeURIComponent(artifactId)}/review`,
      { method: 'POST', body: JSON.stringify({ action, feedback }) }
    ),
  exportArtifact: (artifactId: string, relativePath: string) =>
    requestJson<{ ok: boolean; path: string; artifact: ArtifactRecord }>(
      `/api/artifacts/${encodeURIComponent(artifactId)}/export`,
      { method: 'POST', body: JSON.stringify({ relativePath }) }
    ),

  // ---- Free-First Secure Web Research ----
  getResearchStatus: () =>
    requestJson<{ settings: ResearchSettings; providers: ResearchProviderStatus[] }>('/api/research/status'),
  updateResearchSettings: (body: {
    freeOnlyMode?: boolean;
    allowPaidFallback?: boolean;
    searxngBaseUrl?: string;
    enabledProviders?: Partial<Record<ResearchProviderId, boolean>>;
    apiKeys?: Partial<Record<'tavily' | 'serpapi' | 'brave', string>>;
  }) =>
    requestJson<{ settings: ResearchSettings; providers: ResearchProviderStatus[] }>(
      '/api/research/settings',
      { method: 'POST', body: JSON.stringify(body) }
    ),
  answerQuestionRequest: (
    id: string,
    answers: QuestionAnswerItem[],
    options?: { skipped?: boolean; autoResume?: boolean }
  ) =>
    requestJson<{
      ok: boolean;
      message: string;
      resumed?: boolean;
      request?: UserQuestionRequest;
    }>(`/api/questions/${encodeURIComponent(id)}/answer`, {
      method: 'POST',
      body: JSON.stringify({
        answers,
        skipped: Boolean(options?.skipped),
        autoResume: options?.autoResume !== false,
      }),
    }),

  listAudit: (limit = 80) => requestJson<{ events: AuditEvent[] }>(`/api/audit?limit=${limit}`),
  listEvaluations: () => requestJson<{ evaluations: EvaluationRun[] }>('/api/evaluations'),
  runEvaluations: (orchestrationConfig?: string) =>
    requestJson<{ evaluation: EvaluationRun }>('/api/evaluations/run', {
      method: 'POST',
      body: JSON.stringify({ orchestrationConfig }),
    }),

  listSchedules: (projectId?: string) =>
    requestJson<{ schedules: ScheduledTaskRecord[] }>(
      projectId ? `/api/schedules?projectId=${encodeURIComponent(projectId)}` : '/api/schedules'
    ),
  createSchedule: (body: {
    projectId: string;
    name: string;
    prompt: string;
    cadence: ScheduledTaskRecord['cadence'];
    cronLabel?: string;
    environment?: ScheduledTaskRecord['environment'];
    role?: AgentRole;
  }) => requestJson<{ schedule: ScheduledTaskRecord }>('/api/schedules', { method: 'POST', body: JSON.stringify(body) }),
  updateSchedule: (id: string, patch: Partial<ScheduledTaskRecord>) =>
    requestJson<{ schedule: ScheduledTaskRecord }>(`/api/schedules/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  deleteSchedule: (id: string) =>
    requestJson<{ ok: boolean }>(`/api/schedules/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  runScheduleNow: (id: string) =>
    requestJson<{ ok: boolean; session: SessionRecord; schedule: ScheduledTaskRecord }>(
      `/api/schedules/${encodeURIComponent(id)}/run`,
      { method: 'POST' }
    ),

  // ---- Free Model Finder ----
  getFreeRegistry: () => requestJson<FreeFinderRegistryResponse>('/api/free-finder/registry'),
  scanFreeProviders: () =>
    requestJson<FreeFinderRegistryResponse>('/api/free-finder/scan', { method: 'POST' }),
  startFreeOAuth: (providerId: string) =>
    requestJson<{ authorizationUrl: string; state: string; callbackUrl: string; expiresAt: string }>(
      '/api/free-finder/oauth/start',
      { method: 'POST', body: JSON.stringify({ providerId }) }
    ),
  connectFreeProvider: (body: {
    providerId: string;
    apiKey?: string;
    accountId?: string;
    authMethod?: 'oauth_pkce' | 'api_key_provisioning' | 'browser_login_key' | 'manual_api_key';
    runInferenceCheck?: boolean;
  }) =>
    requestJson<FreeFinderConnectResponse>('/api/free-finder/connect', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  disconnectFreeProvider: (providerId: string) =>
    requestJson<{ ok: boolean; provider: EnrichedFreeProvider | null }>('/api/free-finder/disconnect', {
      method: 'POST',
      body: JSON.stringify({ providerId }),
    }),
  updateFreePolicy: (patch: { freeOnlyEnforced?: boolean; maxRequestsPerHour?: number | null; mode?: RoutingMode }) =>
    requestJson<{ policy: RoutingPolicy }>('/api/free-finder/policy', {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  // ---- Persistent Manual-Test & Diagnostic Logs ----
  getDebugLogs: (params?: { limit?: number; level?: string; category?: string }) => {
    const qs = new URLSearchParams();
    if (params?.limit) qs.set('limit', String(params.limit));
    if (params?.level && params.level !== 'all') qs.set('level', params.level);
    if (params?.category && params.category !== 'all') qs.set('category', params.category);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return requestJson<DebugLogsResponse>(`/api/debug/logs${suffix}`);
  },
  appendDebugLog: (body: {
    level?: 'info' | 'warn' | 'error';
    source?: 'client' | 'manual';
    category?: DebugLogClientEntry['category'];
    message: string;
    details?: Record<string, unknown> | string | null;
  }) =>
    requestJson<{ ok: boolean; entry: DebugLogClientEntry }>('/api/debug/logs', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  clearDebugLogs: () => requestJson<{ ok: boolean }>('/api/debug/logs', { method: 'DELETE' }),

  // ---- Interactive Agent-Browser (Manual + Auto) ----
  openBrowserUrl: (sessionId: string, url: string, viewport?: { width: number; height: number }) =>
    requestJson<{
      frame: {
        sessionId: string;
        alive: boolean;
        controlMode: 'manual' | 'auto';
        url: string;
        title: string;
        screenshotBase64: string | null;
        updatedAt: string;
        error?: string;
      };
    }>('/api/browser/open', { method: 'POST', body: JSON.stringify({ sessionId, url, viewport }) }),
  resizeBrowserViewport: (sessionId: string, width: number, height: number) =>
    requestJson<{
      frame: {
        sessionId: string;
        alive: boolean;
        controlMode: 'manual' | 'auto';
        url: string;
        title: string;
        screenshotBase64: string | null;
        updatedAt: string;
        error?: string;
      };
    }>('/api/browser/resize', { method: 'POST', body: JSON.stringify({ sessionId, width, height }) }),
  getBrowserFrame: (sessionId: string, refresh = false) =>
    requestJson<{
      frame: {
        sessionId: string;
        alive: boolean;
        controlMode: 'manual' | 'auto';
        url: string;
        title: string;
        screenshotBase64: string | null;
        updatedAt: string;
        error?: string;
      };
    }>(`/api/browser/frame?sessionId=${encodeURIComponent(sessionId)}${refresh ? '&refresh=1' : ''}`),
  interactBrowser: (body: {
    sessionId: string;
    action: 'click_xy' | 'scroll' | 'type' | 'press' | 'back' | 'reload';
    x?: number;
    y?: number;
    deltaY?: number;
    text?: string;
    key?: string;
  }) =>
    requestJson<{
      frame: {
        sessionId: string;
        alive: boolean;
        controlMode: 'manual' | 'auto';
        url: string;
        title: string;
        screenshotBase64: string | null;
        updatedAt: string;
        error?: string;
      };
    }>('/api/browser/interact', { method: 'POST', body: JSON.stringify(body) }),
  setBrowserControlMode: (sessionId: string, mode: 'manual' | 'auto') =>
    requestJson<{ ok: boolean; controlMode: 'manual' | 'auto' }>('/api/browser/mode', {
      method: 'POST',
      body: JSON.stringify({ sessionId, mode }),
    }),
  closeBrowserSession: (sessionId: string) =>
    requestJson<{ ok: boolean }>('/api/browser/close', { method: 'POST', body: JSON.stringify({ sessionId }) }),

  // ---- Built-In Offline Speech-to-Text ----
  transcribeAudio: (audioBase64: string) =>
    requestJson<{ text: string; modelId: string; durationMs: number }>('/api/stt/transcribe', {
      method: 'POST',
      body: JSON.stringify({ audioBase64 }),
    }),
};
