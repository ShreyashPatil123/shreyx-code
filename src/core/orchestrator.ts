import type { ShreyXDatabase } from './db';
import type { ProviderRegistry } from './providers/registry';
import type { CanonicalMessage } from './providers/types';
import { selectModelForTask } from './router';
import { CORE_TOOL_DEFINITIONS, ToolEngine } from './toolEngine';
import type { AgentRole, SubagentRun } from './types';

export const ROLE_TOOL_PERMISSIONS: Record<AgentRole, string[]> = {
  orchestrator: ['list_files', 'read_file', 'search_code', 'git_status', 'git_diff', 'git_log', 'update_plan'],
  planner: ['list_files', 'read_file', 'search_code', 'git_status', 'git_log', 'update_plan'],
  architect: ['list_files', 'read_file', 'search_code', 'git_status', 'git_diff', 'git_log'],
  researcher: ['list_files', 'read_file', 'search_code', 'git_log'],
  developer: ['list_files', 'read_file', 'search_code', 'write_file', 'edit_file', 'run_command', 'git_status', 'git_diff'],
  debugger: ['list_files', 'read_file', 'search_code', 'edit_file', 'run_command', 'git_diff', 'git_log'],
  tester: ['list_files', 'read_file', 'search_code', 'write_file', 'edit_file', 'run_command'],
  code_reviewer: ['list_files', 'read_file', 'search_code', 'git_status', 'git_diff', 'git_log'],
  security_reviewer: ['list_files', 'read_file', 'search_code', 'git_diff'],
  ui_reviewer: ['list_files', 'read_file', 'search_code', 'git_diff'],
};

const ROLE_DESCRIPTIONS: Record<AgentRole, string> = {
  orchestrator: 'Coordinate work, decompose goals, and integrate verified outputs.',
  planner: 'Inspect requirements and design a minimal, ordered implementation plan.',
  architect: 'Evaluate module boundaries, dependencies, and technical trade-offs.',
  researcher: 'Investigate codebase usage, dependencies, APIs, and technical constraints.',
  developer: 'Implement clean, modular, production-ready code changes.',
  debugger: 'Reproduce failures, trace root causes, and verify fixes.',
  tester: 'Write deterministic tests and validate behavior without regressions.',
  code_reviewer: 'Independently audit diffs for correctness, edge cases, and maintainability.',
  security_reviewer: 'Inspect security boundaries, input validation, path confinement, and secrets hygiene.',
  ui_reviewer: 'Evaluate UI clarity, accessibility, responsiveness, and visual consistency.',
};

export class SubagentOrchestrator {
  private activeControllers = new Map<string, AbortController>();
  private fileLocks = new Map<string, string>(); // filePath -> subagentId
  readonly maxConcurrency = 3;
  readonly maxDepth = 2;

  constructor(
    private db: ShreyXDatabase,
    private registry: ProviderRegistry,
    private toolEngine: ToolEngine
  ) {}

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
      outputSummary: 'Cancelled by user.',
    });
    return Boolean(updated);
  }

  private releaseLocks(subagentId: string): void {
    for (const [file, owner] of this.fileLocks.entries()) {
      if (owner === subagentId) {
        this.fileLocks.delete(file);
      }
    }
  }

  async spawnSpecialist(input: {
    sessionId: string;
    role: AgentRole;
    task: string;
    targetFiles?: string[];
    parentAgentId?: string | null;
    depth?: number;
  }): Promise<SubagentRun> {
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
      if (this.fileLocks.has(f)) {
        throw new Error(`Conflict prevention: "${f}" is locked by active subagent ${this.fileLocks.get(f)}.`);
      }
    }

    const routingPolicy = this.db.getRoutingPolicy();
    const providers = this.db.listProviders();
    const decision = selectModelForTask(providers, routingPolicy, {
      role: input.role,
      requireToolCalling: true,
      modeOverride: session.routingMode,
    });

    const allowedTools = ROLE_TOOL_PERMISSIONS[input.role] ?? ROLE_TOOL_PERMISSIONS.researcher;
    const subagent = this.db.createSubagent({
      sessionId: input.sessionId,
      parentAgentId: input.parentAgentId ?? null,
      role: input.role,
      task: input.task,
      modelId: decision.selectedModel.displayName,
      allowedTools,
      depth,
      status: 'running',
      outputSummary: '',
      lockedFiles: targetFiles,
      inputTokens: 0,
      outputTokens: 0,
    });

    for (const f of targetFiles) {
      this.fileLocks.set(f, subagent.id);
    }

    const controller = new AbortController();
    this.activeControllers.set(subagent.id, controller);

    // Run specialist asynchronously so HTTP spawn returns immediately while tracking real state in SQLite
    void this.executeSpecialist(subagent, project, decision, allowedTools, controller);

    return subagent;
  }

  private async executeSpecialist(
    subagent: SubagentRun,
    project: NonNullable<ReturnType<ShreyXDatabase['getProject']>>,
    decision: ReturnType<typeof selectModelForTask>,
    allowedTools: string[],
    controller: AbortController
  ): Promise<void> {
    const tools = CORE_TOOL_DEFINITIONS.filter((t) => allowedTools.includes(t.name));
    const systemPrompt = [
      `You are a specialist "${subagent.role}" subagent in ShreyX Code.`,
      `Role mandate: ${ROLE_DESCRIPTIONS[subagent.role]}`,
      `Workspace: ${project.name} (${project.rootPath})`,
      `Permitted tools: ${allowedTools.join(', ')}`,
      'Operate strictly within your assigned scope. Produce a concise, evidence-backed engineering report.',
    ].join('\n');

    const messages: CanonicalMessage[] = [{ role: 'user', content: subagent.task }];
    let totalIn = 0;
    let totalOut = 0;

    try {
      for (let step = 0; step < 5; step++) {
        if (controller.signal.aborted) {
          this.db.updateSubagent(subagent.id, { status: 'cancelled', outputSummary: 'Cancelled.' });
          return;
        }

        const res = await this.registry.complete({
          model: decision.selectedModel,
          provider: decision.provider,
          systemPrompt,
          messages,
          tools,
          reasoningEffort: 'medium',
          signal: controller.signal,
        });

        totalIn += res.inputTokens;
        totalOut += res.outputTokens;

        if (!res.toolCalls || res.toolCalls.length === 0) {
          const summary = res.text.trim() || 'Specialist completed without findings.';
          this.db.updateSubagent(subagent.id, {
            status: 'completed',
            outputSummary: summary,
            inputTokens: totalIn,
            outputTokens: totalOut,
          });
          this.db.addMessage({
            sessionId: subagent.sessionId,
            role: 'assistant',
            agentRole: subagent.role,
            phase: 'evaluate',
            content: `[Subagent ${subagent.role} Report]\n${summary}`,
            modelUsed: decision.selectedModel.displayName,
          });
          return;
        }

        messages.push({
          role: 'assistant',
          content: res.text,
          toolCalls: res.toolCalls,
          rawProviderContent: res.rawProviderContent,
        });

        for (const tc of res.toolCalls) {
          const toolRes = await this.toolEngine.execute(tc.name, tc.arguments, {
            project,
            sessionId: subagent.sessionId,
            agentRole: subagent.role,
            allowedTools,
            lockedFiles: this.getLockedFilesExcluding(subagent.id),
          });
          messages.push({
            role: 'tool',
            toolCallId: tc.id,
            toolName: tc.name,
            content: toolRes.output,
          });
        }
      }

      this.db.updateSubagent(subagent.id, {
        status: 'completed',
        outputSummary: 'Reached specialist step budget (5 steps); review partial observations.',
        inputTokens: totalIn,
        outputTokens: totalOut,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Subagent execution failed.';
      this.db.updateSubagent(subagent.id, {
        status: controller.signal.aborted ? 'cancelled' : 'failed',
        outputSummary: msg,
        inputTokens: totalIn,
        outputTokens: totalOut,
      });
    } finally {
      this.activeControllers.delete(subagent.id);
      this.releaseLocks(subagent.id);
    }
  }
}
