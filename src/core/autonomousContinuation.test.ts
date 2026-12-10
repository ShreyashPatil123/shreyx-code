import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateAutonomousContinuation } from './autonomousContinuation';
import { classifyCompletionError, findSoonestCooldownCandidate } from './failover';
import type { ArtifactRecord, ProviderWithStatus, SessionRecord } from './types';

function makeHandoff(overrides: Partial<SessionRecord['handoff']> = {}): SessionRecord['handoff'] {
  return {
    originalObjective: 'Build a complete, production-quality CampusOS platform',
    currentPlan: [],
    completedWork: [],
    pendingWork: [],
    decisionsMade: [],
    filesModified: [],
    testsExecuted: [],
    knownProblems: [],
    nextRecommendedActions: [],
    updatedAt: new Date().toISOString(),
    ...overrides,
  };
}

function makePlanArtifact(status: ArtifactRecord['status'] = 'awaiting_review'): ArtifactRecord {
  return {
    id: 'art_1',
    projectId: 'proj_1',
    sessionId: 'sess_1',
    taskId: null,
    type: 'implementation_plan',
    title: 'CampusOS Implementation Plan',
    summary: 'Full implementation plan',
    contentMarkdown: '# Plan',
    simpleExplanation: 'Plain summary',
    diagrams: [],
    citations: [],
    comments: [],
    status,
    version: 1,
    exportedPath: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
}

test('evaluateAutonomousContinuation catches premature single-file stop after writing __init__.py', () => {
  const decision = evaluateAutonomousContinuation({
    mode: 'autonomous',
    conversationalFastPath: false,
    userPrompt: 'continue',
    originalObjective: 'Build a complete, production-quality CampusOS platform',
    responseText: '✅ Created `backend/fastapi/app/__init__.py` as a package marker for the FastAPI application.',
    handoff: makeHandoff(),
    artifacts: [],
    toolsExecutedThisRun: ['write_file'],
    switchedModelThisRun: true,
    consecutiveNoToolContinuations: 0,
    totalContinuationsThisRun: 0,
  });

  assert.equal(decision.shouldContinue, true);
  assert.match(decision.directive ?? '', /Autonomous Continuation/);
});

test('evaluateAutonomousContinuation catches premature hand-back phrasing ("Feel free to let me know which part you\'d like next")', () => {
  const decision = evaluateAutonomousContinuation({
    mode: 'autonomous',
    conversationalFastPath: false,
    userPrompt: 'continue',
    originalObjective: 'Build a complete, production-quality CampusOS platform',
    responseText:
      "I've added a new `database.py` module to the FastAPI backend. Feel free to let me know which part you'd like next—models, routers, auth, or tests—or if there's anything else you'd like to adjust.",
    handoff: makeHandoff(),
    artifacts: [],
    toolsExecutedThisRun: ['write_file'],
    switchedModelThisRun: true,
    consecutiveNoToolContinuations: 0,
    totalContinuationsThisRun: 0,
  });

  assert.equal(decision.shouldContinue, true);
  assert.match(decision.reason ?? '', /hand back/i);
});

test('evaluateAutonomousContinuation respects explicit plan-approval gate when awaiting plan review', () => {
  const decision = evaluateAutonomousContinuation({
    mode: 'autonomous',
    conversationalFastPath: false,
    userPrompt: 'Build CampusOS. Present the plan for approval before beginning implementation.',
    originalObjective: 'Build CampusOS. Present the plan for approval before beginning implementation.',
    responseText: 'I have created the implementation plan artifact. Please review and approve it before I start coding.',
    handoff: makeHandoff({
      originalObjective: 'Build CampusOS. Present the plan for approval before beginning implementation.',
    }),
    artifacts: [makePlanArtifact('awaiting_review')],
    toolsExecutedThisRun: ['create_artifact'],
    switchedModelThisRun: false,
    consecutiveNoToolContinuations: 0,
    totalContinuationsThisRun: 0,
  });

  assert.equal(decision.shouldContinue, false);
});

test('evaluateAutonomousContinuation stops safely on second consecutive no-tool turn to prevent loops', () => {
  const decision = evaluateAutonomousContinuation({
    mode: 'autonomous',
    conversationalFastPath: false,
    userPrompt: 'continue',
    originalObjective: 'Build a complete, production-quality CampusOS platform',
    responseText: "Feel free to let me know which part you'd like next.",
    handoff: makeHandoff(),
    artifacts: [],
    toolsExecutedThisRun: ['write_file'],
    switchedModelThisRun: false,
    consecutiveNoToolContinuations: 1,
    totalContinuationsThisRun: 1,
  });

  assert.equal(decision.shouldContinue, false);
});

test('classifyCompletionError recognizes Groq ITPM 429 and findSoonestCooldownCandidate selects earliest refreshing model', () => {
  const classified = classifyCompletionError(
    new Error(
      'Provider "Groq Cloud" returned HTTP 429: Rate limit reached for model `qwen/qwen3.8-27b` on input tokens per minute (ITPM): Limit 7000, Used 6887, Requested 3984. Please try again in 34.5s.'
    ),
    false
  );
  assert.equal(classified.kind, 'rate_limit_tpm');
  assert.equal(classified.cooldownWholeProvider, false);
  assert.equal(classified.retryAfterMs, 34_500);

  const now = 1_000_000;
  const groqProvider: ProviderWithStatus = {
    id: 'prov_groq',
    name: 'Groq Cloud',
    vendor: 'Groq',
    protocol: 'openai-compatible',
    locality: 'cloud',
    baseUrl: 'https://api.groq.com/openai/v1',
    apiKeyEnvVar: 'GROQ_API_KEY',
    enabled: true,
    credentialConfigured: true,
    lastTestedAt: null,
    lastStatus: 'healthy',
    lastError: null,
    lastLatencyMs: 250,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    models: [
      {
        id: 'mdl_120b',
        providerId: 'prov_groq',
        modelId: 'openai/gpt-oss-120b',
        displayName: 'GPT-OSS 120B (Groq Free)',
        enabled: true,
        codingScore: 92,
        toolReliability: 0.92,
        isManual: false,
        costPer1kInputUsd: 0,
        costPer1kOutputUsd: 0,
        freeClassification: 'RECURRING_FREE',
        capabilities: {
          toolCalling: true,
          structuredOutput: true,
          streaming: true,
          vision: false,
          reasoning: true,
          parallelToolCalls: true,
          contextLength: 131072,
        },
      },
      {
        id: 'mdl_qwen',
        providerId: 'prov_groq',
        modelId: 'qwen/qwen3.8-27b',
        displayName: 'Qwen 3.8 27B (Groq Free)',
        enabled: true,
        codingScore: 88,
        toolReliability: 0.88,
        isManual: false,
        costPer1kInputUsd: 0,
        costPer1kOutputUsd: 0,
        freeClassification: 'RECURRING_FREE',
        capabilities: {
          toolCalling: true,
          structuredOutput: true,
          streaming: true,
          vision: false,
          reasoning: true,
          parallelToolCalls: true,
          contextLength: 131072,
        },
      },
    ],
  };

  const cooldowns = new Map<string, number>([
    ['mdl_120b', now + 14_000],
    ['mdl_qwen', now + 34_500],
  ]);

  const soonest = findSoonestCooldownCandidate({
    providers: [groqProvider],
    cooldownUntilByModelId: cooldowns,
    nowMs: now,
    maxWaitMs: 65_000,
    requireToolCalling: true,
    effectiveMode: 'best-available',
    freeOnlyActive: false,
  });

  assert.ok(soonest);
  assert.equal(soonest.model.id, 'mdl_120b');
  assert.equal(soonest.waitMs, 14_000);
});
