import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildClearFallbackSummary,
  formatSessionArtifactsContext,
  isEmptyOrUnclearCompletion,
} from './completionSummary';
import { compactSystemPromptForTightTpm, selectAndCompactToolsForTightTpm } from './toolSelection';
import { compactLoopMessages } from './providers/historySanitizer';
import { CORE_TOOL_DEFINITIONS } from './toolEngine';
import type { ArtifactRecord, SessionRecord } from './types';
import type { CanonicalMessage } from './providers/types';

function makeEmptyHandoff(): SessionRecord['handoff'] {
  return {
    originalObjective: 'Build CampusOS',
    currentPlan: [],
    completedWork: [],
    pendingWork: [],
    decisionsMade: [],
    filesModified: [],
    testsExecuted: [],
    knownProblems: [],
    nextRecommendedActions: [],
    updatedAt: new Date().toISOString(),
  };
}

function makeArtifact(overrides: Partial<ArtifactRecord> = {}): ArtifactRecord {
  return {
    id: 'art_plan_1',
    projectId: 'proj_1',
    sessionId: 'sess_1',
    taskId: null,
    type: 'implementation_plan',
    title: 'CampusOS Implementation Plan',
    summary: 'Phased architecture for Next.js frontend and FastAPI backend.',
    contentMarkdown: '# CampusOS\n' + 'x'.repeat(4200),
    simpleExplanation: 'Builds student, faculty, and admin portals step by step.',
    diagrams: [],
    citations: [],
    comments: [],
    status: 'awaiting_review',
    version: 1,
    exportedPath: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    ...overrides,
  };
}

test('isEmptyOrUnclearCompletion flags blank and boilerplate outputs', () => {
  assert.equal(isEmptyOrUnclearCompletion(''), true);
  assert.equal(isEmptyOrUnclearCompletion('   \n '), true);
  assert.equal(isEmptyOrUnclearCompletion('Completed analysis.'), true);
  assert.equal(isEmptyOrUnclearCompletion('Done.'), true);
  assert.equal(isEmptyOrUnclearCompletion('Created the implementation plan artifact. Review it in the side panel.'), false);
});

test('buildClearFallbackSummary highlights awaiting-review artifacts instead of "Completed analysis."', () => {
  const summary = buildClearFallbackSummary({
    artifacts: [makeArtifact()],
    handoff: makeEmptyHandoff(),
    toolsExecutedThisRun: ['create_artifact'],
    modelName: 'GPT-OSS 120B (Groq Free)',
    hadThoughtSummary: true,
  });

  assert.doesNotMatch(summary, /Completed analysis\./i);
  assert.match(summary, /CampusOS Implementation Plan/);
  assert.match(summary, /In simple words/i);
  assert.match(summary, /Approve Plan/i);
});

test('buildClearFallbackSummary explains empty reasoning completion honestly when nothing was produced', () => {
  const summary = buildClearFallbackSummary({
    artifacts: [],
    handoff: makeEmptyHandoff(),
    toolsExecutedThisRun: [],
    modelName: 'GPT-OSS 120B (Groq Free)',
    hadThoughtSummary: true,
  });

  assert.doesNotMatch(summary, /Completed analysis\./i);
  assert.match(summary, /GPT-OSS 120B/);
  assert.match(summary, /Regenerate/);
});

test('formatSessionArtifactsContext surfaces artifact ID, status, and exact character length', () => {
  const ctx = formatSessionArtifactsContext([makeArtifact()]);
  assert.match(ctx, /art_plan_1/);
  assert.match(ctx, /CampusOS Implementation Plan/);
  assert.match(ctx, /4211 chars/);
  assert.match(ctx, /do not assume a saved artifact is empty/i);
});

test('selectAndCompactToolsForTightTpm cuts tool schema payload size dramatically for Groq 7K ITPM', () => {
  const rawBytes = JSON.stringify(CORE_TOOL_DEFINITIONS).length;
  const compact = selectAndCompactToolsForTightTpm({
    tools: CORE_TOOL_DEFINITIONS,
    prompt: 'Build CampusOS implementation plan and scaffold backend',
  });
  const compactBytes = JSON.stringify(compact).length;

  assert.ok(compact.some((t) => t.name === 'create_artifact'));
  assert.ok(compact.some((t) => t.name === 'read_file'));
  assert.ok(!compact.some((t) => t.name === 'browse_website'));
  assert.ok(compactBytes < rawBytes * 0.55, `Expected <55% of ${rawBytes}, got ${compactBytes}`);
});

test('compactSystemPromptForTightTpm preserves head and tail (artifact context)', () => {
  const longPrompt = `${'A'.repeat(2500)}\n### Existing Session Artifacts\n- art_1: Plan (5400 chars)`;
  const compact = compactSystemPromptForTightTpm(longPrompt, 1200);
  assert.ok(compact.length <= 1300);
  assert.match(compact, /art_1: Plan/);
});

test('compactLoopMessages shrinks oversized create_artifact toolCall arguments in prior turns', () => {
  const hugeMarkdown = '# Plan\n' + 'section detail '.repeat(450);
  const messages: CanonicalMessage[] = [
    { role: 'user', content: 'Build CampusOS' },
    {
      role: 'assistant',
      content: '',
      toolCalls: [
        {
          id: 'call_1',
          name: 'create_artifact',
          arguments: {
            title: 'CampusOS Plan',
            type: 'implementation_plan',
            contentMarkdown: hugeMarkdown,
          },
        },
      ],
    },
    {
      role: 'tool',
      toolCallId: 'call_1',
      toolName: 'create_artifact',
      content: '{"artifactId":"art_1","status":"awaiting_review"}',
    },
  ];

  const res = compactLoopMessages(messages, 800);
  assert.equal(res.compacted, true);
  assert.ok(res.estimatedTokens < 600, `Expected compacted tokens < 600, got ${res.estimatedTokens}`);
  const compactedArg = String(res.messages[1].toolCalls?.[0]?.arguments?.contentMarkdown ?? '');
  assert.match(compactedArg, /compacted \d+ chars already executed/);
});
