import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { NO_PROJECT_WORKSPACE_ID } from './types';
import type {
  AgentRole,
  ApprovalRequest,
  ApprovalStatus,
  ArtifactCitation,
  ArtifactComment,
  ArtifactDiagram,
  ArtifactRecord,
  ArtifactStatus,
  ArtifactType,
  ArtifactVersion,
  AuditEvent,
  EvaluationRun,
  ExecutionPhase,
  ModelDefinition,
  PermissionMode,
  ProjectFolder,
  ProjectIconId,
  ProjectRecord,
  ProjectSettings,
  ProjectWorkspaceType,
  ProviderConfig,
  ProviderWithStatus,
  ResearchProviderId,
  RoutingMode,
  RoutingPolicy,
  ScheduledTaskRecord,
  ScopedPermissionRecord,
  SessionMessage,
  SessionRecord,
  ClarifyingQuestionItem,
  QuestionAnswerItem,
  SubagentActivityEntry,
  SubagentCheckEntry,
  SubagentRun,
  TaskHandoff,
  UserQuestionRequest,
} from './types';
import type { FreeClassification, FreeRegistrySnapshot, FreeUsageRecord } from './freeFinder/types';
import { inferDiscoveredModelProfile, isChatEligibleModelId } from './providers/modelClassification';

function nowIso(): string {
  return new Date().toISOString();
}

export function createDefaultProjectSettings(): ProjectSettings {
  return {
    customInstructions: '',
    preferredModelId: null,
    routingModeOverride: null,
    defaultRunMode: null,
    defaultExecutionTarget: 'local',
    buildCommand: '',
    testCommand: '',
    envVars: {},
    enabledMcpServerIds: null,
    enabledPluginIds: null,
    autoCheckpoint: false,
    devServerUrl: '',
    defaultShell: '',
  };
}

export function normalizeProjectSettings(raw?: Partial<ProjectSettings> | null): ProjectSettings {
  const defaults = createDefaultProjectSettings();
  if (!raw || typeof raw !== 'object') return defaults;
  return {
    customInstructions: typeof raw.customInstructions === 'string' ? raw.customInstructions : defaults.customInstructions,
    preferredModelId: typeof raw.preferredModelId === 'string' && raw.preferredModelId.trim() ? raw.preferredModelId.trim() : null,
    routingModeOverride: raw.routingModeOverride ?? null,
    defaultRunMode: raw.defaultRunMode === 'autonomous' || raw.defaultRunMode === 'plan_only' ? raw.defaultRunMode : null,
    defaultExecutionTarget: raw.defaultExecutionTarget === 'worktree' ? 'worktree' : 'local',
    buildCommand: typeof raw.buildCommand === 'string' ? raw.buildCommand : '',
    testCommand: typeof raw.testCommand === 'string' ? raw.testCommand : '',
    envVars: raw.envVars && typeof raw.envVars === 'object' ? { ...raw.envVars } : {},
    enabledMcpServerIds: Array.isArray(raw.enabledMcpServerIds) ? raw.enabledMcpServerIds.map(String) : null,
    enabledPluginIds: Array.isArray(raw.enabledPluginIds) ? raw.enabledPluginIds.map(String) : null,
    autoCheckpoint: Boolean(raw.autoCheckpoint),
    devServerUrl: typeof raw.devServerUrl === 'string' ? raw.devServerUrl : '',
    defaultShell: typeof raw.defaultShell === 'string' ? raw.defaultShell : '',
  };
}

export function createEmptyHandoff(objective = ''): TaskHandoff {
  return {
    originalObjective: objective,
    currentPlan: [],
    completedWork: [],
    pendingWork: [],
    decisionsMade: [],
    filesModified: [],
    testsExecuted: [],
    knownProblems: [],
    nextRecommendedActions: [],
    updatedAt: nowIso(),
  };
}

export class ShreyXDatabase {
  private db: DatabaseSync;
  private vaultChecker: ((providerId: string) => boolean) | null = null;

  constructor(dbPath?: string) {
    const targetPath = dbPath ?? path.resolve(process.cwd(), 'data', 'shreyx.db');
    if (targetPath !== ':memory:') {
      fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    }
    this.db = new DatabaseSync(targetPath);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.migrate();
    this.seedDefaults();
    this.recoverInterruptedSessions();
  }

  setVaultCredentialChecker(fn: (providerId: string) => boolean): void {
    this.vaultChecker = fn;
  }

  private recoverInterruptedSessions(): void {
    this.db
      .prepare(
        `UPDATE sessions
         SET status = 'paused', updated_at = ?
         WHERE status IN ('understand', 'gather_context', 'plan', 'execute', 'observe', 'evaluate', 'correct', 'verify')`
      )
      .run(nowIso());
    this.db
      .prepare(
        `UPDATE subagent_runs
         SET status = 'paused', updated_at = ?
         WHERE status = 'running'`
      )
      .run(nowIso());
  }

  getRawDb(): DatabaseSync {
    return this.db;
  }

  close(): void {
    this.db.close();
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS projects (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        root_path TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        default_branch TEXT NOT NULL DEFAULT 'main',
        allow_network INTEGER NOT NULL DEFAULT 0,
        auto_approve_read_tools INTEGER NOT NULL DEFAULT 1,
        auto_approve_safe_commands INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS providers (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        vendor TEXT NOT NULL,
        protocol TEXT NOT NULL,
        locality TEXT NOT NULL,
        base_url TEXT NOT NULL,
        api_key_env_var TEXT,
        enabled INTEGER NOT NULL DEFAULT 1,
        last_tested_at TEXT,
        last_status TEXT NOT NULL DEFAULT 'untested',
        last_error TEXT,
        last_latency_ms INTEGER,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS models (
        id TEXT PRIMARY KEY,
        provider_id TEXT NOT NULL REFERENCES providers(id) ON DELETE CASCADE,
        model_id TEXT NOT NULL,
        display_name TEXT NOT NULL,
        capabilities_json TEXT NOT NULL,
        cost_input_usd REAL,
        cost_output_usd REAL,
        avg_latency_ms INTEGER,
        coding_score INTEGER NOT NULL DEFAULT 75,
        tool_reliability INTEGER NOT NULL DEFAULT 75,
        is_manual INTEGER NOT NULL DEFAULT 0,
        enabled INTEGER NOT NULL DEFAULT 1
      );

      CREATE TABLE IF NOT EXISTS routing_policy (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        mode TEXT NOT NULL DEFAULT 'best-available',
        allow_fallback INTEGER NOT NULL DEFAULT 1,
        max_cost_usd REAL,
        role_overrides_json TEXT NOT NULL DEFAULT '{}',
        manual_model_id TEXT
      );

      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'idle',
        mode TEXT NOT NULL DEFAULT 'autonomous',
        active_model_id TEXT,
        routing_mode TEXT NOT NULL DEFAULT 'best-available',
        iteration_count INTEGER NOT NULL DEFAULT 0,
        max_iterations INTEGER NOT NULL DEFAULT 0,
        total_input_tokens INTEGER NOT NULL DEFAULT 0,
        total_output_tokens INTEGER NOT NULL DEFAULT 0,
        estimated_cost_usd REAL NOT NULL DEFAULT 0,
        handoff_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS session_messages (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        role TEXT NOT NULL,
        agent_role TEXT NOT NULL DEFAULT 'orchestrator',
        phase TEXT NOT NULL DEFAULT 'idle',
        content TEXT NOT NULL,
        tool_name TEXT,
        tool_args_json TEXT,
        tool_result TEXT,
        tool_success INTEGER,
        duration_ms INTEGER,
        model_used TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS approval_requests (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        action_type TEXT NOT NULL,
        summary TEXT NOT NULL,
        details_json TEXT NOT NULL,
        risk_level TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        decision_reason TEXT,
        created_at TEXT NOT NULL,
        resolved_at TEXT
      );

      CREATE TABLE IF NOT EXISTS user_question_requests (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        title TEXT,
        questions_json TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        answers_json TEXT,
        created_at TEXT NOT NULL,
        answered_at TEXT
      );

      CREATE TABLE IF NOT EXISTS subagent_runs (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        parent_agent_id TEXT,
        role TEXT NOT NULL,
        task TEXT NOT NULL,
        model_id TEXT NOT NULL,
        allowed_tools_json TEXT NOT NULL,
        depth INTEGER NOT NULL DEFAULT 1,
        status TEXT NOT NULL DEFAULT 'queued',
        output_summary TEXT NOT NULL DEFAULT '',
        artifact_path TEXT,
        locked_files_json TEXT NOT NULL DEFAULT '[]',
        input_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS audit_events (
        id TEXT PRIMARY KEY,
        project_id TEXT,
        session_id TEXT,
        category TEXT NOT NULL,
        action TEXT NOT NULL,
        outcome TEXT NOT NULL,
        details_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS evaluations (
        id TEXT PRIMARY KEY,
        suite_name TEXT NOT NULL,
        model_id TEXT NOT NULL,
        orchestration_config TEXT NOT NULL,
        total_tasks INTEGER NOT NULL,
        passed_tasks INTEGER NOT NULL,
        pass_rate REAL NOT NULL,
        avg_latency_ms INTEGER NOT NULL,
        tool_failure_count INTEGER NOT NULL,
        total_tokens INTEGER NOT NULL,
        estimated_cost_usd REAL NOT NULL,
        results_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS scheduled_tasks (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        prompt TEXT NOT NULL,
        cadence TEXT NOT NULL DEFAULT 'daily',
        cron_label TEXT NOT NULL DEFAULT 'Every day at 09:00',
        environment TEXT NOT NULL DEFAULT 'local',
        role TEXT NOT NULL DEFAULT 'orchestrator',
        enabled INTEGER NOT NULL DEFAULT 1,
        last_run_at TEXT,
        last_session_id TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS free_registry_cache (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        version INTEGER NOT NULL DEFAULT 1,
        snapshot_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS provider_quota_state (
        provider_id TEXT PRIMARY KEY,
        exhausted_until TEXT,
        exhausted_reason TEXT,
        plan_quota_info TEXT,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS free_usage_log (
        id TEXT PRIMARY KEY,
        provider_id TEXT NOT NULL,
        model_id TEXT NOT NULL,
        session_id TEXT,
        input_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0,
        estimated_cost_usd REAL NOT NULL DEFAULT 0,
        free_only_mode INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'ok',
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS app_settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS scoped_permissions (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        action_type TEXT NOT NULL,
        scope_key TEXT NOT NULL,
        label TEXT NOT NULL,
        created_at TEXT NOT NULL,
        expires_at TEXT,
        UNIQUE(project_id, action_type, scope_key)
      );

      CREATE TABLE IF NOT EXISTS artifacts (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        task_id TEXT,
        type TEXT NOT NULL,
        title TEXT NOT NULL,
        summary TEXT NOT NULL DEFAULT '',
        content_markdown TEXT NOT NULL,
        simple_explanation TEXT NOT NULL DEFAULT '',
        diagrams_json TEXT NOT NULL DEFAULT '[]',
        citations_json TEXT NOT NULL DEFAULT '[]',
        status TEXT NOT NULL DEFAULT 'awaiting_review',
        version INTEGER NOT NULL DEFAULT 1,
        exported_path TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS artifact_versions (
        id TEXT PRIMARY KEY,
        artifact_id TEXT NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE,
        version INTEGER NOT NULL,
        title TEXT NOT NULL,
        summary TEXT NOT NULL DEFAULT '',
        content_markdown TEXT NOT NULL,
        simple_explanation TEXT NOT NULL DEFAULT '',
        diagrams_json TEXT NOT NULL DEFAULT '[]',
        citations_json TEXT NOT NULL DEFAULT '[]',
        change_note TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS artifact_comments (
        id TEXT PRIMARY KEY,
        artifact_id TEXT NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE,
        section_id TEXT NOT NULL,
        section_title TEXT NOT NULL,
        content TEXT NOT NULL,
        author TEXT NOT NULL DEFAULT 'user',
        resolved INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS research_provider_usage (
        id TEXT PRIMARY KEY,
        provider_id TEXT NOT NULL,
        month_key TEXT NOT NULL,
        request_count INTEGER NOT NULL DEFAULT 0,
        last_used_at TEXT NOT NULL,
        UNIQUE(provider_id, month_key)
      );
    `);

    // Backwards-compatible column additions for existing databases (never destructive)
    const safeAddColumn = (table: string, colDef: string) => {
      try {
        this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${colDef}`);
      } catch {
        // Column already exists
      }
    };
    safeAddColumn('models', 'free_classification TEXT');
    safeAddColumn('models', 'free_quota_summary TEXT');
    safeAddColumn('models', 'verification_date TEXT');
    safeAddColumn('models', "availability_status TEXT DEFAULT 'available'");
    safeAddColumn('routing_policy', 'free_only_enforced INTEGER NOT NULL DEFAULT 0');
    safeAddColumn('routing_policy', 'max_requests_per_hour INTEGER');
    safeAddColumn('session_messages', 'thought_summary TEXT');
    safeAddColumn('session_messages', 'thought_duration_ms INTEGER');

    // Multi-project & multi-folder migrations (preserves existing projects like `applet` cleanly)
    safeAddColumn('projects', "icon TEXT NOT NULL DEFAULT 'folder'");
    safeAddColumn('projects', "color TEXT NOT NULL DEFAULT '#6366f1'");
    safeAddColumn('projects', "category TEXT NOT NULL DEFAULT ''");
    safeAddColumn('projects', 'pinned INTEGER NOT NULL DEFAULT 0');
    safeAddColumn('projects', 'favorite INTEGER NOT NULL DEFAULT 0');
    safeAddColumn('projects', "workspace_type TEXT NOT NULL DEFAULT 'local'");
    safeAddColumn('projects', "secondary_folders_json TEXT NOT NULL DEFAULT '[]'");
    safeAddColumn('projects', "settings_json TEXT NOT NULL DEFAULT '{}'");
    safeAddColumn('projects', 'last_opened_at TEXT');
    safeAddColumn('projects', 'remote_url TEXT');

    // Project-specific session & worktree migrations
    safeAddColumn('sessions', 'archived INTEGER NOT NULL DEFAULT 0');
    safeAddColumn('sessions', "execution_target TEXT NOT NULL DEFAULT 'local'");
    safeAddColumn('sessions', 'worktree_path TEXT');
    safeAddColumn('sessions', 'worktree_branch TEXT');
    safeAddColumn('sessions', "permission_mode TEXT NOT NULL DEFAULT 'auto'");

    // Subagent live telemetry & merge summary migrations
    safeAddColumn('subagent_runs', 'title TEXT');
    safeAddColumn('subagent_runs', 'batch_id TEXT');
    safeAddColumn('subagent_runs', 'live_step TEXT');
    safeAddColumn('subagent_runs', 'step_count INTEGER NOT NULL DEFAULT 0');
    safeAddColumn('subagent_runs', 'max_steps INTEGER NOT NULL DEFAULT 20');
    safeAddColumn('subagent_runs', 'duration_ms INTEGER');
    safeAddColumn('subagent_runs', "changed_files_json TEXT NOT NULL DEFAULT '[]'");
    safeAddColumn('subagent_runs', "checks_run_json TEXT NOT NULL DEFAULT '[]'");
    safeAddColumn('subagent_runs', "recent_activities_json TEXT NOT NULL DEFAULT '[]'");
    safeAddColumn('subagent_runs', 'merge_summary TEXT');

    // Remove the old hardcoded 12-step default cap so existing sessions also run continuously until completion
    try {
      this.db.exec('UPDATE sessions SET max_iterations = 0 WHERE max_iterations = 12');
    } catch {
      // ignore if table empty or locked
    }
  }

  private seedDefaults(): void {
    const ts = nowIso();

    // Ensure routing policy singleton exists
    this.db
      .prepare(
        `INSERT OR IGNORE INTO routing_policy (id, mode, allow_fallback, max_cost_usd, role_overrides_json, manual_model_id)
         VALUES (1, 'best-available', 1, 2.0, '{}', NULL)`
      )
      .run();

    // Do NOT auto-seed process.cwd() ("applet") as a workspace project.
    // Clean up any legacy unused auto-seeded proj_workspace_default that has zero sessions.
    try {
      const autoSeeded = this.db
        .prepare('SELECT id FROM projects WHERE id = ?')
        .get('proj_workspace_default') as { id: string } | undefined;
      if (autoSeeded) {
        const sessCount = this.db
          .prepare('SELECT COUNT(*) as c FROM sessions WHERE project_id = ?')
          .get('proj_workspace_default') as { c: number };
        if (sessCount.c === 0) {
          this.db.prepare('DELETE FROM projects WHERE id = ?').run('proj_workspace_default');
        }
      }
    } catch {
      // ignore cleanup error on minimal legacy schemas
    }

    this._seedDefaultProvidersIfEmpty();

    // Clean up legacy auto-discovered non-chat models (e.g. extraction/PII/CLIP/safety NIMs)
    // and upgrade flat placeholder scores (80/84) to inferred capability scores so routing & failover stay healthy.
    this.healDiscoveredModels();
  }

  private healDiscoveredModels(): void {
    try {
      const rows = this.db
        .prepare(
          `SELECT id, model_id, coding_score, tool_reliability, capabilities_json, is_manual, enabled
           FROM models
           WHERE is_manual = 0`
        )
        .all() as Array<{
        id: string;
        model_id: string;
        coding_score: number;
        tool_reliability: number;
        capabilities_json: string;
        is_manual: number;
        enabled: number;
      }>;

      const disableStmt = this.db.prepare('UPDATE models SET enabled = 0 WHERE id = ?');
      const clearActiveStmt = this.db.prepare('UPDATE sessions SET active_model_id = NULL WHERE active_model_id = ?');
      const updateProfileStmt = this.db.prepare(
        'UPDATE models SET coding_score = ?, tool_reliability = ?, capabilities_json = ? WHERE id = ?'
      );

      for (const row of rows) {
        if (!isChatEligibleModelId(row.model_id)) {
          if (row.enabled !== 0) {
            disableStmt.run(row.id);
          }
          clearActiveStmt.run(row.id);
          continue;
        }
        if (row.coding_score === 80 && row.tool_reliability === 84) {
          let existingCaps: Record<string, unknown> = {};
          try {
            existingCaps = JSON.parse(row.capabilities_json) as Record<string, unknown>;
          } catch {
            existingCaps = {};
          }
          const ctxLen = typeof existingCaps.contextLength === 'number' ? existingCaps.contextLength : undefined;
          const profile = inferDiscoveredModelProfile(row.model_id, ctxLen);
          const mergedCaps = {
            ...existingCaps,
            ...profile.capabilities,
            contextLength: ctxLen ?? profile.capabilities.contextLength,
          };
          updateProfileStmt.run(
            profile.codingScore,
            profile.toolReliability,
            JSON.stringify(mergedCaps),
            row.id
          );
        }
      }
    } catch {
      // ignore on minimal test schemas
    }
  }

  private _seedDefaultProvidersIfEmpty(): void {
    const ts = nowIso();
    // Only auto-register providers whose real server-side credentials are present in the environment
    const providerCount = this.db.prepare('SELECT COUNT(*) as c FROM providers').get() as { c: number };
    if (providerCount.c === 0) {
      const envDetectedProviders: Array<{
        id: string;
        name: string;
        vendor: string;
        protocol: ProviderConfig['protocol'];
        locality: ProviderConfig['locality'];
        baseUrl: string;
        apiKeyEnvVar: string;
        models: ModelDefinition[];
      }> = [
        {
          id: 'prov_google_gemini',
          name: 'Google Gemini',
          vendor: 'Google',
          protocol: 'gemini',
          locality: 'cloud',
          baseUrl: 'https://generativelanguage.googleapis.com',
          apiKeyEnvVar: 'GEMINI_API_KEY',
          models: [
            {
              id: 'mdl_gemini_4_hydrogen',
              providerId: 'prov_google_gemini',
              modelId: 'gemini-4-hydrogen',
              displayName: 'Gemini 4 Flash (Hydrogen)',
              capabilities: {
                toolCalling: true,
                structuredOutput: true,
                streaming: true,
                vision: true,
                reasoning: true,
                parallelToolCalls: true,
                contextLength: 1048576,
              },
              costPer1kInputUsd: 0,
              costPer1kOutputUsd: 0,
              avgLatencyMs: 650,
              codingScore: 92,
              toolReliability: 95,
              isManual: false,
              enabled: true,
              freeClassification: 'RECURRING_FREE',
              freeQuotaSummary: 'Google AI Studio recurring free developer tier',
              verificationDate: ts,
              availabilityStatus: 'available',
            },
            {
              id: 'mdl_gemini_31_flash_lite',
              providerId: 'prov_google_gemini',
              modelId: 'gemini-3.1-flash-lite',
              displayName: 'Gemini 3.1 Flash-Lite',
              capabilities: {
                toolCalling: true,
                structuredOutput: true,
                streaming: true,
                vision: true,
                reasoning: false,
                parallelToolCalls: true,
                contextLength: 1048576,
              },
              costPer1kInputUsd: 0,
              costPer1kOutputUsd: 0,
              avgLatencyMs: 380,
              codingScore: 81,
              toolReliability: 88,
              isManual: false,
              enabled: true,
              freeClassification: 'RECURRING_FREE',
              freeQuotaSummary: 'Google AI Studio recurring free developer tier',
              verificationDate: ts,
              availabilityStatus: 'available',
            },
          ],
        },
        {
          id: 'prov_openai',
          name: 'OpenAI',
          vendor: 'OpenAI',
          protocol: 'openai-compatible',
          locality: 'cloud',
          baseUrl: 'https://api.openai.com/v1',
          apiKeyEnvVar: 'OPENAI_API_KEY',
          models: [
            {
              id: 'mdl_openai_gpt41',
              providerId: 'prov_openai',
              modelId: 'gpt-4.1',
              displayName: 'GPT-4.1',
              capabilities: {
                toolCalling: true,
                structuredOutput: true,
                streaming: true,
                vision: true,
                reasoning: true,
                parallelToolCalls: true,
                contextLength: 1047576,
              },
              costPer1kInputUsd: 0.002,
              costPer1kOutputUsd: 0.008,
              avgLatencyMs: 900,
              codingScore: 94,
              toolReliability: 96,
              isManual: false,
              enabled: true,
            },
          ],
        },
        {
          id: 'prov_anthropic',
          name: 'Anthropic',
          vendor: 'Anthropic',
          protocol: 'anthropic-compatible',
          locality: 'cloud',
          baseUrl: 'https://api.anthropic.com/v1',
          apiKeyEnvVar: 'ANTHROPIC_API_KEY',
          models: [
            {
              id: 'mdl_anthropic_sonnet',
              providerId: 'prov_anthropic',
              modelId: 'claude-sonnet-4-20250514',
              displayName: 'Claude Sonnet 4',
              capabilities: {
                toolCalling: true,
                structuredOutput: true,
                streaming: true,
                vision: true,
                reasoning: true,
                parallelToolCalls: true,
                contextLength: 200000,
              },
              costPer1kInputUsd: 0.003,
              costPer1kOutputUsd: 0.015,
              avgLatencyMs: 1100,
              codingScore: 96,
              toolReliability: 96,
              isManual: false,
              enabled: true,
            },
          ],
        },
        {
          id: 'prov_deepseek',
          name: 'DeepSeek',
          vendor: 'DeepSeek',
          protocol: 'openai-compatible',
          locality: 'cloud',
          baseUrl: 'https://api.deepseek.com/v1',
          apiKeyEnvVar: 'DEEPSEEK_API_KEY',
          models: [
            {
              id: 'mdl_deepseek_chat',
              providerId: 'prov_deepseek',
              modelId: 'deepseek-chat',
              displayName: 'DeepSeek V3',
              capabilities: {
                toolCalling: true,
                structuredOutput: true,
                streaming: true,
                vision: false,
                reasoning: false,
                parallelToolCalls: true,
                contextLength: 128000,
              },
              costPer1kInputUsd: 0.00027,
              costPer1kOutputUsd: 0.0011,
              avgLatencyMs: 850,
              codingScore: 90,
              toolReliability: 89,
              isManual: false,
              enabled: true,
            },
          ],
        },
        {
          id: 'prov_openrouter',
          name: 'OpenRouter',
          vendor: 'OpenRouter',
          protocol: 'openai-compatible',
          locality: 'cloud',
          baseUrl: 'https://openrouter.ai/api/v1',
          apiKeyEnvVar: 'OPENROUTER_API_KEY',
          models: [],
        },
        {
          id: 'prov_groq',
          name: 'Groq Cloud',
          vendor: 'Groq',
          protocol: 'openai-compatible',
          locality: 'cloud',
          baseUrl: 'https://api.groq.com/openai/v1',
          apiKeyEnvVar: 'GROQ_API_KEY',
          models: [
            {
              id: 'mdl_groq_gpt_oss_120b',
              providerId: 'prov_groq',
              modelId: 'openai/gpt-oss-120b',
              displayName: 'GPT-OSS 120B (Groq Free)',
              capabilities: {
                toolCalling: true,
                structuredOutput: true,
                streaming: true,
                vision: false,
                reasoning: true,
                parallelToolCalls: true,
                contextLength: 131072,
              },
              costPer1kInputUsd: 0,
              costPer1kOutputUsd: 0,
              avgLatencyMs: 320,
              codingScore: 92,
              toolReliability: 89,
              isManual: false,
              enabled: true,
              freeClassification: 'RECURRING_FREE',
              freeQuotaSummary: '1,000–14,400 RPD and 200K–500K TPD depending on model (resets daily)',
              availabilityStatus: 'available',
            },
            {
              id: 'mdl_groq_llama33_70b',
              providerId: 'prov_groq',
              modelId: 'llama-3.3-70b-versatile',
              displayName: 'Llama 3.3 70B Versatile (Groq Free)',
              capabilities: {
                toolCalling: true,
                structuredOutput: true,
                streaming: true,
                vision: false,
                reasoning: false,
                parallelToolCalls: true,
                contextLength: 131072,
              },
              costPer1kInputUsd: 0,
              costPer1kOutputUsd: 0,
              avgLatencyMs: 280,
              codingScore: 88,
              toolReliability: 88,
              isManual: false,
              enabled: true,
              freeClassification: 'RECURRING_FREE',
              freeQuotaSummary: '1,000–14,400 RPD and 200K–500K TPD depending on model (resets daily)',
              availabilityStatus: 'available',
            },
            {
              id: 'mdl_groq_llama31_8b',
              providerId: 'prov_groq',
              modelId: 'llama-3.1-8b-instant',
              displayName: 'Llama 3.1 8B Instant (Groq Free)',
              capabilities: {
                toolCalling: true,
                structuredOutput: true,
                streaming: true,
                vision: false,
                reasoning: false,
                parallelToolCalls: true,
                contextLength: 131072,
              },
              costPer1kInputUsd: 0,
              costPer1kOutputUsd: 0,
              avgLatencyMs: 180,
              codingScore: 78,
              toolReliability: 84,
              isManual: false,
              enabled: true,
              freeClassification: 'RECURRING_FREE',
              freeQuotaSummary: '1,000–14,400 RPD and 200K–500K TPD depending on model (resets daily)',
              availabilityStatus: 'available',
            },
          ],
        },
      ];

      const insertProvider = this.db.prepare(
        `INSERT INTO providers (id, name, vendor, protocol, locality, base_url, api_key_env_var, enabled, last_status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 1, 'untested', ?, ?)`
      );

      for (const p of envDetectedProviders) {
        if (!process.env[p.apiKeyEnvVar]?.trim()) continue;
        insertProvider.run(
          p.id,
          p.name,
          p.vendor,
          p.protocol,
          p.locality,
          p.baseUrl,
          p.apiKeyEnvVar,
          ts,
          ts
        );
        for (const m of p.models) {
          this.upsertModel(m);
        }
      }
    }
  }

  // ---- App Settings ----
  getAppSetting(key: string): string | null {
    const row = this.db.prepare('SELECT value FROM app_settings WHERE key = ?').get(key) as
      | { value?: string }
      | undefined;
    return row?.value !== undefined ? String(row.value) : null;
  }

  setAppSetting(key: string, value: string): void {
    this.db
      .prepare(
        `INSERT INTO app_settings (key, value, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
      )
      .run(key, value, nowIso());
  }

  // ---- Projects ----
  listProjects(): ProjectRecord[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM projects
         WHERE id != ?
         ORDER BY pinned DESC, favorite DESC, COALESCE(last_opened_at, updated_at, created_at) DESC, created_at ASC`
      )
      .all(NO_PROJECT_WORKSPACE_ID) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapProject(r));
  }

  ensureNoProjectWorkspace(): ProjectRecord {
    const scratchpadDir = path.resolve(path.join(os.tmpdir(), 'shreyx-scratchpad'));
    fs.mkdirSync(scratchpadDir, { recursive: true });
    const existing = this.getProject(NO_PROJECT_WORKSPACE_ID);
    if (existing) {
      if (!fs.existsSync(existing.rootPath)) {
        fs.mkdirSync(existing.rootPath, { recursive: true });
      }
      return existing;
    }
    const ts = nowIso();
    this.db
      .prepare(
        `INSERT OR IGNORE INTO projects (
          id, name, root_path, description, default_branch,
          allow_network, auto_approve_read_tools, auto_approve_safe_commands,
          icon, color, category, pinned, favorite, workspace_type,
          secondary_folders_json, settings_json, last_opened_at, remote_url,
          created_at, updated_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        NO_PROJECT_WORKSPACE_ID,
        'No Project',
        scratchpadDir,
        'Direct chat without a selected workspace folder. Create a project folder anytime from chat.',
        'main',
        0,
        1,
        1,
        'sparkles',
        '#64748b',
        '__system_scratchpad__',
        0,
        0,
        'local',
        '[]',
        JSON.stringify(normalizeProjectSettings({})),
        ts,
        null,
        ts,
        ts
      );
    return this.getProject(NO_PROJECT_WORKSPACE_ID)!;
  }

  getProject(id: string): ProjectRecord | null {
    const row = this.db.prepare('SELECT * FROM projects WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    return row ? this.mapProject(row) : null;
  }

  findProjectByRootPath(rootPath: string): ProjectRecord | null {
    const resolved = path.resolve(rootPath);
    const row = this.db.prepare('SELECT * FROM projects WHERE root_path = ?').get(resolved) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapProject(row) : null;
  }

  createProject(input: {
    name: string;
    rootPath: string;
    description?: string;
    defaultBranch?: string;
    allowNetwork?: boolean;
    autoApproveReadTools?: boolean;
    autoApproveSafeCommands?: boolean;
    icon?: ProjectIconId;
    color?: string;
    category?: string;
    pinned?: boolean;
    favorite?: boolean;
    workspaceType?: ProjectWorkspaceType;
    secondaryFolders?: ProjectFolder[];
    settings?: Partial<ProjectSettings>;
    remoteUrl?: string | null;
  }): ProjectRecord {
    const id = `proj_${crypto.randomBytes(6).toString('hex')}`;
    const ts = nowIso();
    const normalizedSettings = normalizeProjectSettings(input.settings);
    const folders = Array.isArray(input.secondaryFolders) ? input.secondaryFolders : [];
    const effectiveWorkspaceType: ProjectWorkspaceType =
      input.workspaceType ?? (folders.length > 0 ? 'multi_repo' : input.remoteUrl ? 'github' : 'local');
    this.db
      .prepare(
        `INSERT INTO projects (
          id, name, root_path, description, default_branch,
          allow_network, auto_approve_read_tools, auto_approve_safe_commands,
          icon, color, category, pinned, favorite, workspace_type,
          secondary_folders_json, settings_json, last_opened_at, remote_url,
          created_at, updated_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.name.trim(),
        path.resolve(input.rootPath),
        input.description?.trim() ?? '',
        input.defaultBranch?.trim() || 'main',
        input.allowNetwork ? 1 : 0,
        input.autoApproveReadTools !== false ? 1 : 0,
        input.autoApproveSafeCommands !== false ? 1 : 0,
        input.icon ?? 'folder',
        input.color ?? '#6366f1',
        input.category?.trim() ?? '',
        input.pinned ? 1 : 0,
        input.favorite ? 1 : 0,
        effectiveWorkspaceType,
        JSON.stringify(folders),
        JSON.stringify(normalizedSettings),
        ts,
        input.remoteUrl ?? null,
        ts,
        ts
      );
    return this.getProject(id)!;
  }

  updateProject(
    id: string,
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
      workspaceType: ProjectWorkspaceType;
      secondaryFolders: ProjectFolder[];
      settings: Partial<ProjectSettings>;
      lastOpenedAt: string | null;
      remoteUrl: string | null;
    }>
  ): ProjectRecord | null {
    const existing = this.getProject(id);
    if (!existing) return null;
    const ts = nowIso();
    const nextSettings = patch.settings
      ? normalizeProjectSettings({ ...existing.settings, ...patch.settings })
      : existing.settings;
    const nextFolders = patch.secondaryFolders !== undefined ? patch.secondaryFolders : existing.secondaryFolders;
    this.db
      .prepare(
        `UPDATE projects SET
          name = ?, description = ?, default_branch = ?,
          allow_network = ?, auto_approve_read_tools = ?, auto_approve_safe_commands = ?,
          icon = ?, color = ?, category = ?, pinned = ?, favorite = ?,
          workspace_type = ?, secondary_folders_json = ?, settings_json = ?,
          last_opened_at = ?, remote_url = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(
        patch.name !== undefined ? patch.name.trim() || existing.name : existing.name,
        patch.description !== undefined ? patch.description.trim() : existing.description,
        patch.defaultBranch !== undefined ? patch.defaultBranch.trim() || existing.defaultBranch : existing.defaultBranch,
        patch.allowNetwork !== undefined ? (patch.allowNetwork ? 1 : 0) : existing.allowNetwork ? 1 : 0,
        patch.autoApproveReadTools !== undefined ? (patch.autoApproveReadTools ? 1 : 0) : existing.autoApproveReadTools ? 1 : 0,
        patch.autoApproveSafeCommands !== undefined ? (patch.autoApproveSafeCommands ? 1 : 0) : existing.autoApproveSafeCommands ? 1 : 0,
        patch.icon ?? existing.icon,
        patch.color ?? existing.color,
        patch.category !== undefined ? patch.category.trim() : existing.category,
        patch.pinned !== undefined ? (patch.pinned ? 1 : 0) : existing.pinned ? 1 : 0,
        patch.favorite !== undefined ? (patch.favorite ? 1 : 0) : existing.favorite ? 1 : 0,
        patch.workspaceType ?? existing.workspaceType,
        JSON.stringify(nextFolders),
        JSON.stringify(nextSettings),
        patch.lastOpenedAt !== undefined ? patch.lastOpenedAt : existing.lastOpenedAt,
        patch.remoteUrl !== undefined ? patch.remoteUrl : existing.remoteUrl,
        ts,
        id
      );
    return this.getProject(id);
  }

  touchProjectOpened(id: string): ProjectRecord | null {
    const existing = this.getProject(id);
    if (!existing) return null;
    const ts = nowIso();
    this.db.prepare('UPDATE projects SET last_opened_at = ? WHERE id = ?').run(ts, id);
    return this.getProject(id);
  }

  deleteProject(id: string): boolean {
    const res = this.db.prepare('DELETE FROM projects WHERE id = ?').run(id);
    return Number(res.changes) > 0;
  }

  updateProjectPolicy(
    id: string,
    patch: { allowNetwork?: boolean; autoApproveReadTools?: boolean; autoApproveSafeCommands?: boolean }
  ): ProjectRecord | null {
    return this.updateProject(id, patch);
  }

  private mapProject(r: Record<string, unknown>): ProjectRecord {
    let parsedFolders: ProjectFolder[] = [];
    try {
      const raw = JSON.parse(String(r.secondary_folders_json ?? '[]'));
      if (Array.isArray(raw)) parsedFolders = raw;
    } catch {
      parsedFolders = [];
    }
    let parsedSettings: Partial<ProjectSettings> = {};
    try {
      parsedSettings = JSON.parse(String(r.settings_json ?? '{}'));
    } catch {
      parsedSettings = {};
    }
    return {
      id: String(r.id),
      name: String(r.name),
      rootPath: String(r.root_path),
      description: String(r.description ?? ''),
      defaultBranch: String(r.default_branch ?? 'main'),
      allowNetwork: Boolean(r.allow_network),
      autoApproveReadTools: Boolean(r.auto_approve_read_tools),
      autoApproveSafeCommands: Boolean(r.auto_approve_safe_commands),
      icon: (String(r.icon ?? 'folder') || 'folder') as ProjectIconId,
      color: String(r.color ?? '#6366f1') || '#6366f1',
      category: String(r.category ?? ''),
      pinned: Boolean(r.pinned),
      favorite: Boolean(r.favorite),
      workspaceType: (String(r.workspace_type ?? 'local') || 'local') as ProjectWorkspaceType,
      secondaryFolders: parsedFolders,
      settings: normalizeProjectSettings(parsedSettings),
      lastOpenedAt: r.last_opened_at ? String(r.last_opened_at) : null,
      remoteUrl: r.remote_url ? String(r.remote_url) : null,
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    };
  }

  // ---- Providers & Models ----
  listProviders(): ProviderWithStatus[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM providers
         ORDER BY enabled DESC,
           CASE WHEN id = 'prov_google_gemini' THEN 0 WHEN locality = 'local' THEN 1 ELSE 2 END ASC,
           name ASC`
      )
      .all() as Array<Record<string, unknown>>;
    const allModels = this.listModels();
    const modelsByProvider = new Map<string, ModelDefinition[]>();
    for (const m of allModels) {
      const list = modelsByProvider.get(m.providerId) ?? [];
      list.push(m);
      modelsByProvider.set(m.providerId, list);
    }

    return rows.map((r) => {
      const cfg = this.mapProvider(r);
      const hasEnvCred = Boolean(cfg.apiKeyEnvVar && process.env[cfg.apiKeyEnvVar]?.trim());
      const hasVaultCred = this.vaultChecker ? this.vaultChecker(cfg.id) : false;
      const credentialConfigured = cfg.locality === 'local' ? true : hasEnvCred || hasVaultCred;
      return {
        ...cfg,
        credentialConfigured,
        models: modelsByProvider.get(cfg.id) ?? [],
      };
    });
  }

  getProvider(id: string): ProviderWithStatus | null {
    return this.listProviders().find((p) => p.id === id) ?? null;
  }

  createProvider(input: {
    id?: string;
    name: string;
    vendor: string;
    protocol: ProviderConfig['protocol'];
    locality: ProviderConfig['locality'];
    baseUrl: string;
    apiKeyEnvVar: string | null;
    enabled?: boolean;
  }): ProviderWithStatus {
    const id = input.id?.trim() || `prov_${crypto.randomBytes(6).toString('hex')}`;
    const ts = nowIso();
    this.db
      .prepare(
        `INSERT INTO providers (id, name, vendor, protocol, locality, base_url, api_key_env_var, enabled, last_status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'untested', ?, ?)`
      )
      .run(
        id,
        input.name.trim(),
        input.vendor.trim(),
        input.protocol,
        input.locality,
        input.baseUrl.trim(),
        input.apiKeyEnvVar ? input.apiKeyEnvVar.trim() : null,
        input.enabled !== false ? 1 : 0,
        ts,
        ts
      );
    return this.getProvider(id)!;
  }

  updateProvider(
    id: string,
    patch: Partial<{
      name: string;
      vendor: string;
      protocol: ProviderConfig['protocol'];
      locality: ProviderConfig['locality'];
      baseUrl: string;
      apiKeyEnvVar: string | null;
      enabled: boolean;
      lastTestedAt: string | null;
      lastStatus: ProviderConfig['lastStatus'];
      lastError: string | null;
      lastLatencyMs: number | null;
    }>
  ): ProviderWithStatus | null {
    const existing = this.getProvider(id);
    if (!existing) return null;
    const ts = nowIso();
    this.db
      .prepare(
        `UPDATE providers SET
          name = ?, vendor = ?, protocol = ?, locality = ?, base_url = ?, api_key_env_var = ?,
          enabled = ?, last_tested_at = ?, last_status = ?, last_error = ?, last_latency_ms = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(
        patch.name ?? existing.name,
        patch.vendor ?? existing.vendor,
        patch.protocol ?? existing.protocol,
        patch.locality ?? existing.locality,
        patch.baseUrl ?? existing.baseUrl,
        patch.apiKeyEnvVar !== undefined ? patch.apiKeyEnvVar : existing.apiKeyEnvVar,
        patch.enabled !== undefined ? (patch.enabled ? 1 : 0) : existing.enabled ? 1 : 0,
        patch.lastTestedAt !== undefined ? patch.lastTestedAt : existing.lastTestedAt,
        patch.lastStatus ?? existing.lastStatus,
        patch.lastError !== undefined ? patch.lastError : existing.lastError,
        patch.lastLatencyMs !== undefined ? patch.lastLatencyMs : existing.lastLatencyMs,
        ts,
        id
      );
    return this.getProvider(id);
  }

  deleteProvider(id: string): boolean {
    const res = this.db.prepare('DELETE FROM providers WHERE id = ?').run(id);
    return Number(res.changes) > 0;
  }

  private mapProvider(r: Record<string, unknown>): ProviderConfig {
    return {
      id: String(r.id),
      name: String(r.name),
      vendor: String(r.vendor),
      protocol: String(r.protocol) as ProviderConfig['protocol'],
      locality: String(r.locality) as ProviderConfig['locality'],
      baseUrl: String(r.base_url),
      apiKeyEnvVar: r.api_key_env_var ? String(r.api_key_env_var) : null,
      enabled: Boolean(r.enabled),
      lastTestedAt: r.last_tested_at ? String(r.last_tested_at) : null,
      lastStatus: String(r.last_status ?? 'untested') as ProviderConfig['lastStatus'],
      lastError: r.last_error ? String(r.last_error) : null,
      lastLatencyMs: r.last_latency_ms !== null && r.last_latency_ms !== undefined ? Number(r.last_latency_ms) : null,
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    };
  }

  listModels(): ModelDefinition[] {
    const rows = this.db.prepare('SELECT * FROM models ORDER BY coding_score DESC, display_name ASC').all() as Array<
      Record<string, unknown>
    >;
    return rows.map((r) => ({
      id: String(r.id),
      providerId: String(r.provider_id),
      modelId: String(r.model_id),
      displayName: String(r.display_name),
      capabilities: JSON.parse(String(r.capabilities_json)),
      costPer1kInputUsd: r.cost_input_usd !== null && r.cost_input_usd !== undefined ? Number(r.cost_input_usd) : undefined,
      costPer1kOutputUsd: r.cost_output_usd !== null && r.cost_output_usd !== undefined ? Number(r.cost_output_usd) : undefined,
      avgLatencyMs: r.avg_latency_ms !== null && r.avg_latency_ms !== undefined ? Number(r.avg_latency_ms) : undefined,
      codingScore: Number(r.coding_score ?? 75),
      toolReliability: Number(r.tool_reliability ?? 75),
      isManual: Boolean(r.is_manual),
      enabled: Boolean(r.enabled),
      freeClassification: r.free_classification ? (String(r.free_classification) as FreeClassification) : undefined,
      freeQuotaSummary: r.free_quota_summary ? String(r.free_quota_summary) : undefined,
      verificationDate: r.verification_date ? String(r.verification_date) : undefined,
      availabilityStatus: r.availability_status
        ? (String(r.availability_status) as ModelDefinition['availabilityStatus'])
        : 'available',
    }));
  }

  upsertModel(model: ModelDefinition): ModelDefinition {
    this.db
      .prepare(
        `INSERT INTO models (id, provider_id, model_id, display_name, capabilities_json, cost_input_usd, cost_output_usd, avg_latency_ms, coding_score, tool_reliability, is_manual, enabled, free_classification, free_quota_summary, verification_date, availability_status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           display_name = excluded.display_name,
           capabilities_json = excluded.capabilities_json,
           cost_input_usd = excluded.cost_input_usd,
           cost_output_usd = excluded.cost_output_usd,
           avg_latency_ms = excluded.avg_latency_ms,
           coding_score = excluded.coding_score,
           tool_reliability = excluded.tool_reliability,
           enabled = excluded.enabled,
           free_classification = COALESCE(excluded.free_classification, models.free_classification),
           free_quota_summary = COALESCE(excluded.free_quota_summary, models.free_quota_summary),
           verification_date = COALESCE(excluded.verification_date, models.verification_date),
           availability_status = COALESCE(excluded.availability_status, models.availability_status)`
      )
      .run(
        model.id,
        model.providerId,
        model.modelId,
        model.displayName,
        JSON.stringify(model.capabilities),
        model.costPer1kInputUsd ?? null,
        model.costPer1kOutputUsd ?? null,
        model.avgLatencyMs ?? null,
        model.codingScore,
        model.toolReliability,
        model.isManual ? 1 : 0,
        model.enabled ? 1 : 0,
        model.freeClassification ?? null,
        model.freeQuotaSummary ?? null,
        model.verificationDate ?? null,
        model.availabilityStatus ?? 'available'
      );
    return model;
  }

  deleteModel(id: string): boolean {
    const res = this.db.prepare('DELETE FROM models WHERE id = ?').run(id);
    return Number(res.changes) > 0;
  }

  /** Updates observed rolling EMA inference latency (ms) so fast-tier routing prefers genuinely fast models. */
  updateModelObservedLatency(id: string, observedLatencyMs: number): void {
    if (!id || !Number.isFinite(observedLatencyMs) || observedLatencyMs <= 0) return;
    const clamped = Math.max(100, Math.min(120_000, Math.round(observedLatencyMs)));
    const row = this.db.prepare('SELECT avg_latency_ms FROM models WHERE id = ?').get(id) as
      | { avg_latency_ms?: number | null }
      | undefined;
    if (!row) return;
    const prev = row.avg_latency_ms !== null && row.avg_latency_ms !== undefined ? Number(row.avg_latency_ms) : 0;
    const next = prev > 0 ? Math.round(prev * 0.65 + clamped * 0.35) : clamped;
    this.db.prepare('UPDATE models SET avg_latency_ms = ? WHERE id = ?').run(next, id);
  }

  // ---- Routing Policy ----
  getRoutingPolicy(): RoutingPolicy {
    const row = this.db.prepare('SELECT * FROM routing_policy WHERE id = 1').get() as Record<string, unknown>;
    return {
      mode: String(row.mode) as RoutingMode,
      allowFallback: Boolean(row.allow_fallback),
      maxCostPerSessionUsd: row.max_cost_usd !== null && row.max_cost_usd !== undefined ? Number(row.max_cost_usd) : null,
      roleOverrides: JSON.parse(String(row.role_overrides_json ?? '{}')),
      manualModelId: row.manual_model_id ? String(row.manual_model_id) : null,
      freeOnlyEnforced: Boolean(row.free_only_enforced),
      maxRequestsPerHour:
        row.max_requests_per_hour !== null && row.max_requests_per_hour !== undefined
          ? Number(row.max_requests_per_hour)
          : null,
    };
  }

  updateRoutingPolicy(policy: Partial<RoutingPolicy>): RoutingPolicy {
    const current = this.getRoutingPolicy();
    const next: RoutingPolicy = {
      mode: policy.mode ?? current.mode,
      allowFallback: policy.allowFallback !== undefined ? policy.allowFallback : current.allowFallback,
      maxCostPerSessionUsd:
        policy.maxCostPerSessionUsd !== undefined ? policy.maxCostPerSessionUsd : current.maxCostPerSessionUsd,
      roleOverrides: policy.roleOverrides ?? current.roleOverrides,
      manualModelId: policy.manualModelId !== undefined ? policy.manualModelId : current.manualModelId,
      freeOnlyEnforced:
        policy.freeOnlyEnforced !== undefined ? policy.freeOnlyEnforced : Boolean(current.freeOnlyEnforced),
      maxRequestsPerHour:
        policy.maxRequestsPerHour !== undefined ? policy.maxRequestsPerHour : (current.maxRequestsPerHour ?? null),
    };
    this.db
      .prepare(
        `UPDATE routing_policy
         SET mode = ?, allow_fallback = ?, max_cost_usd = ?, role_overrides_json = ?, manual_model_id = ?, free_only_enforced = ?, max_requests_per_hour = ?
         WHERE id = 1`
      )
      .run(
        next.mode,
        next.allowFallback ? 1 : 0,
        next.maxCostPerSessionUsd,
        JSON.stringify(next.roleOverrides),
        next.manualModelId,
        next.freeOnlyEnforced ? 1 : 0,
        next.maxRequestsPerHour ?? null
      );
    return next;
  }

  // ---- Sessions & Messages ----
  listSessions(projectId?: string, options?: { includeArchived?: boolean }): SessionRecord[] {
    const includeArchived = options?.includeArchived !== false;
    const rows = projectId
      ? includeArchived
        ? (this.db
            .prepare('SELECT * FROM sessions WHERE project_id = ? ORDER BY updated_at DESC')
            .all(projectId) as Array<Record<string, unknown>>)
        : (this.db
            .prepare('SELECT * FROM sessions WHERE project_id = ? AND archived = 0 ORDER BY updated_at DESC')
            .all(projectId) as Array<Record<string, unknown>>)
      : includeArchived
        ? (this.db.prepare('SELECT * FROM sessions ORDER BY updated_at DESC').all() as Array<Record<string, unknown>>)
        : (this.db
            .prepare('SELECT * FROM sessions WHERE archived = 0 ORDER BY updated_at DESC')
            .all() as Array<Record<string, unknown>>);
    return rows.map((r) => this.mapSession(r));
  }

  getSession(id: string): SessionRecord | null {
    const row = this.db.prepare('SELECT * FROM sessions WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    return row ? this.mapSession(row) : null;
  }

  createSession(input: {
    projectId: string;
    title: string;
    mode?: 'autonomous' | 'plan_only';
    permissionMode?: PermissionMode;
    routingMode?: RoutingMode;
    maxIterations?: number;
    executionTarget?: 'local' | 'worktree';
    worktreePath?: string | null;
    worktreeBranch?: string | null;
  }): SessionRecord {
    const id = `sess_${crypto.randomBytes(6).toString('hex')}`;
    const ts = nowIso();
    const handoff = createEmptyHandoff(input.title);
    const executionTarget = input.executionTarget === 'worktree' ? 'worktree' : 'local';
    const permissionMode: PermissionMode =
      input.permissionMode === 'default' || input.permissionMode === 'turbo' ? input.permissionMode : 'auto';
    this.db
      .prepare(
        `INSERT INTO sessions (
          id, project_id, title, status, mode, permission_mode, active_model_id, routing_mode,
          iteration_count, max_iterations, total_input_tokens, total_output_tokens,
          estimated_cost_usd, handoff_json, archived, execution_target, worktree_path, worktree_branch,
          created_at, updated_at
        )
        VALUES (?, ?, ?, 'idle', ?, ?, NULL, ?, 0, ?, 0, 0, 0, ?, 0, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.projectId,
        input.title.trim() || 'Untitled Engineering Session',
        input.mode ?? 'autonomous',
        permissionMode,
        input.routingMode ?? this.getRoutingPolicy().mode,
        input.maxIterations ?? 0,
        JSON.stringify(handoff),
        executionTarget,
        input.worktreePath ?? null,
        input.worktreeBranch ?? null,
        ts,
        ts
      );
    this.touchProjectOpened(input.projectId);
    return this.getSession(id)!;
  }

  updateSession(
    id: string,
    patch: Partial<{
      title: string;
      status: ExecutionPhase;
      mode: 'autonomous' | 'plan_only';
      permissionMode: PermissionMode;
      activeModelId: string | null;
      routingMode: RoutingMode;
      iterationCount: number;
      totalInputTokens: number;
      totalOutputTokens: number;
      estimatedCostUsd: number;
      handoff: TaskHandoff;
      archived: boolean;
      executionTarget: 'local' | 'worktree';
      worktreePath: string | null;
      worktreeBranch: string | null;
    }>
  ): SessionRecord | null {
    const existing = this.getSession(id);
    if (!existing) return null;
    const ts = nowIso();
    this.db
      .prepare(
        `UPDATE sessions SET
          title = ?, status = ?, mode = ?, permission_mode = ?, active_model_id = ?, routing_mode = ?,
          iteration_count = ?, total_input_tokens = ?, total_output_tokens = ?,
          estimated_cost_usd = ?, handoff_json = ?, archived = ?,
          execution_target = ?, worktree_path = ?, worktree_branch = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(
        patch.title !== undefined ? patch.title.trim() || existing.title : existing.title,
        patch.status ?? existing.status,
        patch.mode ?? existing.mode,
        patch.permissionMode ?? existing.permissionMode,
        patch.activeModelId !== undefined ? patch.activeModelId : existing.activeModelId,
        patch.routingMode ?? existing.routingMode,
        patch.iterationCount ?? existing.iterationCount,
        patch.totalInputTokens ?? existing.totalInputTokens,
        patch.totalOutputTokens ?? existing.totalOutputTokens,
        patch.estimatedCostUsd ?? existing.estimatedCostUsd,
        JSON.stringify(patch.handoff ?? existing.handoff),
        patch.archived !== undefined ? (patch.archived ? 1 : 0) : existing.archived ? 1 : 0,
        patch.executionTarget ?? existing.executionTarget,
        patch.worktreePath !== undefined ? patch.worktreePath : existing.worktreePath,
        patch.worktreeBranch !== undefined ? patch.worktreeBranch : existing.worktreeBranch,
        ts,
        id
      );
    return this.getSession(id);
  }

  reassignSessionProject(sessionId: string, newProjectId: string): SessionRecord | null {
    const session = this.getSession(sessionId);
    const project = this.getProject(newProjectId);
    if (!session || !project) return null;
    const ts = nowIso();
    this.db
      .prepare(
        `UPDATE sessions
         SET project_id = ?, execution_target = 'local', worktree_path = NULL, worktree_branch = NULL, updated_at = ?
         WHERE id = ?`
      )
      .run(newProjectId, ts, sessionId);
    this.db.prepare('UPDATE approval_requests SET project_id = ? WHERE session_id = ?').run(newProjectId, sessionId);
    this.db.prepare('UPDATE user_question_requests SET project_id = ? WHERE session_id = ?').run(newProjectId, sessionId);
    this.db.prepare('UPDATE artifacts SET project_id = ? WHERE session_id = ?').run(newProjectId, sessionId);
    this.touchProjectOpened(newProjectId);
    return this.getSession(sessionId);
  }

  deleteSession(id: string): boolean {
    const res = this.db.prepare('DELETE FROM sessions WHERE id = ?').run(id);
    return Number(res.changes) > 0;
  }

  private mapSession(r: Record<string, unknown>): SessionRecord {
    let handoff: TaskHandoff;
    try {
      handoff = r.handoff_json ? (JSON.parse(String(r.handoff_json)) as TaskHandoff) : createEmptyHandoff();
    } catch {
      handoff = createEmptyHandoff();
    }
    return {
      id: String(r.id),
      projectId: String(r.project_id),
      title: String(r.title),
      status: String(r.status) as ExecutionPhase,
      mode: String(r.mode) as 'autonomous' | 'plan_only',
      permissionMode:
        r.permission_mode === 'default' || r.permission_mode === 'turbo' ? r.permission_mode : 'auto',
      activeModelId: r.active_model_id ? String(r.active_model_id) : null,
      routingMode: String(r.routing_mode) as RoutingMode,
      iterationCount: Number(r.iteration_count ?? 0),
      maxIterations: Number(r.max_iterations ?? 0),
      totalInputTokens: Number(r.total_input_tokens ?? 0),
      totalOutputTokens: Number(r.total_output_tokens ?? 0),
      estimatedCostUsd: Number(r.estimated_cost_usd ?? 0),
      handoff,
      archived: Boolean(r.archived),
      executionTarget: String(r.execution_target ?? 'local') === 'worktree' ? 'worktree' : 'local',
      worktreePath: r.worktree_path ? String(r.worktree_path) : null,
      worktreeBranch: r.worktree_branch ? String(r.worktree_branch) : null,
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    };
  }

  countMessages(sessionId: string): number {
    const row = this.db
      .prepare('SELECT COUNT(*) as c FROM session_messages WHERE session_id = ?')
      .get(sessionId) as { c?: number } | undefined;
    return Number(row?.c ?? 0);
  }

  listMessages(sessionId: string, options?: { limit?: number }): SessionMessage[] {
    const limit = options?.limit && options.limit > 0 ? Math.floor(options.limit) : null;
    const rows = limit
      ? ((this.db
          .prepare(
            `SELECT * FROM (
               SELECT *, rowid AS _rid FROM session_messages WHERE session_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?
             ) ORDER BY created_at ASC, _rid ASC`
          )
          .all(sessionId, limit) as Array<Record<string, unknown>>))
      : ((this.db
          .prepare('SELECT * FROM session_messages WHERE session_id = ? ORDER BY created_at ASC, rowid ASC')
          .all(sessionId) as Array<Record<string, unknown>>));
    return rows.map((r) => ({
      id: String(r.id),
      sessionId: String(r.session_id),
      role: String(r.role) as SessionMessage['role'],
      agentRole: String(r.agent_role) as AgentRole,
      phase: String(r.phase) as ExecutionPhase,
      content: String(r.content),
      toolName: r.tool_name ? String(r.tool_name) : undefined,
      toolArgs: r.tool_args_json ? JSON.parse(String(r.tool_args_json)) : undefined,
      toolResult: r.tool_result ? String(r.tool_result) : undefined,
      toolSuccess: r.tool_success !== null && r.tool_success !== undefined ? Boolean(r.tool_success) : undefined,
      durationMs: r.duration_ms !== null && r.duration_ms !== undefined ? Number(r.duration_ms) : undefined,
      modelUsed: r.model_used ? String(r.model_used) : undefined,
      thoughtSummary: r.thought_summary ? String(r.thought_summary) : undefined,
      thoughtDurationMs:
        r.thought_duration_ms !== null && r.thought_duration_ms !== undefined
          ? Number(r.thought_duration_ms)
          : undefined,
      createdAt: String(r.created_at),
    }));
  }

  addMessage(msg: Omit<SessionMessage, 'id' | 'createdAt'>): SessionMessage {
    const id = `msg_${crypto.randomBytes(6).toString('hex')}`;
    const createdAt = nowIso();
    this.db
      .prepare(
        `INSERT INTO session_messages (id, session_id, role, agent_role, phase, content, tool_name, tool_args_json, tool_result, tool_success, duration_ms, model_used, thought_summary, thought_duration_ms, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        msg.sessionId,
        msg.role,
        msg.agentRole,
        msg.phase,
        msg.content,
        msg.toolName ?? null,
        msg.toolArgs ? JSON.stringify(msg.toolArgs) : null,
        msg.toolResult ?? null,
        msg.toolSuccess !== undefined ? (msg.toolSuccess ? 1 : 0) : null,
        msg.durationMs ?? null,
        msg.modelUsed ?? null,
        msg.thoughtSummary ?? null,
        msg.thoughtDurationMs ?? null,
        createdAt
      );
    return { ...msg, id, createdAt };
  }

  // ---- Approvals ----
  listApprovals(sessionId?: string): ApprovalRequest[] {
    const rows = sessionId
      ? (this.db
          .prepare('SELECT * FROM approval_requests WHERE session_id = ? ORDER BY created_at DESC')
          .all(sessionId) as Array<Record<string, unknown>>)
      : (this.db.prepare('SELECT * FROM approval_requests ORDER BY created_at DESC').all() as Array<
          Record<string, unknown>
        >);
    return rows.map((r) => this.mapApproval(r));
  }

  getApproval(id: string): ApprovalRequest | null {
    const row = this.db.prepare('SELECT * FROM approval_requests WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapApproval(row) : null;
  }

  createApproval(input: {
    sessionId: string;
    projectId: string;
    actionType: ApprovalRequest['actionType'];
    summary: string;
    details: Record<string, unknown>;
    riskLevel: ApprovalRequest['riskLevel'];
  }): ApprovalRequest {
    const id = `apr_${crypto.randomBytes(6).toString('hex')}`;
    const createdAt = nowIso();
    this.db
      .prepare(
        `INSERT INTO approval_requests (id, session_id, project_id, action_type, summary, details_json, risk_level, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?)`
      )
      .run(
        id,
        input.sessionId,
        input.projectId,
        input.actionType,
        input.summary,
        JSON.stringify(input.details),
        input.riskLevel,
        createdAt
      );
    return this.getApproval(id)!;
  }

  resolveApproval(id: string, status: Exclude<ApprovalStatus, 'pending'>, reason?: string): ApprovalRequest | null {
    const resolvedAt = nowIso();
    this.db
      .prepare('UPDATE approval_requests SET status = ?, decision_reason = ?, resolved_at = ? WHERE id = ?')
      .run(status, reason ?? null, resolvedAt, id);
    return this.getApproval(id);
  }

  // ---- Scoped Project Permissions ----
  listScopedPermissions(projectId?: string): ScopedPermissionRecord[] {
    const rows = projectId
      ? (this.db
          .prepare('SELECT * FROM scoped_permissions WHERE project_id = ? ORDER BY created_at DESC')
          .all(projectId) as Array<Record<string, unknown>>)
      : (this.db
          .prepare('SELECT * FROM scoped_permissions ORDER BY created_at DESC')
          .all() as Array<Record<string, unknown>>);
    return rows.map((r) => ({
      id: String(r.id),
      projectId: String(r.project_id),
      actionType: String(r.action_type) as ApprovalRequest['actionType'],
      scopeKey: String(r.scope_key),
      label: String(r.label),
      createdAt: String(r.created_at),
      expiresAt: r.expires_at ? String(r.expires_at) : null,
    }));
  }

  grantScopedPermission(input: {
    projectId: string;
    actionType: ApprovalRequest['actionType'];
    scopeKey: string;
    label: string;
    expiresAt?: string | null;
  }): ScopedPermissionRecord {
    const cleanScope = (input.scopeKey ?? '').trim();
    if (!cleanScope || cleanScope.includes('*') || cleanScope.endsWith(':once-only')) {
      throw new Error('Wildcard or non-narrow permission scopes cannot be persisted.');
    }
    const id = `scp_${crypto.randomBytes(6).toString('hex')}`;
    const createdAt = nowIso();
    this.db
      .prepare(
        `INSERT INTO scoped_permissions (id, project_id, action_type, scope_key, label, created_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(project_id, action_type, scope_key) DO UPDATE SET
           label = excluded.label,
           expires_at = excluded.expires_at`
      )
      .run(
        id,
        input.projectId,
        input.actionType,
        input.scopeKey,
        input.label,
        createdAt,
        input.expiresAt ?? null
      );
    const row = this.db
      .prepare(
        'SELECT * FROM scoped_permissions WHERE project_id = ? AND action_type = ? AND scope_key = ?'
      )
      .get(input.projectId, input.actionType, input.scopeKey) as Record<string, unknown>;
    return {
      id: String(row.id),
      projectId: String(row.project_id),
      actionType: String(row.action_type) as ApprovalRequest['actionType'],
      scopeKey: String(row.scope_key),
      label: String(row.label),
      createdAt: String(row.created_at),
      expiresAt: row.expires_at ? String(row.expires_at) : null,
    };
  }

  hasScopedPermission(
    projectId: string,
    actionType: ApprovalRequest['actionType'],
    scopeKey: string
  ): boolean {
    if (!scopeKey || scopeKey.includes('*') || scopeKey.endsWith(':once-only')) {
      return false;
    }
    const row = this.db
      .prepare(
        'SELECT id, expires_at FROM scoped_permissions WHERE project_id = ? AND action_type = ? AND scope_key = ?'
      )
      .get(projectId, actionType, scopeKey) as { id: string; expires_at: string | null } | undefined;
    if (!row) return false;
    if (row.expires_at && row.expires_at <= nowIso()) {
      this.db.prepare('DELETE FROM scoped_permissions WHERE id = ?').run(row.id);
      return false;
    }
    return true;
  }

  revokeScopedPermission(id: string): boolean {
    const res = this.db.prepare('DELETE FROM scoped_permissions WHERE id = ?').run(id);
    return Number(res.changes) > 0;
  }

  private mapApproval(r: Record<string, unknown>): ApprovalRequest {
    return {
      id: String(r.id),
      sessionId: String(r.session_id),
      projectId: String(r.project_id),
      actionType: String(r.action_type) as ApprovalRequest['actionType'],
      summary: String(r.summary),
      details: JSON.parse(String(r.details_json ?? '{}')),
      riskLevel: String(r.risk_level) as ApprovalRequest['riskLevel'],
      status: String(r.status) as ApprovalRequest['status'],
      decisionReason: r.decision_reason ? String(r.decision_reason) : undefined,
      createdAt: String(r.created_at),
      resolvedAt: r.resolved_at ? String(r.resolved_at) : undefined,
    };
  }

  // ---- Clarifying User Questions ----
  listQuestionRequests(sessionId?: string): UserQuestionRequest[] {
    const rows = sessionId
      ? (this.db
          .prepare('SELECT * FROM user_question_requests WHERE session_id = ? ORDER BY created_at DESC')
          .all(sessionId) as Array<Record<string, unknown>>)
      : (this.db.prepare('SELECT * FROM user_question_requests ORDER BY created_at DESC').all() as Array<
          Record<string, unknown>
        >);
    return rows.map((r) => this.mapQuestionRequest(r));
  }

  getQuestionRequest(id: string): UserQuestionRequest | null {
    const row = this.db.prepare('SELECT * FROM user_question_requests WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapQuestionRequest(row) : null;
  }

  createQuestionRequest(input: {
    sessionId: string;
    projectId: string;
    title?: string;
    questions: ClarifyingQuestionItem[];
  }): UserQuestionRequest {
    const id = `qst_${crypto.randomBytes(6).toString('hex')}`;
    const createdAt = nowIso();
    this.db
      .prepare(
        `INSERT INTO user_question_requests (id, session_id, project_id, title, questions_json, status, created_at)
         VALUES (?, ?, ?, ?, ?, 'pending', ?)`
      )
      .run(
        id,
        input.sessionId,
        input.projectId,
        input.title?.trim() || null,
        JSON.stringify(input.questions),
        createdAt
      );
    return this.getQuestionRequest(id)!;
  }

  resolveQuestionRequest(
    id: string,
    status: 'answered' | 'skipped',
    answers?: QuestionAnswerItem[]
  ): UserQuestionRequest | null {
    const answeredAt = nowIso();
    this.db
      .prepare('UPDATE user_question_requests SET status = ?, answers_json = ?, answered_at = ? WHERE id = ?')
      .run(status, answers ? JSON.stringify(answers) : null, answeredAt, id);
    return this.getQuestionRequest(id);
  }

  private mapQuestionRequest(r: Record<string, unknown>): UserQuestionRequest {
    let questions: ClarifyingQuestionItem[] = [];
    let answers: QuestionAnswerItem[] | undefined;
    try {
      questions = JSON.parse(String(r.questions_json ?? '[]')) as ClarifyingQuestionItem[];
    } catch {
      questions = [];
    }
    if (r.answers_json) {
      try {
        answers = JSON.parse(String(r.answers_json)) as QuestionAnswerItem[];
      } catch {
        answers = undefined;
      }
    }
    return {
      id: String(r.id),
      sessionId: String(r.session_id),
      projectId: String(r.project_id),
      title: r.title ? String(r.title) : undefined,
      questions,
      status: String(r.status) as UserQuestionRequest['status'],
      answers,
      createdAt: String(r.created_at),
      answeredAt: r.answered_at ? String(r.answered_at) : undefined,
    };
  }

  // ---- Subagents ----
  listSubagents(sessionId: string): SubagentRun[] {
    const rows = this.db
      .prepare('SELECT * FROM subagent_runs WHERE session_id = ? ORDER BY created_at ASC')
      .all(sessionId) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapSubagent(r));
  }

  createSubagent(input: Omit<SubagentRun, 'id' | 'createdAt' | 'updatedAt'>): SubagentRun {
    const id = `sub_${crypto.randomBytes(6).toString('hex')}`;
    const ts = nowIso();
    this.db
      .prepare(
        `INSERT INTO subagent_runs (id, session_id, parent_agent_id, role, title, batch_id, task, model_id, allowed_tools_json, depth, status, output_summary, artifact_path, locked_files_json, input_tokens, output_tokens, live_step, step_count, max_steps, duration_ms, changed_files_json, checks_run_json, recent_activities_json, merge_summary, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.sessionId,
        input.parentAgentId,
        input.role,
        input.title ?? null,
        input.batchId ?? null,
        input.task,
        input.modelId,
        JSON.stringify(input.allowedTools),
        input.depth,
        input.status,
        input.outputSummary,
        input.artifactPath ?? null,
        JSON.stringify(input.lockedFiles),
        input.inputTokens,
        input.outputTokens,
        input.liveStep ?? null,
        input.stepCount ?? 0,
        input.maxSteps ?? 20,
        input.durationMs ?? null,
        JSON.stringify(input.changedFiles ?? []),
        JSON.stringify(input.checksRun ?? []),
        JSON.stringify(input.recentActivities ?? []),
        input.mergeSummary ?? null,
        ts,
        ts
      );
    return this.getSubagent(id)!;
  }

  getSubagent(id: string): SubagentRun | null {
    const row = this.db.prepare('SELECT * FROM subagent_runs WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapSubagent(row) : null;
  }

  updateSubagent(
    id: string,
    patch: Partial<{
      status: SubagentRun['status'];
      title: string;
      modelId: string;
      outputSummary: string;
      artifactPath: string;
      lockedFiles: string[];
      inputTokens: number;
      outputTokens: number;
      liveStep: string;
      stepCount: number;
      maxSteps: number;
      durationMs: number;
      changedFiles: string[];
      checksRun: SubagentCheckEntry[];
      recentActivities: SubagentActivityEntry[];
      mergeSummary: string;
    }>
  ): SubagentRun | null {
    const existing = this.getSubagent(id);
    if (!existing) return null;
    const ts = nowIso();
    this.db
      .prepare(
        `UPDATE subagent_runs SET status = ?, title = ?, model_id = ?, output_summary = ?, artifact_path = ?, locked_files_json = ?, input_tokens = ?, output_tokens = ?, live_step = ?, step_count = ?, max_steps = ?, duration_ms = ?, changed_files_json = ?, checks_run_json = ?, recent_activities_json = ?, merge_summary = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(
        patch.status ?? existing.status,
        patch.title ?? existing.title ?? null,
        patch.modelId ?? existing.modelId,
        patch.outputSummary ?? existing.outputSummary,
        patch.artifactPath ?? existing.artifactPath ?? null,
        JSON.stringify(patch.lockedFiles ?? existing.lockedFiles),
        patch.inputTokens ?? existing.inputTokens,
        patch.outputTokens ?? existing.outputTokens,
        patch.liveStep ?? existing.liveStep ?? null,
        patch.stepCount ?? existing.stepCount ?? 0,
        patch.maxSteps ?? existing.maxSteps ?? 20,
        patch.durationMs ?? existing.durationMs ?? null,
        JSON.stringify(patch.changedFiles ?? existing.changedFiles ?? []),
        JSON.stringify(patch.checksRun ?? existing.checksRun ?? []),
        JSON.stringify(patch.recentActivities ?? existing.recentActivities ?? []),
        patch.mergeSummary ?? existing.mergeSummary ?? null,
        ts,
        id
      );
    return this.getSubagent(id);
  }

  private mapSubagent(r: Record<string, unknown>): SubagentRun {
    const safeJson = <T>(raw: unknown, fallback: T): T => {
      try {
        return raw ? (JSON.parse(String(raw)) as T) : fallback;
      } catch {
        return fallback;
      }
    };
    return {
      id: String(r.id),
      sessionId: String(r.session_id),
      parentAgentId: r.parent_agent_id ? String(r.parent_agent_id) : null,
      role: String(r.role) as AgentRole,
      title: r.title ? String(r.title) : undefined,
      batchId: r.batch_id ? String(r.batch_id) : undefined,
      task: String(r.task),
      modelId: String(r.model_id),
      allowedTools: safeJson<string[]>(r.allowed_tools_json, []),
      depth: Number(r.depth ?? 1),
      status: String(r.status) as SubagentRun['status'],
      outputSummary: String(r.output_summary ?? ''),
      artifactPath: r.artifact_path ? String(r.artifact_path) : undefined,
      lockedFiles: safeJson<string[]>(r.locked_files_json, []),
      inputTokens: Number(r.input_tokens ?? 0),
      outputTokens: Number(r.output_tokens ?? 0),
      liveStep: r.live_step ? String(r.live_step) : undefined,
      stepCount: r.step_count !== null && r.step_count !== undefined ? Number(r.step_count) : undefined,
      maxSteps: r.max_steps !== null && r.max_steps !== undefined ? Number(r.max_steps) : undefined,
      durationMs: r.duration_ms !== null && r.duration_ms !== undefined ? Number(r.duration_ms) : undefined,
      changedFiles: safeJson<string[]>(r.changed_files_json, []),
      checksRun: safeJson<SubagentCheckEntry[]>(r.checks_run_json, []),
      recentActivities: safeJson<SubagentActivityEntry[]>(r.recent_activities_json, []),
      mergeSummary: r.merge_summary ? String(r.merge_summary) : undefined,
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    };
  }

  // ---- Audit Logs ----
  logAudit(event: Omit<AuditEvent, 'id' | 'createdAt'>): AuditEvent {
    const id = `aud_${crypto.randomBytes(6).toString('hex')}`;
    const createdAt = nowIso();
    this.db
      .prepare(
        `INSERT INTO audit_events (id, project_id, session_id, category, action, outcome, details_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        event.projectId,
        event.sessionId,
        event.category,
        event.action,
        event.outcome,
        JSON.stringify(event.details),
        createdAt
      );
    return { ...event, id, createdAt };
  }

  listAuditEvents(limit = 100): AuditEvent[] {
    const rows = this.db
      .prepare('SELECT * FROM audit_events ORDER BY created_at DESC LIMIT ?')
      .all(limit) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      projectId: r.project_id ? String(r.project_id) : null,
      sessionId: r.session_id ? String(r.session_id) : null,
      category: String(r.category) as AuditEvent['category'],
      action: String(r.action),
      outcome: String(r.outcome) as AuditEvent['outcome'],
      details: JSON.parse(String(r.details_json ?? '{}')),
      createdAt: String(r.created_at),
    }));
  }

  // ---- Evaluations ----
  saveEvaluation(run: Omit<EvaluationRun, 'id' | 'createdAt'>): EvaluationRun {
    const id = `eval_${crypto.randomBytes(6).toString('hex')}`;
    const createdAt = nowIso();
    this.db
      .prepare(
        `INSERT INTO evaluations (id, suite_name, model_id, orchestration_config, total_tasks, passed_tasks, pass_rate, avg_latency_ms, tool_failure_count, total_tokens, estimated_cost_usd, results_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        run.suiteName,
        run.modelId,
        run.orchestrationConfig,
        run.totalTasks,
        run.passedTasks,
        run.passRate,
        run.avgLatencyMs,
        run.toolFailureCount,
        run.totalTokens,
        run.estimatedCostUsd,
        JSON.stringify(run.results),
        createdAt
      );
    return { ...run, id, createdAt };
  }

  listEvaluations(limit = 25): EvaluationRun[] {
    const rows = this.db
      .prepare('SELECT * FROM evaluations ORDER BY created_at DESC LIMIT ?')
      .all(limit) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      suiteName: String(r.suite_name),
      modelId: String(r.model_id),
      orchestrationConfig: String(r.orchestration_config),
      totalTasks: Number(r.total_tasks),
      passedTasks: Number(r.passed_tasks),
      passRate: Number(r.pass_rate),
      avgLatencyMs: Number(r.avg_latency_ms),
      toolFailureCount: Number(r.tool_failure_count),
      totalTokens: Number(r.total_tokens),
      estimatedCostUsd: Number(r.estimated_cost_usd),
      results: JSON.parse(String(r.results_json ?? '[]')),
      createdAt: String(r.created_at),
    }));
  }

  // ---- Scheduled Tasks ----
  listScheduledTasks(projectId?: string): ScheduledTaskRecord[] {
    const rows = (
      projectId
        ? this.db
            .prepare('SELECT * FROM scheduled_tasks WHERE project_id = ? ORDER BY created_at DESC')
            .all(projectId)
        : this.db.prepare('SELECT * FROM scheduled_tasks ORDER BY created_at DESC').all()
    ) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapScheduledTask(r));
  }

  getScheduledTask(id: string): ScheduledTaskRecord | null {
    const row = this.db.prepare('SELECT * FROM scheduled_tasks WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapScheduledTask(row) : null;
  }

  createScheduledTask(input: {
    projectId: string;
    name: string;
    prompt: string;
    cadence?: ScheduledTaskRecord['cadence'];
    cronLabel?: string;
    environment?: ScheduledTaskRecord['environment'];
    role?: AgentRole;
  }): ScheduledTaskRecord {
    const id = `sch_${crypto.randomBytes(6).toString('hex')}`;
    const ts = nowIso();
    const cadence = input.cadence ?? 'daily';
    const cronLabel =
      input.cronLabel?.trim() ||
      (cadence === 'hourly'
        ? 'Every hour'
        : cadence === 'weekly'
          ? 'Mondays at 09:00'
          : cadence === 'once'
            ? 'One-time run'
            : 'Every day at 09:00');
    this.db
      .prepare(
        `INSERT INTO scheduled_tasks (id, project_id, name, prompt, cadence, cron_label, environment, role, enabled, last_run_at, last_session_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, NULL, NULL, ?, ?)`
      )
      .run(
        id,
        input.projectId,
        input.name.trim(),
        input.prompt.trim(),
        cadence,
        cronLabel,
        input.environment ?? 'local',
        input.role ?? 'orchestrator',
        ts,
        ts
      );
    return this.getScheduledTask(id)!;
  }

  updateScheduledTask(
    id: string,
    patch: Partial<Pick<ScheduledTaskRecord, 'name' | 'prompt' | 'cadence' | 'cronLabel' | 'enabled' | 'lastRunAt' | 'lastSessionId'>>
  ): ScheduledTaskRecord | null {
    const existing = this.getScheduledTask(id);
    if (!existing) return null;
    const ts = nowIso();
    this.db
      .prepare(
        `UPDATE scheduled_tasks
         SET name = ?, prompt = ?, cadence = ?, cron_label = ?, enabled = ?, last_run_at = ?, last_session_id = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(
        patch.name ?? existing.name,
        patch.prompt ?? existing.prompt,
        patch.cadence ?? existing.cadence,
        patch.cronLabel ?? existing.cronLabel,
        patch.enabled !== undefined ? (patch.enabled ? 1 : 0) : existing.enabled ? 1 : 0,
        patch.lastRunAt !== undefined ? patch.lastRunAt : existing.lastRunAt,
        patch.lastSessionId !== undefined ? patch.lastSessionId : existing.lastSessionId,
        ts,
        id
      );
    return this.getScheduledTask(id);
  }

  deleteScheduledTask(id: string): boolean {
    const res = this.db.prepare('DELETE FROM scheduled_tasks WHERE id = ?').run(id);
    return Number(res.changes ?? 0) > 0;
  }

  private mapScheduledTask(r: Record<string, unknown>): ScheduledTaskRecord {
    return {
      id: String(r.id),
      projectId: String(r.project_id),
      name: String(r.name),
      prompt: String(r.prompt),
      cadence: String(r.cadence) as ScheduledTaskRecord['cadence'],
      cronLabel: String(r.cron_label),
      environment: String(r.environment) as ScheduledTaskRecord['environment'],
      role: String(r.role) as AgentRole,
      enabled: Number(r.enabled) === 1,
      lastRunAt: r.last_run_at ? String(r.last_run_at) : null,
      lastSessionId: r.last_session_id ? String(r.last_session_id) : null,
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    };
  }

  // ---- Free Model Finder Registry Cache, Quota State & Request Accounting ----
  getFreeRegistryCache(): FreeRegistrySnapshot | null {
    const row = this.db
      .prepare('SELECT snapshot_json FROM free_registry_cache WHERE id = 1')
      .get() as { snapshot_json?: string } | undefined;
    if (!row?.snapshot_json) return null;
    try {
      return JSON.parse(row.snapshot_json) as FreeRegistrySnapshot;
    } catch {
      return null;
    }
  }

  saveFreeRegistryCache(snapshot: FreeRegistrySnapshot): void {
    this.db
      .prepare(
        `INSERT INTO free_registry_cache (id, version, snapshot_json, updated_at)
         VALUES (1, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET version = excluded.version, snapshot_json = excluded.snapshot_json, updated_at = excluded.updated_at`
      )
      .run(snapshot.version, JSON.stringify(snapshot), nowIso());
  }

  setProviderQuotaState(
    providerId: string,
    patch: { exhaustedUntil?: string | null; exhaustedReason?: string | null; planQuotaInfo?: string | null }
  ): void {
    const existing = this.getProviderQuotaState(providerId);
    const exhaustedUntil =
      patch.exhaustedUntil !== undefined ? patch.exhaustedUntil : (existing?.exhaustedUntil ?? null);
    const exhaustedReason =
      patch.exhaustedReason !== undefined ? patch.exhaustedReason : (existing?.exhaustedReason ?? null);
    const planQuotaInfo =
      patch.planQuotaInfo !== undefined ? patch.planQuotaInfo : (existing?.planQuotaInfo ?? null);

    this.db
      .prepare(
        `INSERT INTO provider_quota_state (provider_id, exhausted_until, exhausted_reason, plan_quota_info, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(provider_id) DO UPDATE SET
           exhausted_until = excluded.exhausted_until,
           exhausted_reason = excluded.exhausted_reason,
           plan_quota_info = excluded.plan_quota_info,
           updated_at = excluded.updated_at`
      )
      .run(providerId, exhaustedUntil, exhaustedReason, planQuotaInfo, nowIso());
  }

  getProviderQuotaState(providerId: string): {
    providerId: string;
    exhaustedUntil: string | null;
    exhaustedReason: string | null;
    planQuotaInfo: string | null;
  } | null {
    const row = this.db
      .prepare('SELECT * FROM provider_quota_state WHERE provider_id = ?')
      .get(providerId) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      providerId: String(row.provider_id),
      exhaustedUntil: row.exhausted_until ? String(row.exhausted_until) : null,
      exhaustedReason: row.exhausted_reason ? String(row.exhausted_reason) : null,
      planQuotaInfo: row.plan_quota_info ? String(row.plan_quota_info) : null,
    };
  }

  getActiveExhaustedProviderIds(): Set<string> {
    const now = new Date().toISOString();
    const rows = this.db
      .prepare(
        'SELECT provider_id, exhausted_reason FROM provider_quota_state WHERE exhausted_until IS NOT NULL AND exhausted_until > ?'
      )
      .all(now) as Array<{ provider_id: string; exhausted_reason: string | null }>;
    const active = new Set<string>();
    for (const r of rows) {
      const reason = r.exhausted_reason ?? '';
      // Never lock out an entire provider for transient per-minute/burst 429 Too Many Requests
      if (
        /\b(TPM|RPM)\b|tokens per minute|requests per minute/i.test(reason) ||
        (/too many requests/i.test(reason) && !/billing|per day|daily|insufficient_quota|credit/i.test(reason))
      ) {
        continue;
      }
      active.add(String(r.provider_id));
    }
    return active;
  }

  getActiveExhaustedProviderExpirations(): Map<string, number> {
    const nowIsoStr = new Date().toISOString();
    const rows = this.db
      .prepare(
        'SELECT provider_id, exhausted_until FROM provider_quota_state WHERE exhausted_until IS NOT NULL AND exhausted_until > ?'
      )
      .all(nowIsoStr) as Array<{ provider_id: string; exhausted_until: string }>;
    const map = new Map<string, number>();
    for (const r of rows) {
      const ts = Date.parse(r.exhausted_until);
      if (Number.isFinite(ts)) {
        map.set(String(r.provider_id), ts);
      }
    }
    return map;
  }

  clearProviderQuotaState(providerId: string): void {
    this.db
      .prepare('UPDATE provider_quota_state SET exhausted_until = NULL, exhausted_reason = NULL, updated_at = ? WHERE provider_id = ?')
      .run(nowIso(), providerId);
  }

  logFreeUsage(input: Omit<FreeUsageRecord, 'id' | 'createdAt'>): FreeUsageRecord {
    const id = `fus_${crypto.randomBytes(6).toString('hex')}`;
    const createdAt = nowIso();
    this.db
      .prepare(
        `INSERT INTO free_usage_log (id, provider_id, model_id, session_id, input_tokens, output_tokens, estimated_cost_usd, free_only_mode, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.providerId,
        input.modelId,
        input.sessionId,
        input.inputTokens,
        input.outputTokens,
        input.estimatedCostUsd,
        input.freeOnlyMode ? 1 : 0,
        input.status,
        createdAt
      );
    return { ...input, id, createdAt };
  }

  countRequestsInWindow(providerId: string | null, windowHours: number): number {
    const cutoff = new Date(Date.now() - windowHours * 3600 * 1000).toISOString();
    if (providerId) {
      const row = this.db
        .prepare('SELECT COUNT(*) as c FROM free_usage_log WHERE provider_id = ? AND created_at >= ?')
        .get(providerId, cutoff) as { c: number };
      return Number(row?.c ?? 0);
    }
    const row = this.db
      .prepare('SELECT COUNT(*) as c FROM free_usage_log WHERE created_at >= ?')
      .get(cutoff) as { c: number };
    return Number(row?.c ?? 0);
  }

  // ---- Interactive Artifacts, Versions & Section Comments ----
  listArtifacts(filter?: { sessionId?: string; projectId?: string }): ArtifactRecord[] {
    let rows: Array<Record<string, unknown>>;
    if (filter?.sessionId) {
      rows = this.db
        .prepare('SELECT * FROM artifacts WHERE session_id = ? ORDER BY updated_at DESC, created_at DESC')
        .all(filter.sessionId) as Array<Record<string, unknown>>;
    } else if (filter?.projectId) {
      rows = this.db
        .prepare('SELECT * FROM artifacts WHERE project_id = ? ORDER BY updated_at DESC, created_at DESC')
        .all(filter.projectId) as Array<Record<string, unknown>>;
    } else {
      rows = this.db
        .prepare('SELECT * FROM artifacts ORDER BY updated_at DESC, created_at DESC')
        .all() as Array<Record<string, unknown>>;
    }
    return rows.map((r) => this.mapArtifact(r));
  }

  getArtifact(id: string): ArtifactRecord | null {
    const row = this.db.prepare('SELECT * FROM artifacts WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapArtifact(row) : null;
  }

  createArtifact(input: {
    projectId: string;
    sessionId: string;
    taskId?: string | null;
    type: ArtifactType;
    title: string;
    summary: string;
    contentMarkdown: string;
    simpleExplanation?: string;
    diagrams?: ArtifactDiagram[];
    citations?: ArtifactCitation[];
    status?: ArtifactStatus;
  }): ArtifactRecord {
    const id = `art_${crypto.randomBytes(6).toString('hex')}`;
    const ts = nowIso();
    const diagrams = input.diagrams ?? [];
    const citations = input.citations ?? [];
    const status: ArtifactStatus = input.status ?? 'awaiting_review';
    const simpleExplanation = input.simpleExplanation ?? '';

    this.db
      .prepare(
        `INSERT INTO artifacts (
          id, project_id, session_id, task_id, type, title, summary,
          content_markdown, simple_explanation, diagrams_json, citations_json,
          status, version, exported_path, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, NULL, ?, ?)`
      )
      .run(
        id,
        input.projectId,
        input.sessionId,
        input.taskId ?? null,
        input.type,
        input.title.trim() || 'Untitled Artifact',
        input.summary.trim(),
        input.contentMarkdown,
        simpleExplanation,
        JSON.stringify(diagrams),
        JSON.stringify(citations),
        status,
        ts,
        ts
      );

    this.recordArtifactVersion({
      artifactId: id,
      version: 1,
      title: input.title.trim() || 'Untitled Artifact',
      summary: input.summary.trim(),
      contentMarkdown: input.contentMarkdown,
      simpleExplanation,
      diagrams,
      citations,
      changeNote: 'Initial version',
    });

    return this.getArtifact(id)!;
  }

  updateArtifact(
    id: string,
    patch: {
      title?: string;
      summary?: string;
      contentMarkdown?: string;
      simpleExplanation?: string;
      diagrams?: ArtifactDiagram[];
      citations?: ArtifactCitation[];
      status?: ArtifactStatus;
      changeNote?: string;
    }
  ): ArtifactRecord | null {
    const existing = this.getArtifact(id);
    if (!existing) return null;

    const nextVersion = existing.version + 1;
    const title = patch.title !== undefined ? patch.title.trim() || existing.title : existing.title;
    const summary = patch.summary !== undefined ? patch.summary.trim() : existing.summary;
    const contentMarkdown = patch.contentMarkdown ?? existing.contentMarkdown;
    const simpleExplanation = patch.simpleExplanation ?? existing.simpleExplanation;
    const diagrams = patch.diagrams ?? existing.diagrams;
    const citations = patch.citations ?? existing.citations;
    const status = patch.status ?? existing.status;
    const ts = nowIso();

    this.db
      .prepare(
        `UPDATE artifacts SET
          title = ?, summary = ?, content_markdown = ?, simple_explanation = ?,
          diagrams_json = ?, citations_json = ?, status = ?, version = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(
        title,
        summary,
        contentMarkdown,
        simpleExplanation,
        JSON.stringify(diagrams),
        JSON.stringify(citations),
        status,
        nextVersion,
        ts,
        id
      );

    this.recordArtifactVersion({
      artifactId: id,
      version: nextVersion,
      title,
      summary,
      contentMarkdown,
      simpleExplanation,
      diagrams,
      citations,
      changeNote: patch.changeNote?.trim() || `Revision v${nextVersion}`,
    });

    return this.getArtifact(id);
  }

  updateArtifactStatus(id: string, status: ArtifactStatus): ArtifactRecord | null {
    const existing = this.getArtifact(id);
    if (!existing) return null;
    this.db
      .prepare('UPDATE artifacts SET status = ?, updated_at = ? WHERE id = ?')
      .run(status, nowIso(), id);
    return this.getArtifact(id);
  }

  markArtifactExported(id: string, exportedPath: string): ArtifactRecord | null {
    const existing = this.getArtifact(id);
    if (!existing) return null;
    this.db
      .prepare('UPDATE artifacts SET exported_path = ?, updated_at = ? WHERE id = ?')
      .run(exportedPath, nowIso(), id);
    return this.getArtifact(id);
  }

  private recordArtifactVersion(input: Omit<ArtifactVersion, 'id' | 'createdAt'>): void {
    const id = `arv_${crypto.randomBytes(6).toString('hex')}`;
    this.db
      .prepare(
        `INSERT INTO artifact_versions (
          id, artifact_id, version, title, summary, content_markdown,
          simple_explanation, diagrams_json, citations_json, change_note, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.artifactId,
        input.version,
        input.title,
        input.summary,
        input.contentMarkdown,
        input.simpleExplanation,
        JSON.stringify(input.diagrams),
        JSON.stringify(input.citations),
        input.changeNote,
        nowIso()
      );
  }

  listArtifactVersions(artifactId: string): ArtifactVersion[] {
    const rows = this.db
      .prepare('SELECT * FROM artifact_versions WHERE artifact_id = ? ORDER BY version DESC')
      .all(artifactId) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      artifactId: String(r.artifact_id),
      version: Number(r.version ?? 1),
      title: String(r.title),
      summary: String(r.summary ?? ''),
      contentMarkdown: String(r.content_markdown ?? ''),
      simpleExplanation: String(r.simple_explanation ?? ''),
      diagrams: this.safeParseJson<ArtifactDiagram[]>(r.diagrams_json, []),
      citations: this.safeParseJson<ArtifactCitation[]>(r.citations_json, []),
      changeNote: String(r.change_note ?? ''),
      createdAt: String(r.created_at),
    }));
  }

  listArtifactComments(artifactId: string): ArtifactComment[] {
    const rows = this.db
      .prepare('SELECT * FROM artifact_comments WHERE artifact_id = ? ORDER BY created_at ASC')
      .all(artifactId) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      artifactId: String(r.artifact_id),
      sectionId: String(r.section_id),
      sectionTitle: String(r.section_title),
      content: String(r.content),
      author: String(r.author) === 'agent' ? 'agent' : 'user',
      resolved: Boolean(r.resolved),
      createdAt: String(r.created_at),
    }));
  }

  addArtifactComment(input: {
    artifactId: string;
    sectionId: string;
    sectionTitle: string;
    content: string;
    author?: 'user' | 'agent';
  }): ArtifactComment {
    const id = `acm_${crypto.randomBytes(6).toString('hex')}`;
    const createdAt = nowIso();
    const author = input.author ?? 'user';
    this.db
      .prepare(
        `INSERT INTO artifact_comments (id, artifact_id, section_id, section_title, content, author, resolved, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 0, ?)`
      )
      .run(id, input.artifactId, input.sectionId, input.sectionTitle, input.content.trim(), author, createdAt);
    return {
      id,
      artifactId: input.artifactId,
      sectionId: input.sectionId,
      sectionTitle: input.sectionTitle,
      content: input.content.trim(),
      author,
      resolved: false,
      createdAt,
    };
  }

  resolveArtifactComment(commentId: string, resolved = true): boolean {
    const res = this.db
      .prepare('UPDATE artifact_comments SET resolved = ? WHERE id = ?')
      .run(resolved ? 1 : 0, commentId);
    return Number(res.changes) > 0;
  }

  private safeParseJson<T>(raw: unknown, fallback: T): T {
    if (typeof raw !== 'string' || !raw.trim()) return fallback;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return fallback;
    }
  }

  private mapArtifact(r: Record<string, unknown>): ArtifactRecord {
    const id = String(r.id);
    return {
      id,
      projectId: String(r.project_id),
      sessionId: String(r.session_id),
      taskId: r.task_id ? String(r.task_id) : null,
      type: String(r.type) as ArtifactType,
      title: String(r.title),
      summary: String(r.summary ?? ''),
      contentMarkdown: String(r.content_markdown ?? ''),
      simpleExplanation: String(r.simple_explanation ?? ''),
      diagrams: this.safeParseJson<ArtifactDiagram[]>(r.diagrams_json, []),
      citations: this.safeParseJson<ArtifactCitation[]>(r.citations_json, []),
      status: String(r.status) as ArtifactStatus,
      version: Number(r.version ?? 1),
      exportedPath: r.exported_path ? String(r.exported_path) : null,
      comments: this.listArtifactComments(id),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    };
  }

  // ---- Web Research Provider Quota Tracking ----
  private currentMonthKey(): string {
    const d = new Date();
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
  }

  incrementResearchUsage(providerId: ResearchProviderId, delta = 1): number {
    const monthKey = this.currentMonthKey();
    const id = `rpu_${providerId}_${monthKey}`;
    const ts = nowIso();
    this.db
      .prepare(
        `INSERT INTO research_provider_usage (id, provider_id, month_key, request_count, last_used_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(provider_id, month_key) DO UPDATE SET
           request_count = request_count + excluded.request_count,
           last_used_at = excluded.last_used_at`
      )
      .run(id, providerId, monthKey, delta, ts);
    return this.getResearchUsageThisMonth(providerId);
  }

  getResearchUsageThisMonth(providerId: ResearchProviderId): number {
    const row = this.db
      .prepare('SELECT request_count FROM research_provider_usage WHERE provider_id = ? AND month_key = ?')
      .get(providerId, this.currentMonthKey()) as { request_count?: number } | undefined;
    return Number(row?.request_count ?? 0);
  }

  getAllResearchUsageThisMonth(): Record<string, number> {
    const rows = this.db
      .prepare('SELECT provider_id, request_count FROM research_provider_usage WHERE month_key = ?')
      .all(this.currentMonthKey()) as Array<{ provider_id: string; request_count: number }>;
    const map: Record<string, number> = {};
    for (const r of rows) {
      map[String(r.provider_id)] = Number(r.request_count ?? 0);
    }
    return map;
  }
}
