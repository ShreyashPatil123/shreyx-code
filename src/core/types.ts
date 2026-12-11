import type { FreeClassification } from './freeFinder/types';

export type AgentRole =
  | 'orchestrator'
  | 'planner'
  | 'architect'
  | 'researcher'
  | 'developer'
  | 'debugger'
  | 'tester'
  | 'code_reviewer'
  | 'security_reviewer'
  | 'ui_reviewer';

export type ExecutionPhase =
  | 'idle'
  | 'understand'
  | 'gather_context'
  | 'plan'
  | 'execute'
  | 'observe'
  | 'evaluate'
  | 'correct'
  | 'verify'
  | 'awaiting_approval'
  | 'awaiting_input'
  | 'paused'
  | 'completed'
  | 'failed'
  | 'cancelled';

export type ProviderProtocol =
  | 'gemini'
  | 'openai-compatible'
  | 'anthropic-compatible'
  | 'ollama'
  | 'custom-http';

export type ProviderLocality = 'local' | 'cloud';

export type RoutingMode =
  | 'best-available'
  | 'cost-efficient'
  | 'free-only'
  | 'local-only'
  | 'cloud-only'
  | 'manual';

export interface ModelCapabilities {
  toolCalling: boolean;
  structuredOutput: boolean;
  streaming: boolean;
  vision: boolean;
  reasoning: boolean;
  parallelToolCalls: boolean;
  contextLength: number;
}

export interface ModelDefinition {
  id: string;
  providerId: string;
  modelId: string;
  displayName: string;
  capabilities: ModelCapabilities;
  costPer1kInputUsd?: number;
  costPer1kOutputUsd?: number;
  avgLatencyMs?: number;
  codingScore: number; // 1-100 capability calibration heuristic/benchmark
  toolReliability: number; // 1-100
  isManual: boolean;
  enabled: boolean;
  freeClassification?: FreeClassification;
  freeQuotaSummary?: string;
  verificationDate?: string;
  availabilityStatus?: 'available' | 'exhausted' | 'discontinued' | 'unverified' | 'requires_paid_plan';
}

export interface ProviderConfig {
  id: string;
  name: string;
  vendor: string;
  protocol: ProviderProtocol;
  locality: ProviderLocality;
  baseUrl: string;
  apiKeyEnvVar: string | null; // Env var name resolved strictly on the server
  enabled: boolean;
  lastTestedAt: string | null;
  lastStatus: 'untested' | 'healthy' | 'error' | 'missing_credential';
  lastError: string | null;
  lastLatencyMs: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface ProviderWithStatus extends ProviderConfig {
  credentialConfigured: boolean;
  maskedCredential?: string | null;
  models: ModelDefinition[];
}

export interface RoutingPolicy {
  mode: RoutingMode;
  allowFallback: boolean;
  maxCostPerSessionUsd: number | null;
  roleOverrides: Partial<Record<AgentRole, string>>; // AgentRole -> ModelDefinition.id
  manualModelId: string | null;
  freeOnlyEnforced?: boolean;
  maxRequestsPerHour?: number | null;
}

export interface RoutingDecision {
  selectedModel: ModelDefinition;
  provider: ProviderWithStatus;
  reason: string;
  mode: RoutingMode;
  role: AgentRole;
  fallbackChain: string[];
}

export const NO_PROJECT_WORKSPACE_ID = 'proj_no_project_scratchpad';

export function isNoProjectId(projectId: string | null | undefined): boolean {
  return projectId === NO_PROJECT_WORKSPACE_ID;
}

export type ProjectWorkspaceType =
  | 'local'
  | 'github'
  | 'multi_repo'
  | 'remote_ssh'
  | 'bridge'
  | 'cloud';

export type ProjectIconId =
  | 'folder'
  | 'code'
  | 'terminal'
  | 'cpu'
  | 'globe'
  | 'database'
  | 'layers'
  | 'box'
  | 'rocket'
  | 'shield'
  | 'sparkles'
  | 'git';

export interface ProjectFolder {
  id: string;
  name: string;
  path: string;
  role?: string;
  addedAt: string;
}

export interface ProjectSettings {
  customInstructions: string;
  preferredModelId: string | null;
  routingModeOverride: RoutingMode | null;
  defaultRunMode: 'autonomous' | 'plan_only' | null;
  defaultExecutionTarget: 'local' | 'worktree';
  buildCommand: string;
  testCommand: string;
  envVars: Record<string, string>;
  enabledMcpServerIds: string[] | null;
  enabledPluginIds: string[] | null;
  autoCheckpoint: boolean;
  devServerUrl: string;
  defaultShell: string;
}

export interface GitWorktreeInfo {
  path: string;
  branch: string;
  head: string;
  isMain: boolean;
  bare?: boolean;
  detached?: boolean;
}

export interface ProjectRecord {
  id: string;
  name: string;
  rootPath: string;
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
  workspaceType: ProjectWorkspaceType;
  secondaryFolders: ProjectFolder[];
  settings: ProjectSettings;
  lastOpenedAt: string | null;
  remoteUrl: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PlanStep {
  id: string;
  title: string;
  description: string;
  role: AgentRole;
  dependencies: string[];
  status: 'pending' | 'in_progress' | 'completed' | 'failed' | 'blocked';
  verificationNote?: string;
}

export interface TaskHandoff {
  originalObjective: string;
  currentPlan: PlanStep[];
  completedWork: string[];
  pendingWork: string[];
  decisionsMade: string[];
  filesModified: string[];
  testsExecuted: Array<{
    command: string;
    passed: boolean;
    summary: string;
    timestamp: string;
  }>;
  knownProblems: string[];
  nextRecommendedActions: string[];
  updatedAt: string;
}

export interface SessionRecord {
  id: string;
  projectId: string;
  title: string;
  status: ExecutionPhase;
  mode: 'autonomous' | 'plan_only';
  permissionMode: PermissionMode;
  activeModelId: string | null;
  routingMode: RoutingMode;
  iterationCount: number;
  maxIterations: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  estimatedCostUsd: number;
  handoff: TaskHandoff;
  archived: boolean;
  executionTarget: 'local' | 'worktree';
  worktreePath: string | null;
  worktreeBranch: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SessionMessage {
  id: string;
  sessionId: string;
  role: 'user' | 'assistant' | 'system' | 'tool';
  agentRole: AgentRole;
  phase: ExecutionPhase;
  content: string;
  toolName?: string;
  toolArgs?: Record<string, unknown>;
  toolResult?: string;
  toolSuccess?: boolean;
  durationMs?: number;
  modelUsed?: string;
  thoughtSummary?: string;
  thoughtDurationMs?: number;
  createdAt: string;
}

export type ApprovalStatus =
  | 'pending'
  | 'approved'
  | 'denied'
  | 'expired'
  | 'cancelled'
  | 'failed';

export type ApprovalScopeMode = 'once' | 'always_scoped';

export interface ApprovalRequest {
  id: string;
  sessionId: string;
  projectId: string;
  actionType: 'command' | 'file_delete' | 'git_write' | 'external_network' | 'secret_access';
  summary: string;
  details: Record<string, unknown>;
  riskLevel: 'medium' | 'high' | 'critical';
  status: ApprovalStatus;
  decisionReason?: string;
  createdAt: string;
  resolvedAt?: string;
}

export interface ScopedPermissionRecord {
  id: string;
  projectId: string;
  actionType: ApprovalRequest['actionType'];
  scopeKey: string;
  label: string;
  createdAt: string;
  expiresAt: string | null;
}

export type QuestionType =
  | 'single_select'
  | 'multi_select'
  | 'short_text'
  | 'long_text'
  | 'config'
  | 'preference';

export interface QuestionOption {
  id: string;
  label: string;
  description?: string;
  recommended?: boolean;
}

export interface ClarifyingQuestionItem {
  id: string;
  question: string;
  context?: string;
  questionType?: QuestionType;
  multiSelect?: boolean;
  options: QuestionOption[];
  allowCustom?: boolean;
  customPlaceholder?: string;
}

export interface QuestionAnswerItem {
  questionId: string;
  question: string;
  selectedOptionIds: string[];
  selectedLabels: string[];
  customText?: string;
}

export interface UserQuestionRequest {
  id: string;
  sessionId: string;
  projectId: string;
  title?: string;
  questions: ClarifyingQuestionItem[];
  status: 'pending' | 'answered' | 'skipped';
  answers?: QuestionAnswerItem[];
  createdAt: string;
  answeredAt?: string;
}

export type ArtifactType =
  | 'implementation_plan'
  | 'technical_proposal'
  | 'architecture_doc'
  | 'research_report'
  | 'system_design'
  | 'workflow_diagram'
  | 'data_flow_diagram'
  | 'database_design'
  | 'sequence_diagram'
  | 'ui_ux_proposal'
  | 'migration_plan'
  | 'testing_strategy'
  | 'security_review'
  | 'roadmap'
  | 'task_list'
  | 'change_review'
  | 'walkthrough'
  | 'final_report';

export type ArtifactStatus =
  | 'draft'
  | 'awaiting_review'
  | 'changes_requested'
  | 'approved'
  | 'in_progress'
  | 'completed'
  | 'superseded'
  | 'rejected';

export type ArtifactReviewAction =
  | 'approve'
  | 'request_changes'
  | 'reject'
  | 'proceed'
  | 'regenerate';

export interface ArtifactDiagram {
  id: string;
  title: string;
  kind: 'mermaid' | 'svg';
  source: string;
  caption?: string;
}

export interface ArtifactCitation {
  id: string;
  title: string;
  url: string;
  publisher?: string;
  publishedAt?: string;
  retrievedAt: string;
  excerpt?: string;
}

export interface ArtifactComment {
  id: string;
  artifactId: string;
  sectionId: string;
  sectionTitle: string;
  content: string;
  author: 'user' | 'agent';
  resolved: boolean;
  createdAt: string;
}

export interface ArtifactVersion {
  id: string;
  artifactId: string;
  version: number;
  title: string;
  summary: string;
  contentMarkdown: string;
  simpleExplanation: string;
  diagrams: ArtifactDiagram[];
  citations: ArtifactCitation[];
  changeNote: string;
  createdAt: string;
}

export interface ArtifactRecord {
  id: string;
  projectId: string;
  sessionId: string;
  taskId: string | null;
  type: ArtifactType;
  title: string;
  summary: string;
  contentMarkdown: string;
  simpleExplanation: string;
  diagrams: ArtifactDiagram[];
  citations: ArtifactCitation[];
  status: ArtifactStatus;
  version: number;
  exportedPath: string | null;
  comments: ArtifactComment[];
  createdAt: string;
  updatedAt: string;
}

export type ResearchProviderId =
  | 'direct_fetch'
  | 'duckduckgo_lite'
  | 'wikipedia'
  | 'github_public'
  | 'package_registry'
  | 'searxng'
  | 'tavily'
  | 'serpapi'
  | 'brave';

export interface ResearchProviderStatus {
  id: ResearchProviderId;
  name: string;
  tier: 'always_free' | 'self_hosted_free' | 'free_tier_api' | 'free_credit_card_required';
  configured: boolean;
  enabled: boolean;
  requiresApiKey: boolean;
  requiresCreditCard: boolean;
  monthlyLimit: number | null;
  usedThisMonth: number;
  exhausted: boolean;
  notes: string;
}

export interface ResearchSearchResult {
  title: string;
  url: string;
  snippet: string;
  publisher?: string;
  publishedAt?: string;
  providerId: ResearchProviderId;
}

export interface ResearchSettings {
  freeOnlyMode: boolean;
  allowPaidFallback: boolean;
  searxngBaseUrl: string;
  enabledProviders: Partial<Record<ResearchProviderId, boolean>>;
}

export interface SubagentActivityEntry {
  id: string;
  toolName: string;
  label: string;
  status: 'running' | 'completed' | 'failed';
  durationMs?: number;
  timestamp: string;
}

export interface SubagentCheckEntry {
  command: string;
  passed: boolean;
  summary: string;
}

export interface SubagentRun {
  id: string;
  sessionId: string;
  parentAgentId: string | null;
  role: AgentRole;
  title?: string;
  batchId?: string;
  task: string;
  modelId: string;
  allowedTools: string[];
  depth: number;
  status: 'queued' | 'running' | 'paused' | 'completed' | 'failed' | 'cancelled';
  outputSummary: string;
  artifactPath?: string;
  lockedFiles: string[];
  inputTokens: number;
  outputTokens: number;
  liveStep?: string;
  stepCount?: number;
  maxSteps?: number;
  durationMs?: number;
  changedFiles?: string[];
  checksRun?: SubagentCheckEntry[];
  recentActivities?: SubagentActivityEntry[];
  mergeSummary?: string;
  createdAt: string;
  updatedAt: string;
}

export interface AuditEvent {
  id: string;
  projectId: string | null;
  sessionId: string | null;
  category: 'tool' | 'approval' | 'provider' | 'git' | 'sandbox' | 'agent' | 'evaluation';
  action: string;
  outcome: 'allowed' | 'blocked' | 'approved' | 'denied' | 'success' | 'error';
  details: Record<string, unknown>;
  createdAt: string;
}

export interface EvaluationRun {
  id: string;
  suiteName: string;
  modelId: string;
  orchestrationConfig: string;
  totalTasks: number;
  passedTasks: number;
  passRate: number;
  avgLatencyMs: number;
  toolFailureCount: number;
  totalTokens: number;
  estimatedCostUsd: number;
  results: Array<{
    taskId: string;
    name: string;
    category: string;
    passed: boolean;
    durationMs: number;
    details: string;
  }>;
  createdAt: string;
}

export interface SandboxDisclosure {
  platform: string;
  isolationLevel: 'workspace-confined-process' | 'rootless-container';
  description: string;
  guarantees: string[];
  limitations: string[];
  commandPolicyReference?: Array<{
    tier: 'allow' | 'require_approval' | 'deny';
    title: string;
    summary: string;
    examples: string[];
  }>;
}

export type ExecutionEnvironment = 'local' | 'worktree' | 'cloud' | 'ssh';
export type PermissionMode = 'default' | 'auto' | 'turbo';
export type ReasoningEffort = 'auto' | 'low' | 'medium' | 'high';
export type ShreyXTheme = 'graphite' | 'midnight' | 'charcoal' | 'porcelain';

export interface ScheduledTaskRecord {
  id: string;
  projectId: string;
  name: string;
  prompt: string;
  cadence: 'hourly' | 'daily' | 'weekly' | 'once';
  cronLabel: string;
  environment: ExecutionEnvironment;
  role: AgentRole;
  enabled: boolean;
  lastRunAt: string | null;
  lastSessionId: string | null;
  createdAt: string;
  updatedAt: string;
}

