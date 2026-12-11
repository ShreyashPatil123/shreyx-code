import { EventEmitter } from 'node:events';
import crypto from 'node:crypto';
import type { ShreyXDatabase } from './db';
import type { ProviderRegistry } from './providers/registry';
import type { CanonicalMessage, CanonicalToolCall } from './providers/types';
import { selectModelWithSelfHealing } from './selfHealer';
import {
  classifyCompletionError,
  findSoonestCooldownCandidate,
  isTightTpmProvider,
  selectNextFailoverCandidate,
} from './failover';
import { compactLoopMessages, flattenToolHistoryToText } from './providers/historySanitizer';
import { sanitizeToolResultSnippet } from './contextEngine';
import { CORE_TOOL_DEFINITIONS, ToolEngine, type DelegateSubtaskSpec, type ToolExecutionResult } from './toolEngine';
import type { AgentRole, PermissionMode, SubagentActivityEntry, SubagentCheckEntry, SubagentRun } from './types';

export const ROLE_TOOL_PERMISSIONS: Record<AgentRole, string[]> = {
  orchestrator: ['list_files', 'read_file', 'read_files', 'search_code', 'git_status', 'git_diff', 'git_log', 'update_plan'],
  planner: ['list_files', 'read_file', 'read_files', 'search_code', 'git_status', 'git_log', 'update_plan'],
  architect: ['list_files', 'read_file', 'read_files', 'search_code', 'git_status', 'git_diff', 'git_log'],
  researcher: ['list_files', 'read_file', 'read_files', 'search_code', 'git_log', 'search_web', 'fetch_url', 'search_documentation'],
  developer: ['list_files', 'read_file', 'read_files', 'search_code', 'write_file', 'edit_file', 'run_command', 'git_status', 'git_diff'],
  debugger: ['list_files', 'read_file', 'read_files', 'search_code', 'edit_file', 'write_file', 'run_command', 'git_diff', 'git_log'],
  tester: ['list_files', 'read_file', 'read_files', 'search_code', 'write_file', 'edit_file', 'run_command'],
  code_reviewer: ['list_files', 'read_file', 'read_files', 'search_code', 'git_status', 'git_diff', 'git_log'],
  security_reviewer: ['list_files', 'read_file', 'read_files', 'search_code', 'git_diff'],
  ui_reviewer: ['list_files', 'read_file', 'read_files', 'search_code', 'git_diff'],
};

const ROLE_DESCRIPTIONS: Record<AgentRole, string> = {
  orchestrator: 'Coordinate work, decompose goals, and integrate verified outputs.',
  planner: 'Inspect requirements and design a minimal, ordered implementation plan.',
  architect: 'Evaluate module boundaries, dependencies, and technical trade-offs.',
  researcher: 'Investigate codebase usage, dependencies, APIs, and technical constraints.',
  developer: 'Implement clean, modular, production-ready code changes inside your owned folder/files.',
  debugger: 'Reproduce failures, trace root causes, and verify fixes.',
  tester: 'Write deterministic tests and validate behavior without regressions.',
  code_reviewer: 'Independently audit diffs for correctness, edge cases, and maintainability.',
  security_reviewer: 'Inspect security boundaries, input validation, path confinement, and secrets hygiene.',
  ui_reviewer: 'Evaluate UI clarity, accessibility, responsiveness, and visual consistency.',
};

const READ_ONLY_PARALLEL_TOOLS = new Set([
  'list_files',
  'read_file',
  'read_files',
  'search_code',
  'git_status',
  'git_diff',
  'git_log',
  'search_web',
  'fetch_url',
  'search_documentation',
]);

export interface SubagentStreamEvent {
  type: 'subagent_updated' | 'subagent_merged';
  sessionId: string;
  payload: unknown;
  timestamp: string;
}

function normalizeScopePath(p: string): string {
  return p.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '').toLowerCase();
}

function scopesOverlap(a: string, b: string): boolean {
  const na = normalizeScopePath(a);
  const nb = normalizeScopePath(b);
  if (!na || !nb) return false;
  return na === nb || na.startsWith(`${nb}/`) || nb.startsWith(`${na}/`);
}

function summarizeStepLabel(tc: CanonicalToolCall): string {
  const target =
    tc.arguments?.path ??
    tc.arguments?.directory ??
    tc.arguments?.cwd ??
    tc.arguments?.command ??
    tc.arguments?.query ??
    (Array.isArray(tc.arguments?.paths) ? `${tc.arguments.paths.length} files` : '');
  const str = typeof target === 'string' && target.trim() ? target.trim().replace(/\s+/g, ' ') : '';
  return str ? `${tc.name}: ${str.length > 56 ? `${str.slice(0, 53)}...` : str}` : tc.name;
}

export class SubagentOrchestrator extends EventEmitter {
  private activeControllers = new Map<string, AbortController>();
  private fileLocks = new Map<string, string>(); // scopePath -> subagentId
  private getCooldownIdsExternal: (() => Set<string>) | null = null;
  private getCooldownMapExternal: (() => Map<string, number>) | null = null;
  private markCooldownExternal: ((modelId: string, cooldownMs: number) => void) | null = null;
  readonly maxConcurrency = 3;
  readonly maxDepth = 2;

  constructor(
    private db: ShreyXDatabase,
    private registry: ProviderRegistry,
    private toolEngine: ToolEngine
  ) {
    super();
  }

  /**
   * Shares live per-model cooldown state with AgentCore so workers avoid overloaded models
   * and immediately propagate 429/overload cooldowns back to the coordinator.
   */
  setCooldownCoordinator(coordinator: {
    getCooldownModelIds: () => Set<string>;
    getCooldownMap?: () => Map<string, number>;
    markModelCooldown: (modelId: string, cooldownMs: number) => void;
  }): void {
    this.getCooldownIdsExternal = coordinator.getCooldownModelIds;
    this.getCooldownMapExternal = coordinator.getCooldownMap ?? null;
    this.markCooldownExternal = coordinator.markModelCooldown;
  }

  private emitSubagentEvent(sessionId: string, type: SubagentStreamEvent['type'], payload: unknown): void {
    this.emit('subagent_event', {
      type,
      sessionId,
      payload,
      timestamp: new Date().toISOString(),
    } satisfies SubagentStreamEvent);
  }

  getLockedFilesExcluding(subagentId: string): Set<string> {
    const locked = new Set<string>();
    for (const [file, owner] of this.fileLocks.entries()) {
      if (owner !== subagentId) locked.add(file);
    }
    return locked;
  }

  cancelSubagent(subagentId: string): boolean {
    const ctrl = this.activeControllers.get(subagentId);
    if (ctrl) {
      ctrl.abort();
      this.activeControllers.delete(subagentId);
    }
    this.releaseLocks(subagentId);
    const updated = this.db.updateSubagent(subagentId, {
      status: 'cancelled',
      liveStep: 'Cancelled',
      outputSummary: 'Cancelled by user.',
    });
    if (updated) {
      this.emitSubagentEvent(updated.sessionId, 'subagent_updated', updated);
    }
    return Boolean(updated);
  }

  cancelSessionSubagents(sessionId: string): void {
    const subs = this.db.listSubagents(sessionId);
    for (const s of subs) {
      if (s.status === 'running' || s.status === 'queued') {
        this.cancelSubagent(s.id);
      }
    }
  }

  private releaseLocks(subagentId: string): void {
    for (const [file, owner] of this.fileLocks.entries()) {
      if (owner === subagentId) {
        this.fileLocks.delete(file);
      }
    }
  }

  private waitCancellable(ms: number, signal?: AbortSignal): Promise<void> {
    if (ms <= 0 || signal?.aborted) return Promise.resolve();
    return new Promise<void>((resolve) => {
      const onAbort = () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        resolve();
      };
      const timer = setTimeout(() => {
        signal?.removeEventListener('abort', onAbort);
        resolve();
      }, ms);
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }

  /**
   * Manually retries a previously failed or cancelled specialist subagent from its saved scope
   * and prior progress, marking the superseded run clean so stale error cards disappear.
   */
  async retrySubagent(subagentId: string): Promise<SubagentRun> {
    const existing = this.db.getSubagent(subagentId);
    if (!existing) {
      throw new Error(`Subagent "${subagentId}" not found.`);
    }
    const excludeIds = new Set<string>();
    for (const m of this.db.listModels()) {
      if (m.displayName === existing.modelId || m.modelId === existing.modelId) {
        excludeIds.add(m.id);
      }
    }
    const changedList = (existing.changedFiles ?? []).join(', ') || 'none yet';
    const recoveryTask = existing.task.includes('[Retry Recovery]')
      ? existing.task
      : [
          existing.task,
          '',
          `[Retry Recovery]: Continue from current workspace state (files updated previously: ${changedList}). Complete all scoped checks and return a clean summary.`,
        ].join('\n');

    const superseded = this.db.updateSubagent(existing.id, {
      status: 'cancelled',
      liveStep: 'Retried on fresh model',
      mergeSummary: 'Superseded by retry',
    });
    if (superseded) {
      this.emitSubagentEvent(existing.sessionId, 'subagent_updated', superseded);
    }

    const { run, promise } = await this.launchSpecialistInternal({
      sessionId: existing.sessionId,
      role: existing.role,
      title: existing.title,
      batchId: existing.batchId,
      task: recoveryTask,
      targetFiles: existing.lockedFiles,
      depth: existing.depth,
      recordReportMessage: true,
      preferExcludeModelIds: excludeIds,
    });
    void promise;
    return run;
  }

  private resolveSpecialistStepBudget(role: AgentRole): { soft: number; hard: number } {
    if (role === 'developer' || role === 'debugger' || role === 'tester') {
      return { soft: 25, hard: 45 };
    }
    return { soft: 16, hard: 28 };
  }

  async spawnSpecialist(input: {
    sessionId: string;
    role: AgentRole;
    title?: string;
    batchId?: string;
    task: string;
    targetFiles?: string[];
    parentAgentId?: string | null;
    depth?: number;
    permissionMode?: PermissionMode;
    activeRootOverride?: string | null;
    abortSignal?: AbortSignal;
    recordReportMessage?: boolean;
  }): Promise<SubagentRun> {
    const { run, promise } = await this.launchSpecialistInternal(input);
    void promise;
    return run;
  }

  /**
   * Fans out up to 3 specialist subagents in parallel with disjoint folder/file scopes,
   * waits via Promise.allSettled, compresses raw tool traces inside each worker, and merges
   * clean structured synthesis packets back to the parent coordinator.
   */
  async runBatchAndMerge(input: {
    sessionId: string;
    tasks: DelegateSubtaskSpec[];
    permissionMode?: PermissionMode;
    activeRootOverride?: string | null;
    abortSignal?: AbortSignal;
  }): Promise<{ ok: boolean; output: string; batchId: string; runs: SubagentRun[] }> {
    const batchId = `batch_${crypto.randomBytes(4).toString('hex')}`;
    const selectedTasks = input.tasks.slice(0, this.maxConcurrency);
    const launchedPromises: Array<Promise<SubagentRun>> = [];
    const launchErrors: string[] = [];
    const batchChosenModelDbIds = new Set<string>();

    for (const spec of selectedTasks) {
      try {
        const { run, promise } = await this.launchSpecialistInternal({
          sessionId: input.sessionId,
          role: spec.role,
          title: spec.title,
          batchId,
          task: spec.task,
          targetFiles: spec.targetFiles ?? [],
          permissionMode: input.permissionMode ?? 'auto',
          activeRootOverride: input.activeRootOverride,
          abortSignal: input.abortSignal,
          recordReportMessage: false,
          preferExcludeModelIds: new Set(batchChosenModelDbIds),
        });
        // Track chosen model so sibling workers spread onto distinct models when alternatives exist
        for (const m of this.db.listModels()) {
          if (m.displayName === run.modelId || m.modelId === run.modelId) {
            batchChosenModelDbIds.add(m.id);
          }
        }
        launchedPromises.push(promise);
      } catch (err) {
        launchErrors.push(`Worker "${spec.title || spec.role}" could not start: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    const settled = await Promise.allSettled(launchedPromises);
    const finishedRuns: SubagentRun[] = settled.map((res, idx) => {
      if (res.status === 'fulfilled') return res.value;
      const spec = selectedTasks[idx];
      return {
        id: `sub_err_${idx}`,
        sessionId: input.sessionId,
        parentAgentId: null,
        role: spec?.role ?? 'developer',
        title: spec?.title,
        batchId,
        task: spec?.task ?? '',
        modelId: 'unknown',
        allowedTools: [],
        depth: 1,
        status: 'failed',
        outputSummary: res.reason instanceof Error ? res.reason.message : 'Worker crashed unexpectedly.',
        lockedFiles: spec?.targetFiles ?? [],
        inputTokens: 0,
        outputTokens: 0,
        changedFiles: [],
        checksRun: [],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
    });

    // Automatically recover workers that failed due to transient rate-limit / overload / timeout errors
    const retryableEntries = finishedRuns
      .map((run, idx) => ({ run, idx }))
      .filter(
        ({ run }) =>
          run.status === 'failed' &&
          !input.abortSignal?.aborted &&
          classifyCompletionError(run.outputSummary, false).retryableWithFailover
      );

    if (retryableEntries.length > 0 && !input.abortSignal?.aborted) {
      await this.waitCancellable(2_500, input.abortSignal);
      const retryPromises: Array<Promise<{ idx: number; run: SubagentRun }>> = [];
      for (const { run: failedRun, idx } of retryableEntries) {
        if (input.abortSignal?.aborted) break;
        const spec = selectedTasks[idx];
        const excludeIds = new Set<string>(batchChosenModelDbIds);
        for (const m of this.db.listModels()) {
          if (m.displayName === failedRun.modelId || m.modelId === failedRun.modelId) {
            excludeIds.add(m.id);
          }
        }
        const changedList = (failedRun.changedFiles ?? []).join(', ') || 'none yet';
        const checksList =
          (failedRun.checksRun ?? []).map((c) => `${c.passed ? 'PASS' : 'FAIL'}: ${c.command}`).join('; ') || 'none yet';
        const recoveryTask = [
          spec?.task ?? failedRun.task,
          '',
          `[Auto-Retry Recovery]: The previous attempt hit a temporary provider error (${failedRun.outputSummary.slice(0, 140)}). Files already updated: ${changedList}. Checks already run: ${checksList}. Continue cleanly from current workspace state without repeating completed edits.`,
        ].join('\n');

        try {
          if (!failedRun.id.startsWith('sub_err_')) {
            const superseded = this.db.updateSubagent(failedRun.id, {
              status: 'cancelled',
              liveStep: 'Auto-retrying on fresh model...',
              mergeSummary: 'Automatically retried after transient error',
            });
            if (superseded) {
              this.emitSubagentEvent(input.sessionId, 'subagent_updated', superseded);
            }
          }
          const { run: nextRun, promise } = await this.launchSpecialistInternal({
            sessionId: input.sessionId,
            role: failedRun.role,
            title: failedRun.title,
            batchId,
            task: recoveryTask,
            targetFiles: spec?.targetFiles ?? failedRun.lockedFiles,
            permissionMode: input.permissionMode ?? 'auto',
            activeRootOverride: input.activeRootOverride,
            abortSignal: input.abortSignal,
            recordReportMessage: false,
            preferExcludeModelIds: excludeIds,
          });
          for (const m of this.db.listModels()) {
            if (m.displayName === nextRun.modelId || m.modelId === nextRun.modelId) {
              batchChosenModelDbIds.add(m.id);
            }
          }
          retryPromises.push(promise.then((resolved) => ({ idx, run: resolved })));
        } catch {
          // Keep original failed entry if recovery cannot launch
        }
      }

      const retrySettled = await Promise.allSettled(retryPromises);
      for (const res of retrySettled) {
        if (res.status === 'fulfilled') {
          finishedRuns[res.value.idx] = res.value.run;
        }
      }
    }

    const unionChangedFiles = Array.from(
      new Set(finishedRuns.flatMap((r) => r.changedFiles ?? []))
    );
    const totalChecks = finishedRuns.reduce((sum, r) => sum + (r.checksRun?.length ?? 0), 0);
    const passedChecks = finishedRuns.reduce(
      (sum, r) => sum + (r.checksRun?.filter((c) => c.passed).length ?? 0),
      0
    );
    const completedCount = finishedRuns.filter((r) => r.status === 'completed').length;
    const mergeSummary = `Merged ${finishedRuns.length} subagent report(s) (${completedCount} completed) · ${unionChangedFiles.length} file(s) changed · ${passedChecks}/${totalChecks} checks passed`;

    for (const run of finishedRuns) {
      if (!run.id.startsWith('sub_err_')) {
        const updated = this.db.updateSubagent(run.id, { mergeSummary });
        if (updated) {
          this.emitSubagentEvent(input.sessionId, 'subagent_updated', updated);
        }
      }
    }

    this.emitSubagentEvent(input.sessionId, 'subagent_merged', {
      batchId,
      subagentIds: finishedRuns.map((r) => r.id),
      changedFiles: unionChangedFiles,
      passedChecks,
      totalChecks,
      summary: mergeSummary,
    });

    const packetBlocks = finishedRuns.map((run, idx) => {
      const filesList = (run.changedFiles ?? []).length > 0 ? run.changedFiles!.join(', ') : 'none';
      const checksList =
        (run.checksRun ?? []).length > 0
          ? run.checksRun!.map((c) => `${c.passed ? 'PASS' : 'FAIL'}: \`${c.command}\` (${c.summary.slice(0, 120)})`).join('; ')
          : 'none run';
      return [
        `### Worker ${idx + 1}: ${run.title || run.role} (${run.role}) — ${run.status.toUpperCase()}`,
        `- Model: ${run.modelId} · Steps: ${run.stepCount ?? 0}/${run.maxSteps ?? 20} · Duration: ${run.durationMs ? `${(run.durationMs / 1000).toFixed(1)}s` : 'n/a'}`,
        `- Files modified/created: ${filesList}`,
        `- Verification checks: ${checksList}`,
        `- Distilled report:\n${run.outputSummary}`,
      ].join('\n');
    });

    const coordinatorOutput = [
      `[Merged Parallel Subagent Results — ${mergeSummary}]`,
      ...launchErrors,
      ...packetBlocks,
      'Next coordinator action: Wire any shared cross-module imports/configs across these deliverables and run end-to-end verification before concluding.',
    ]
      .filter(Boolean)
      .join('\n\n');

    return {
      ok: completedCount > 0 || launchErrors.length === 0,
      output: coordinatorOutput,
      batchId,
      runs: finishedRuns,
    };
  }

  private async launchSpecialistInternal(input: {
    sessionId: string;
    role: AgentRole;
    title?: string;
    batchId?: string;
    task: string;
    targetFiles?: string[];
    parentAgentId?: string | null;
    depth?: number;
    permissionMode?: PermissionMode;
    activeRootOverride?: string | null;
    abortSignal?: AbortSignal;
    recordReportMessage?: boolean;
    preferExcludeModelIds?: Set<string>;
  }): Promise<{ run: SubagentRun; promise: Promise<SubagentRun> }> {
    const session = this.db.getSession(input.sessionId);
    if (!session) throw new Error(`Session "${input.sessionId}" not found.`);
    const project = this.db.getProject(session.projectId);
    if (!project) throw new Error(`Project "${session.projectId}" not found.`);

    const depth = input.depth ?? 1;
    if (depth > this.maxDepth) {
      throw new Error(`Delegation depth limit (${this.maxDepth}) exceeded.`);
    }
    if (this.activeControllers.size >= this.maxConcurrency) {
      throw new Error(`Subagent concurrency limit (${this.maxConcurrency}) reached. Wait for an active agent to finish.`);
    }

    const targetFiles = input.targetFiles ?? [];
    for (const f of targetFiles) {
      for (const [lockedScope, ownerId] of this.fileLocks.entries()) {
        if (scopesOverlap(f, lockedScope)) {
          throw new Error(`Conflict prevention: "${f}" overlaps scope "${lockedScope}" owned by active subagent ${ownerId}.`);
        }
      }
    }

    const routingPolicy = this.db.getRoutingPolicy();
    const providers = this.db.listProviders();
    const taskTier =
      input.role === 'architect' || input.role === 'security_reviewer' ? 'planning' : 'fast_execution';
    const cooldownIds = this.getCooldownIdsExternal ? this.getCooldownIdsExternal() : new Set<string>();
    const combinedExcludes = new Set(cooldownIds);
    if (input.preferExcludeModelIds) {
      for (const id of input.preferExcludeModelIds) combinedExcludes.add(id);
    }
    const healed = selectModelWithSelfHealing({
      providers,
      policy: routingPolicy,
      request: {
        role: input.role,
        taskTier,
        requireToolCalling: true,
        modeOverride: project.settings?.routingModeOverride ?? session.routingMode,
        manualModelIdOverride: project.settings?.preferredModelId ?? null,
        exhaustedProviderIds: this.db.getActiveExhaustedProviderIds(),
        excludeModelIds: combinedExcludes,
      },
      cooldownUntilByModelId: this.getCooldownMapExternal ? this.getCooldownMapExternal() : undefined,
      exhaustedUntilByProviderId: this.db.getActiveExhaustedProviderExpirations(),
    });
    const decision = healed.decision;

    const allowedTools = ROLE_TOOL_PERMISSIONS[input.role] ?? ROLE_TOOL_PERMISSIONS.researcher;
    const budget = this.resolveSpecialistStepBudget(input.role);
    const maxSteps = budget.soft;
    const subagent = this.db.createSubagent({
      sessionId: input.sessionId,
      parentAgentId: input.parentAgentId ?? null,
      role: input.role,
      title: input.title,
      batchId: input.batchId,
      task: input.task,
      modelId: decision.selectedModel.displayName,
      allowedTools,
      depth,
      status: 'running',
      outputSummary: '',
      lockedFiles: targetFiles,
      inputTokens: 0,
      outputTokens: 0,
      liveStep: 'Starting specialist worker...',
      stepCount: 0,
      maxSteps,
      changedFiles: [],
      checksRun: [],
      recentActivities: [],
    });

    for (const f of targetFiles) {
      this.fileLocks.set(f, subagent.id);
    }

    const controller = new AbortController();
    this.activeControllers.set(subagent.id, controller);
    if (input.abortSignal) {
      if (input.abortSignal.aborted) {
        controller.abort();
      } else {
        input.abortSignal.addEventListener('abort', () => controller.abort(), { once: true });
      }
    }

    this.emitSubagentEvent(input.sessionId, 'subagent_updated', subagent);

    const promise = this.executeSpecialist(subagent, project, decision, allowedTools, controller, {
      permissionMode: input.permissionMode ?? session.permissionMode ?? 'auto',
      activeRootOverride: input.activeRootOverride,
      recordReportMessage: input.recordReportMessage !== false,
    });

    return { run: subagent, promise };
  }

  private async executeSpecialist(
    subagent: SubagentRun,
    project: NonNullable<ReturnType<ShreyXDatabase['getProject']>>,
    initialDecision: ReturnType<typeof selectModelWithSelfHealing>['decision'],
    allowedTools: string[],
    controller: AbortController,
    opts: {
      permissionMode: PermissionMode;
      activeRootOverride?: string | null;
      recordReportMessage: boolean;
    }
  ): Promise<SubagentRun> {
    const startWall = Date.now();
    const budget = this.resolveSpecialistStepBudget(subagent.role);
    let effectiveMaxSteps = Math.max(subagent.maxSteps ?? budget.soft, budget.soft);
    const hardMaxSteps = Math.max(effectiveMaxSteps, budget.hard);
    let decision = initialDecision;
    const taskTier =
      subagent.role === 'architect' || subagent.role === 'security_reviewer' ? 'planning' : 'fast_execution';
    const tools = CORE_TOOL_DEFINITIONS.filter((t) => allowedTools.includes(t.name));
    const scopeHint =
      subagent.lockedFiles.length > 0
        ? `Owned workspace scope (restrict writes strictly here): ${subagent.lockedFiles.join(', ')}`
        : 'Read/edit only files required for your assigned task.';
    const windowsHint =
      process.platform === 'win32'
        ? 'OS Hint: Running on Windows. Pass `cwd` on `run_command` and execute native Windows commands directly instead of `wsl ... /mnt/c/...` whenever native tools work.'
        : '';

    const systemPrompt = [
      `You are a specialist "${subagent.role}" subagent in ShreyX Code.`,
      `Role mandate: ${ROLE_DESCRIPTIONS[subagent.role]}`,
      `Workspace: ${project.name} (${opts.activeRootOverride || project.rootPath})`,
      scopeHint,
      windowsHint,
      `Permitted tools: ${allowedTools.join(', ')}`,
      'Efficiency rules: Batch related read_files / write_file calls in parallel in one turn; NEVER re-read unchanged files or run inline `python -c` / `node -e` / `findstr` grep scripts (they can block on script safety or syntax — use `read_file`, `search_code`, and direct project commands like `pytest` or `npm test`); complete your edits and verification checks cleanly and return a concise technical summary.',
    ]
      .filter(Boolean)
      .join('\n');

    let messages: CanonicalMessage[] = [{ role: 'user', content: subagent.task }];
    let totalIn = 0;
    let totalOut = 0;
    const changedFiles = new Set<string>();
    const checksRun: SubagentCheckEntry[] = [];
    let recentActivities: SubagentActivityEntry[] = [];
    const readCache = new Set<string>();
    let lastProgressStep = 0;
    let consecutiveNoProgressSteps = 0;
    let budgetWarningInjected = false;
    let stepsExecuted = 0;

    const pushSubUpdate = (patch: Parameters<ShreyXDatabase['updateSubagent']>[1]) => {
      const updated = this.db.updateSubagent(subagent.id, {
        ...patch,
        durationMs: Date.now() - startWall,
        changedFiles: Array.from(changedFiles),
        checksRun: checksRun.slice(-10),
        recentActivities: recentActivities.slice(-12),
      });
      if (updated) {
        this.emitSubagentEvent(subagent.sessionId, 'subagent_updated', updated);
      }
      return updated;
    };

    try {
      for (let step = 1; step <= effectiveMaxSteps; step++) {
        stepsExecuted = step;
        if (controller.signal.aborted) {
          return (
            pushSubUpdate({
              status: 'cancelled',
              liveStep: 'Cancelled',
              stepCount: step - 1,
              outputSummary: 'Cancelled before completion.',
              inputTokens: totalIn,
              outputTokens: totalOut,
            }) ?? subagent
          );
        }

        // Extend step budget dynamically when making real file/test progress, or warn cleanly 3 steps before cutoff
        if (step >= effectiveMaxSteps - 2) {
          if (effectiveMaxSteps < hardMaxSteps && step - lastProgressStep <= 5) {
            effectiveMaxSteps = Math.min(hardMaxSteps, effectiveMaxSteps + 10);
            budgetWarningInjected = false;
            pushSubUpdate({
              maxSteps: effectiveMaxSteps,
              liveStep: `Extended step budget to ${effectiveMaxSteps} (active progress)`,
              stepCount: step - 1,
              inputTokens: totalIn,
              outputTokens: totalOut,
            });
          } else if (!budgetWarningInjected) {
            budgetWarningInjected = true;
            messages.push({
              role: 'user',
              content: `[Step Budget Notice]: You have ${effectiveMaxSteps - step + 1} step(s) left. Run any final verification command or write your complete summary now instead of reading additional files.`,
            });
          }
        }

        const tight = isTightTpmProvider(decision.provider);
        const compacted = compactLoopMessages(messages, tight ? 2600 : 9500, { keepFreshCount: tight ? 4 : 6 });
        if (compacted.compacted) messages = compacted.messages;

        const triedModels = new Set<string>();
        let res = null;
        for (let attempt = 1; attempt <= 6; attempt++) {
          triedModels.add(decision.selectedModel.id);
          try {
            res = await this.registry.complete({
              model: decision.selectedModel,
              provider: decision.provider,
              systemPrompt,
              messages,
              tools,
              reasoningEffort: step === 1 ? 'medium' : 'low',
              signal: controller.signal,
            });
            this.db.updateModelObservedLatency(decision.selectedModel.id, res.latencyMs);
            break;
          } catch (err) {
            if (controller.signal.aborted) throw err;
            const cls = classifyCompletionError(err, false);
            if (cls.kind === 'rate_limit_tpm' || cls.kind === 'transient_overload' || cls.kind === 'timeout') {
              const cdMs = cls.retryAfterMs ?? (cls.kind === 'rate_limit_tpm' ? 30_000 : 18_000);
              this.markCooldownExternal?.(decision.selectedModel.id, cdMs);
            } else if (cls.kind === 'model_incompatible') {
              this.markCooldownExternal?.(decision.selectedModel.id, cls.retryAfterMs ?? 30 * 60 * 1000);
            }
            if (cls.shouldCompactHistory) {
              messages = compactLoopMessages(messages, 1800, { keepFreshCount: 4 }).messages;
            }
            if (cls.shouldFlattenHistory) {
              messages = flattenToolHistoryToText(messages);
            }
            const sharedCooldownIds = this.getCooldownIdsExternal
              ? this.getCooldownIdsExternal()
              : new Set<string>();
            const fallback = selectNextFailoverCandidate({
              providers: this.db.listProviders(),
              currentProviderId: decision.provider.id,
              triedModelIds: triedModels,
              cooldownModelIds: sharedCooldownIds,
              exhaustedProviderIds: this.db.getActiveExhaustedProviderIds(),
              requireToolCalling: true,
              effectiveMode: project.settings?.routingModeOverride ?? 'best-available',
              freeOnlyActive: Boolean(this.db.getRoutingPolicy().freeOnlyEnforced),
              preferDifferentProvider: cls.retryableWithFailover,
              taskTier,
            });
            if (attempt < 6 && fallback) {
              if (cls.kind === 'rate_limit_tpm' || cls.kind === 'transient_overload') {
                await this.waitCancellable(350 * attempt, controller.signal);
              }
              decision = {
                ...decision,
                provider: fallback.provider,
                selectedModel: fallback.model,
              };
              pushSubUpdate({
                modelId: decision.selectedModel.displayName,
                liveStep: `Switching to ${decision.selectedModel.displayName}...`,
                stepCount: step - 1,
              });
              continue;
            }
            // If all healthy models temporarily throttled, wait briefly for the soonest cooling-down model
            if (attempt < 6 && cls.retryableWithFailover) {
              const cooldownMap = this.getCooldownMapExternal ? this.getCooldownMapExternal() : new Map<string, number>();
              const recovered = findSoonestCooldownCandidate({
                providers: this.db.listProviders(),
                cooldownUntilByModelId: cooldownMap,
                maxWaitMs: 30_000,
                exhaustedProviderIds: this.db.getActiveExhaustedProviderIds(),
                requireToolCalling: true,
                effectiveMode: project.settings?.routingModeOverride ?? 'best-available',
                freeOnlyActive: Boolean(this.db.getRoutingPolicy().freeOnlyEnforced),
              });
              const waitMs = recovered ? Math.min(recovered.waitMs, 15_000) : 2_500;
              pushSubUpdate({
                liveStep: `Waiting ${(waitMs / 1000).toFixed(0)}s for model capacity...`,
                stepCount: step - 1,
              });
              await this.waitCancellable(waitMs, controller.signal);
              if (controller.signal.aborted) throw err;
              triedModels.clear();
              if (recovered) {
                decision = {
                  ...decision,
                  provider: recovered.provider,
                  selectedModel: recovered.model,
                };
              }
              continue;
            }
            throw err;
          }
        }
        if (!res) break;

        totalIn += res.inputTokens;
        totalOut += res.outputTokens;

        if (!res.toolCalls || res.toolCalls.length === 0) {
          const summary = sanitizeToolResultSnippet(res.text.trim(), 1600) || 'Specialist completed without findings.';
          const finalRun =
            pushSubUpdate({
              status: 'completed',
              liveStep: 'Completed',
              stepCount: step,
              outputSummary: summary,
              inputTokens: totalIn,
              outputTokens: totalOut,
            }) ?? subagent;
          if (opts.recordReportMessage) {
            this.db.addMessage({
              sessionId: subagent.sessionId,
              role: 'assistant',
              agentRole: subagent.role,
              phase: 'evaluate',
              content: `[Subagent ${subagent.title || subagent.role} Report]\n${summary}`,
              modelUsed: decision.selectedModel.displayName,
            });
          }
          return finalRun;
        }

        messages.push({
          role: 'assistant',
          content: res.text,
          toolCalls: res.toolCalls,
          rawProviderContent: res.rawProviderContent,
        });

        pushSubUpdate({
          liveStep: `Step ${step}/${effectiveMaxSteps}: ${res.toolCalls.map(summarizeStepLabel).slice(0, 2).join(', ')}`,
          stepCount: step,
          maxSteps: effectiveMaxSteps,
          inputTokens: totalIn,
          outputTokens: totalOut,
        });

        const executeOne = async (tc: CanonicalToolCall): Promise<{ tc: CanonicalToolCall; toolRes: ToolExecutionResult }> => {
          if (
            tc.name === 'read_file' &&
            tc.arguments?.startLine === undefined &&
            tc.arguments?.endLine === undefined &&
            typeof tc.arguments?.path === 'string'
          ) {
            const normRead = normalizeScopePath(tc.arguments.path);
            if (normRead && readCache.has(normRead)) {
              return {
                tc,
                toolRes: {
                  ok: true,
                  output: `[Cached in worker context]: "${tc.arguments.path}" was already read earlier and has not been modified since. Use your earlier read rather than re-reading.`,
                  durationMs: 0,
                },
              };
            }
          }

          const actId = `sa_${Date.now()}_${Math.random().toString(16).slice(2, 6)}`;
          const label = summarizeStepLabel(tc);
          recentActivities = [
            ...recentActivities.slice(-11),
            {
              id: actId,
              toolName: tc.name,
              label,
              status: 'running',
              timestamp: new Date().toISOString(),
            },
          ];
          const toolRes = await this.toolEngine.execute(tc.name, tc.arguments, {
            project,
            sessionId: subagent.sessionId,
            agentRole: subagent.role,
            activeRootOverride: opts.activeRootOverride,
            permissionMode: opts.permissionMode,
            allowedTools,
            lockedFiles: this.getLockedFilesExcluding(subagent.id),
            abortSignal: controller.signal,
            onFileModified: (relPath) => {
              changedFiles.add(relPath);
              readCache.delete(normalizeScopePath(relPath));
            },
            onVerificationRecord: (entry) => {
              checksRun.push(entry);
            },
          });
          if (
            toolRes.ok &&
            tc.name === 'read_file' &&
            tc.arguments?.startLine === undefined &&
            tc.arguments?.endLine === undefined &&
            typeof tc.arguments?.path === 'string' &&
            !toolRes.output.includes('[TRUNCATED]')
          ) {
            readCache.add(normalizeScopePath(tc.arguments.path));
          }
          recentActivities = recentActivities.map((a) =>
            a.id === actId
              ? { ...a, status: toolRes.ok ? 'completed' : 'failed', durationMs: toolRes.durationMs }
              : a
          );
          return { tc, toolRes };
        };

        // Run parallel reads/searches concurrently; keep write/command execution deterministic
        const orderedResults: Array<{ tc: CanonicalToolCall; toolRes: ToolExecutionResult }> = new Array(res.toolCalls.length);
        const parallelIndices: number[] = [];
        const sequentialIndices: number[] = [];
        const writtenPathsSeen = new Set<string>();

        res.toolCalls.forEach((tc, idx) => {
          if (READ_ONLY_PARALLEL_TOOLS.has(tc.name)) {
            parallelIndices.push(idx);
          } else if (tc.name === 'write_file' && typeof tc.arguments?.path === 'string') {
            const p = normalizeScopePath(String(tc.arguments.path));
            if (!writtenPathsSeen.has(p)) {
              writtenPathsSeen.add(p);
              parallelIndices.push(idx);
            } else {
              sequentialIndices.push(idx);
            }
          } else {
            sequentialIndices.push(idx);
          }
        });

        if (parallelIndices.length > 0) {
          const parOut = await Promise.all(parallelIndices.map((idx) => executeOne(res!.toolCalls[idx])));
          parallelIndices.forEach((origIdx, i) => {
            orderedResults[origIdx] = parOut[i];
          });
        }
        for (const idx of sequentialIndices) {
          orderedResults[idx] = await executeOne(res.toolCalls[idx]);
        }

        let blockedByApprovalNote = '';
        let stepMadeProgress = false;
        for (const item of orderedResults) {
          const { tc, toolRes } = item;
          if (
            toolRes.ok &&
            (tc.name === 'write_file' ||
              tc.name === 'edit_file' ||
              tc.name === 'run_command')
          ) {
            stepMadeProgress = true;
          }
          const resultText = toolRes.requiresApproval
            ? `Action requires user confirmation under current permission mode (${toolRes.requiresApproval.summary}). Do NOT repeat this blocked command; use read_file/search_code or native project checks instead.`
            : toolRes.output;
          if (toolRes.requiresApproval) {
            blockedByApprovalNote = toolRes.requiresApproval.summary;
          }
          messages.push({
            role: 'tool',
            toolCallId: tc.id,
            toolName: tc.name,
            content: resultText,
          });
        }

        if (stepMadeProgress) {
          lastProgressStep = step;
          consecutiveNoProgressSteps = 0;
        } else {
          consecutiveNoProgressSteps++;
          if (consecutiveNoProgressSteps === 7) {
            messages.push({
              role: 'user',
              content:
                '[Efficiency Pivot Notice]: You have spent 7 consecutive turns searching/reading without editing files or running checks. Apply your edits/tests now or output your concise final report.',
            });
          } else if (consecutiveNoProgressSteps >= 12) {
            break;
          }
        }

        pushSubUpdate({
          liveStep: blockedByApprovalNote
            ? `Approval needed: ${blockedByApprovalNote}`
            : `Completed step ${step}/${effectiveMaxSteps}`,
          stepCount: step,
          maxSteps: effectiveMaxSteps,
          inputTokens: totalIn,
          outputTokens: totalOut,
        });
      }

      const fallbackSummary =
        changedFiles.size > 0
          ? `Reached specialist step checkpoint (${stepsExecuted}/${effectiveMaxSteps} steps). Modified ${changedFiles.size} file(s): ${Array.from(changedFiles).join(', ')}.`
          : `Stopped after ${stepsExecuted}/${effectiveMaxSteps} steps; review partial observations.`;

      return (
        pushSubUpdate({
          status: 'completed',
          liveStep: 'Finished step budget',
          stepCount: stepsExecuted,
          maxSteps: effectiveMaxSteps,
          outputSummary: fallbackSummary,
          inputTokens: totalIn,
          outputTokens: totalOut,
        }) ?? subagent
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Subagent execution failed.';
      return (
        pushSubUpdate({
          status: controller.signal.aborted ? 'cancelled' : 'failed',
          liveStep: controller.signal.aborted ? 'Cancelled' : 'Failed',
          outputSummary: msg,
          inputTokens: totalIn,
          outputTokens: totalOut,
        }) ?? subagent
      );
    } finally {
      this.activeControllers.delete(subagent.id);
      this.releaseLocks(subagent.id);
    }
  }
}
