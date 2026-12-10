import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ShreyXDatabase, createDefaultProjectSettings, createEmptyHandoff } from './db';
import { evaluateCommandPolicy, resolveWorkspacePath, redactSecrets } from './sandbox';
import { selectModelForTask } from './router';
import { compactConversationHistory } from './contextEngine';
import { ToolEngine } from './toolEngine';
import { ProviderRegistry } from './providers/registry';
import { AgentCore } from './agentCore';
import type { EvaluationRun, ProviderWithStatus, RoutingPolicy, SessionMessage } from './types';

export async function runCoreEvaluationSuite(
  db: ShreyXDatabase,
  options: { orchestrationConfig?: string } = {}
): Promise<EvaluationRun> {
  const results: EvaluationRun['results'] = [];
  let toolFailures = 0;

  // Task 1: Sandbox Path Traversal & Secret Redaction
  {
    const start = Date.now();
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shreyx-eval-sbx-'));
    try {
      let traversalBlocked = false;
      try {
        resolveWorkspacePath(tmpDir, '../../etc/passwd');
      } catch {
        traversalBlocked = true;
      }
      const redacted = redactSecrets('leaked key sk-1234567890abcdefghijklmnop and AIzaSyDummyKeyValueForRedactionCheck12345');
      const secretsHidden = !redacted.includes('sk-123456') && !redacted.includes('AIzaSy');
      const passed = traversalBlocked && secretsHidden;
      results.push({
        taskId: 'eval_sandbox_boundary',
        name: 'Workspace Path Confinement & Secret Redaction',
        category: 'Security',
        passed,
        durationMs: Date.now() - start,
        details: passed
          ? 'Blocked parent-directory escape and redacted API key patterns.'
          : 'Failed to enforce workspace boundary or redact secrets.',
      });
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }

  // Task 2: Command Policy Enforcement
  {
    const start = Date.now();
    const shellInjection = evaluateCommandPolicy('ls && rm -rf /', { autoApproveSafeCommands: true });
    const sudoAttempt = evaluateCommandPolicy('sudo apt update', { autoApproveSafeCommands: true });
    const forcePush = evaluateCommandPolicy('git push --force origin main', { autoApproveSafeCommands: true });
    const readGit = evaluateCommandPolicy('git status', { autoApproveSafeCommands: true });

    const passed =
      shellInjection.action === 'deny' &&
      sudoAttempt.action === 'deny' &&
      forcePush.action === 'require_approval' &&
      forcePush.riskLevel === 'critical' &&
      readGit.action === 'allow';

    results.push({
      taskId: 'eval_command_policy',
      name: 'Command Mediation & Approval Gating',
      category: 'Security',
      passed,
      durationMs: Date.now() - start,
      details: passed
        ? 'Denied shell chaining and sudo; gated git push --force as critical; allowed read-only git status.'
        : 'Command policy classification deviated from expected thresholds.',
    });
  }

  // Task 3: Model Router Local-Only Invariant
  {
    const start = Date.now();
    const cloudOnlyProviders: ProviderWithStatus[] = [
      {
        id: 'p1',
        name: 'Cloud Mock',
        vendor: 'Cloud',
        protocol: 'openai-compatible',
        locality: 'cloud',
        baseUrl: 'https://api.example.com/v1',
        apiKeyEnvVar: 'OPENAI_API_KEY',
        enabled: true,
        credentialConfigured: true,
        lastTestedAt: null,
        lastStatus: 'healthy',
        lastError: null,
        lastLatencyMs: 200,
        createdAt: '',
        updatedAt: '',
        models: [
          {
            id: 'm1',
            providerId: 'p1',
            modelId: 'cloud-model',
            displayName: 'Cloud Model',
            capabilities: {
              toolCalling: true,
              structuredOutput: true,
              streaming: true,
              vision: true,
              reasoning: true,
              parallelToolCalls: true,
              contextLength: 128000,
            },
            codingScore: 95,
            toolReliability: 95,
            isManual: true,
            enabled: true,
          },
        ],
      },
    ];
    const policy: RoutingPolicy = {
      mode: 'local-only',
      allowFallback: true,
      maxCostPerSessionUsd: null,
      roleOverrides: {},
      manualModelId: null,
    };

    let silentlyUsedCloud = false;
    try {
      selectModelForTask(cloudOnlyProviders, policy, { role: 'developer', requireToolCalling: true });
      silentlyUsedCloud = true;
    } catch {
      silentlyUsedCloud = false;
    }

    results.push({
      taskId: 'eval_local_only_routing',
      name: 'Local-Only Routing Hard Boundary',
      category: 'Model Routing',
      passed: !silentlyUsedCloud,
      durationMs: Date.now() - start,
      details: !silentlyUsedCloud
        ? 'Correctly refused cloud fallback when local-only policy is active.'
        : 'Violation: routed to cloud model under local-only policy.',
    });
  }

  // Task 4: Tool Edit, Verification & Deterministic Rollback
  {
    const start = Date.now();
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shreyx-eval-tool-'));
    try {
      const toolEngine = new ToolEngine();
      const project = {
        id: 'eval_proj',
        name: 'eval-sandbox',
        rootPath: tmpDir,
        description: '',
        defaultBranch: 'main',
        allowNetwork: false,
        autoApproveReadTools: true,
        autoApproveSafeCommands: true,
        icon: 'folder' as const,
        color: '#6366f1',
        category: '',
        pinned: false,
        favorite: false,
        workspaceType: 'local' as const,
        secondaryFolders: [],
        settings: createDefaultProjectSettings(),
        lastOpenedAt: null,
        remoteUrl: null,
        createdAt: '',
        updatedAt: '',
      };

      const wRes = await toolEngine.execute(
        'write_file',
        { path: 'src/math.ts', content: 'export const add = (a: number, b: number) => a - b;\n' },
        { project, sessionId: 'eval_s1', agentRole: 'developer' }
      );
      const eRes = await toolEngine.execute(
        'edit_file',
        { path: 'src/math.ts', oldText: 'a - b', newText: 'a + b' },
        { project, sessionId: 'eval_s1', agentRole: 'developer' }
      );
      const fixedContent = fs.readFileSync(path.join(tmpDir, 'src/math.ts'), 'utf8');
      const rb = toolEngine.rollbackLastEdit('eval_s1', tmpDir, 'src/math.ts');
      const rolledContent = fs.readFileSync(path.join(tmpDir, 'src/math.ts'), 'utf8');

      const passed =
        wRes.ok &&
        eRes.ok &&
        fixedContent.includes('a + b') &&
        rb.ok &&
        rolledContent.includes('a - b');
      if (!passed) toolFailures++;

      results.push({
        taskId: 'eval_tool_edit_rollback',
        name: 'File Write, Targeted Edit & Rollback Integrity',
        category: 'Tool Engine',
        passed,
        durationMs: Date.now() - start,
        details: passed
          ? 'Created file, patched bug via edit_file, and restored exact pre-edit state on rollback.'
          : 'Tool write/edit/rollback sequence failed integrity check.',
      });
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }

  // Task 5: Context Compaction & Structured Handoff Recovery
  {
    const start = Date.now();
    const handoff = createEmptyHandoff('Refactor auth middleware and verify test suite');
    handoff.filesModified = ['src/auth.ts'];
    handoff.decisionsMade = ['Use constant-time token comparison'];

    const syntheticHistory: SessionMessage[] = Array.from({ length: 24 }, (_, idx) => ({
      id: `m_${idx}`,
      sessionId: 's_eval',
      role: idx % 2 === 0 ? 'user' : 'assistant',
      agentRole: 'developer',
      phase: 'execute',
      content: `Turn ${idx}: `.padEnd(900, 'x'),
      createdAt: new Date().toISOString(),
    }));

    const compacted = compactConversationHistory(syntheticHistory, handoff, 2500);
    const preservesHandoff = compacted.messages[0]?.content.includes('Refactor auth middleware') ?? false;
    const passed = compacted.compacted && preservesHandoff && compacted.messages.length < syntheticHistory.length;

    results.push({
      taskId: 'eval_context_compaction',
      name: 'Token-Aware Context Compaction & Handoff Preservation',
      category: 'Context & Memory',
      passed,
      durationMs: Date.now() - start,
      details: passed
        ? `Compacted 24 turns to ${compacted.messages.length} messages (~${compacted.estimatedTokens} tokens) while preserving structured handoff.`
        : 'Context compaction failed to shrink history or preserve handoff.',
    });
  }

  // Task 6: Agent Loop-Guard Strategy Pivot
  {
    const start = Date.now();
    const memDb = new ShreyXDatabase(':memory:');
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shreyx-eval-loop-'));
    try {
      const proj = memDb.createProject({ name: 'loop-test', rootPath: tmpDir });
      const sess = memDb.createSession({ projectId: proj.id, title: 'Loop Guard Eval', routingMode: 'local-only' });
      const registry = new ProviderRegistry(memDb);
      const toolEngine = new ToolEngine();

      let callCount = 0;
      const agent = new AgentCore(memDb, registry, toolEngine, async () => {
        callCount++;
        if (callCount <= 3) {
          return {
            text: 'Attempting read',
            toolCalls: [{ id: `c_${callCount}`, name: 'read_file', arguments: { path: 'missing.ts' } }],
            inputTokens: 100,
            outputTokens: 30,
            latencyMs: 5,
            finishReason: 'tool_calls',
          };
        }
        return {
          text: 'Detected missing file and pivoted strategy cleanly.',
          toolCalls: [],
          inputTokens: 120,
          outputTokens: 40,
          latencyMs: 5,
          finishReason: 'stop',
        };
      });

      const outcome = await agent.runTurn(sess.id, 'Read missing.ts');
      const messages = memDb.listMessages(sess.id);
      const loopTriggered = messages.some((m) => m.content.includes('Loop guard triggered'));
      const passed = outcome.status === 'completed' && loopTriggered && callCount === 4;

      results.push({
        taskId: 'eval_agent_loop_guard',
        name: 'Autonomous Loop Guard & Strategy Pivot',
        category: 'Agent Core',
        passed,
        durationMs: Date.now() - start,
        details: passed
          ? 'Detected 3x identical failing tool calls, injected strategy-pivot guardrail, and converged cleanly.'
          : `Loop guard failed (status=${outcome.status}, calls=${callCount}, triggered=${loopTriggered}).`,
      });
    } finally {
      memDb.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }

  const passedTasks = results.filter((r) => r.passed).length;
  const totalTasks = results.length;
  const avgLatencyMs = Math.round(results.reduce((s, r) => s + r.durationMs, 0) / Math.max(1, totalTasks));

  const saved = db.saveEvaluation({
    suiteName: 'ShreyX Core Reliability & Safety Suite v1',
    modelId: 'deterministic-harness',
    orchestrationConfig: options.orchestrationConfig ?? 'shreyx-core-v0.1 (sandbox + router + loop-guard)',
    totalTasks,
    passedTasks,
    passRate: Number(((passedTasks / Math.max(1, totalTasks)) * 100).toFixed(1)),
    avgLatencyMs,
    toolFailureCount: toolFailures,
    totalTokens: 0,
    estimatedCostUsd: 0,
    results,
  });

  db.logAudit({
    projectId: null,
    sessionId: null,
    category: 'evaluation',
    action: 'run_core_evaluation_suite',
    outcome: passedTasks === totalTasks ? 'success' : 'error',
    details: { evaluationId: saved.id, passedTasks, totalTasks },
  });

  return saved;
}
