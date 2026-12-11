import test from 'node:test';
import assert from 'node:assert/strict';
import {
  attachToolAutoFixHint,
  normalizeToolArguments,
  selectModelWithSelfHealing,
} from './selfHealer';
import { classifyCompletionError } from './failover';
import {
  buildPreviewProxyUrl,
  rewritePreviewHtml,
  rewritePreviewJs,
  validatePreviewPort,
} from './previewManager';
import {
  computeProjectProgress,
  describeSubagentCurrentTask,
  formatRunningTasksSummary,
  getActiveDockAgents,
} from '../components/ProjectProgressBar';
import type {
  ArtifactRecord,
  ModelDefinition,
  PlanStep,
  ProviderWithStatus,
  RoutingPolicy,
  SubagentRun,
} from './types';

function makeModel(overrides: Partial<ModelDefinition> = {}): ModelDefinition {
  return {
    id: 'm_nvidia_nemotron',
    providerId: 'prov_nvidia',
    modelId: 'nvidia/nemotron-3-ultra-550b-a55b',
    displayName: 'Nemotron 3 Ultra',
    capabilities: {
      toolCalling: true,
      structuredOutput: true,
      streaming: true,
      vision: false,
      reasoning: true,
      parallelToolCalls: true,
      contextLength: 128000,
    },
    codingScore: 92,
    toolReliability: 90,
    isManual: false,
    enabled: true,
    ...overrides,
  };
}

function makeProvider(overrides: Partial<ProviderWithStatus> = {}): ProviderWithStatus {
  const id = overrides.id ?? 'prov_nvidia';
  const now = new Date().toISOString();
  return {
    id,
    name: 'NVIDIA NIM',
    vendor: 'NVIDIA',
    protocol: 'openai-compatible',
    locality: 'cloud',
    baseUrl: 'https://integrate.api.nvidia.com/v1',
    apiKeyEnvVar: 'NVIDIA_API_KEY',
    enabled: true,
    lastTestedAt: now,
    lastStatus: 'healthy',
    lastError: null,
    lastLatencyMs: 120,
    createdAt: now,
    updatedAt: now,
    credentialConfigured: true,
    models: [makeModel({ providerId: id })],
    ...overrides,
  };
}

const DEFAULT_POLICY: RoutingPolicy = {
  mode: 'best-available',
  allowFallback: true,
  maxCostPerSessionUsd: null,
  roleOverrides: {},
  manualModelId: null,
};

test('selectModelWithSelfHealing recovers via half-open probe when ALL providers are exhausted (429 lockout bug)', () => {
  const now = Date.now();
  const nvidia = makeProvider({ id: 'prov_nvidia', name: 'NVIDIA NIM' });
  const gemini = makeProvider({
    id: 'prov_gemini',
    name: 'Google Gemini',
    vendor: 'Google',
    protocol: 'gemini',
    models: [
      makeModel({
        id: 'm_gemini_flash',
        providerId: 'prov_gemini',
        modelId: 'gemini-2.5-flash',
        displayName: 'Gemini 2.5 Flash',
      }),
    ],
  });

  const result = selectModelWithSelfHealing({
    providers: [nvidia, gemini],
    policy: DEFAULT_POLICY,
    request: {
      role: 'orchestrator',
      requireToolCalling: true,
      exhaustedProviderIds: new Set(['prov_nvidia', 'prov_gemini']),
    },
    exhaustedUntilByProviderId: new Map([
      ['prov_nvidia', now + 30_000], // expires sooner -> probed first
      ['prov_gemini', now + 120_000],
    ]),
    nowMs: now,
  });

  assert.equal(result.healed, true);
  assert.equal(result.decision.provider.id, 'prov_nvidia');
  assert.ok(result.clearedProviderQuotaIds.includes('prov_nvidia'));
  assert.ok(result.waitBeforeUseMs > 0);
});

test('selectModelWithSelfHealing recovers when all enabled models are in temporary cooldown and selects a healthy model', () => {
  const now = Date.now();
  const provider = makeProvider({
    models: [
      makeModel({ id: 'm_healthy', enabled: true }),
      makeModel({ id: 'm_disabled', modelId: 'nvidia/disabled-model', enabled: false }),
    ],
  });
  const result = selectModelWithSelfHealing({
    providers: [provider],
    policy: DEFAULT_POLICY,
    request: {
      role: 'orchestrator',
      manualModelIdOverride: 'm_disabled',
      excludeModelIds: new Set(['m_healthy']),
      requireToolCalling: true,
    },
    cooldownUntilByModelId: new Map([['m_healthy', now + 5_000]]),
    nowMs: now,
  });

  assert.equal(result.healed, true);
  assert.equal(result.decision.selectedModel.id, 'm_healthy');
  assert.ok(result.clearedModelCooldownIds.includes('m_healthy'));
});

test('selectModelWithSelfHealing relaxes strict toolCalling filter when configured models lack toolCalling metadata', () => {
  const provider = makeProvider({
    models: [
      makeModel({
        capabilities: {
          toolCalling: false,
          structuredOutput: true,
          streaming: true,
          vision: false,
          reasoning: true,
          parallelToolCalls: false,
          contextLength: 128000,
        },
      }),
    ],
  });

  const result = selectModelWithSelfHealing({
    providers: [provider],
    policy: DEFAULT_POLICY,
    request: { role: 'orchestrator', requireToolCalling: true },
  });

  assert.equal(result.healed, true);
  assert.equal(result.decision.selectedModel.id, 'm_nvidia_nemotron');
});

test('selectModelWithSelfHealing auto-enables top chat-eligible model when all models on a configured provider are disabled', () => {
  const provider = makeProvider({
    models: [makeModel({ enabled: false })],
  });

  const result = selectModelWithSelfHealing({
    providers: [provider],
    policy: DEFAULT_POLICY,
    request: { role: 'orchestrator', requireToolCalling: true },
  });

  assert.equal(result.healed, true);
  assert.equal(result.autoEnabledModels.length, 1);
  assert.equal(result.autoEnabledModels[0].enabled, true);
});

test('classifyCompletionError treats generic NVIDIA NIM HTTP 429 Too Many Requests as transient without provider lockout', () => {
  const classified = classifyCompletionError(
    new Error('Provider NVIDIA NIM returned HTTP 429: {"status":429,"title":"Too Many Requests"}'),
    false
  );
  assert.equal(classified.kind, 'rate_limit_tpm');
  assert.equal(classified.cooldownWholeProvider, false);
  assert.equal(classified.retryableWithFailover, true);
  assert.ok((classified.retryAfterMs ?? 0) <= 15_000);
});

test('classifyCompletionError bounds explicit daily/billing quota lockout to 2 minutes max', () => {
  const classified = classifyCompletionError(
    new Error('HTTP 429: You exceeded your current quota, check your plan and billing details (RPD exceeded)'),
    false
  );
  assert.equal(classified.kind, 'quota_daily');
  assert.equal(classified.cooldownWholeProvider, true);
  assert.ok((classified.retryAfterMs ?? 0) <= 120_000);
});

test('normalizeToolArguments maps common LLM argument aliases automatically', () => {
  assert.deepEqual(
    normalizeToolArguments('write_file', { file_path: 'src/app.ts', code: 'export const x = 1;' }),
    {
      file_path: 'src/app.ts',
      code: 'export const x = 1;',
      path: 'src/app.ts',
      content: 'export const x = 1;',
    }
  );

  const editArgs = normalizeToolArguments('edit_file', {
    filename: 'a.ts',
    old_string: 'foo',
    new_string: 'bar',
  });
  assert.equal(editArgs.path, 'a.ts');
  assert.equal(editArgs.oldText, 'foo');
  assert.equal(editArgs.newText, 'bar');

  const cmdArgs = normalizeToolArguments('run_command', { cmd: 'npm test' });
  assert.equal(cmdArgs.command, 'npm test');

  const searchArgs = normalizeToolArguments('search_code', { pattern: 'useEffect' });
  assert.equal(searchArgs.query, 'useEffect');
});

test('attachToolAutoFixHint appends actionable hints idempotently on failed tools', () => {
  const hint1 = attachToolAutoFixHint('edit_file', 'Target snippet oldText not found in file.');
  assert.ok(hint1.includes('[Auto-Fix Hint]'));
  assert.ok(hint1.includes('read_file'));
  assert.equal(attachToolAutoFixHint('edit_file', hint1), hint1);

  const hint2 = attachToolAutoFixHint('run_command', 'Error: Cannot find module "lucide-react"');
  assert.ok(hint2.includes('[Auto-Fix Hint]'));
});

test('Preview port validation rejects port 3000, privileged ports, and invalid values', () => {
  assert.equal(validatePreviewPort(5173), 5173);
  assert.equal(validatePreviewPort('8000'), 8000);
  assert.equal(validatePreviewPort(3000), null);
  assert.equal(validatePreviewPort('3000'), null);
  assert.equal(validatePreviewPort(80), null);
  assert.equal(validatePreviewPort(443), null);
  assert.equal(validatePreviewPort(70000), null);
  assert.equal(validatePreviewPort('not-a-port'), null);
});

test('Preview proxy URL builder and HTML/JS rewriters preserve asset loading through /api/preview-proxy/:port', () => {
  assert.equal(buildPreviewProxyUrl(5173, '/'), '/api/preview-proxy/5173/');

  const html =
    '<html><head><link rel="stylesheet" href="/assets/app.css"></head><body><script src="/src/main.tsx"></script></body></html>';
  const rewrittenHtml = rewritePreviewHtml(html, '/api/preview-proxy/5173');
  assert.ok(rewrittenHtml.includes('<base href="/api/preview-proxy/5173/" />'));
  assert.ok(rewrittenHtml.includes('href="/api/preview-proxy/5173/assets/app.css"'));
  assert.ok(rewrittenHtml.includes('src="/api/preview-proxy/5173/src/main.tsx"'));

  const js = `import React from "/node_modules/.vite/deps/react.js"; const m = import("/src/App.tsx");`;
  const rewrittenJs = rewritePreviewJs(js, '/api/preview-proxy/5173');
  assert.ok(rewrittenJs.includes('from "/api/preview-proxy/5173/node_modules/.vite/deps/react.js"'));
  assert.ok(rewrittenJs.includes('import("/api/preview-proxy/5173/src/App.tsx")'));
});

test('computeProjectProgress calculates completion percentage from PlanSteps and falls back to artifact checklists', () => {
  const steps: PlanStep[] = [
    { id: '1', title: 'Setup DB', description: '', status: 'completed', role: 'developer', dependencies: [] },
    { id: '2', title: 'Build API', description: '', status: 'completed', role: 'developer', dependencies: [] },
    { id: '3', title: 'Build UI', description: '', status: 'in_progress', role: 'developer', dependencies: [] },
    { id: '4', title: 'Verify app', description: '', status: 'pending', role: 'tester', dependencies: [] },
  ];
  const progress = computeProjectProgress(steps, []);
  assert.equal(progress.source, 'plan');
  assert.equal(progress.completedCount, 2);
  assert.equal(progress.remainingCount, 2);
  assert.equal(progress.totalCount, 4);
  assert.equal(progress.percent, 50);
  assert.equal(progress.currentStepTitle, 'Build UI');

  const artifact = {
    id: 'art_1',
    sessionId: 'sess_1',
    projectId: 'proj_1',
    type: 'implementation_plan',
    title: 'Plan',
    summary: 'Plan',
    status: 'approved',
    version: 1,
    contentMarkdown: '- [x] Create schema\n- [x] Build routes\n- [ ] Build UI\n',
    diagrams: [],
    citations: [],
    comments: [],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  } as unknown as ArtifactRecord;

  const fallback = computeProjectProgress([], [artifact]);
  assert.equal(fallback.source, 'artifact');
  assert.equal(fallback.completedCount, 2);
  assert.equal(fallback.remainingCount, 1);
  assert.equal(fallback.totalCount, 3);
  assert.equal(fallback.percent, 67);
});

test('getActiveDockAgents and formatRunningTasksSummary surface live multi-agent tasks for the bottom dock', () => {
  const mkSub = (overrides: Partial<SubagentRun> = {}): SubagentRun => ({
    id: 'sub_1',
    sessionId: 'sess_1',
    parentAgentId: null,
    role: 'developer',
    title: 'Backend runtime',
    batchId: 'batch_a',
    task: 'Fix FastAPI router and run pytest',
    modelId: 'google/gemini-4-hydrogen',
    allowedTools: [],
    depth: 1,
    status: 'running',
    outputSummary: '',
    lockedFiles: ['apps/backend'],
    liveStep: 'Step 4/20: run_command: pytest -q',
    inputTokens: 0,
    outputTokens: 0,
    createdAt: '2026-12-11T11:40:00.000Z',
    updatedAt: '2026-12-11T11:40:05.000Z',
    ...overrides,
  });

  const s1 = mkSub();
  const s2 = mkSub({
    id: 'sub_2',
    role: 'tester',
    title: 'Frontend suite',
    lockedFiles: ['apps/frontend'],
    liveStep: 'Step 2/20: npm run lint',
  });
  const sOldCompleted = mkSub({
    id: 'sub_old',
    batchId: 'batch_old',
    status: 'completed',
    title: 'Old setup',
  });

  const active = getActiveDockAgents([sOldCompleted, s1, s2]);
  assert.equal(active.running.length, 2);
  assert.equal(active.all.length, 2);
  assert.equal(describeSubagentCurrentTask(s1), 'run_command: pytest -q');
  assert.equal(
    formatRunningTasksSummary(active.running),
    'Backend runtime: run_command: pytest -q · Frontend suite: npm run lint'
  );

  // When nothing is running anymore, no stale active tasks remain docked as running
  const idle = getActiveDockAgents([sOldCompleted]);
  assert.equal(idle.running.length, 0);
  assert.equal(idle.all.length, 0);
});
