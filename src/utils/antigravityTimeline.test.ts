import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  collectTurnArtifactIds,
  computeEditDiffStats,
  describeAntigravityStep,
  extractArtifactIdFromMessage,
  formatAgentError,
  formatDurationSeconds,
  getEarliestVisibleTimestampMs,
  groupMessagesIntoTurns,
  parseInlineTokens,
  parseMarkdownBlocks,
  partitionArtifactsByTimeline,
  partitionSubagentsByTimeline,
} from './antigravityTimeline';
import type { ArtifactRecord, SessionMessage, SubagentRun } from '../core/types';

describe('Antigravity Response Timeline & Markdown Utilities', () => {
  it('parses headings, lists, checklists, tables, blockquotes, and streaming code blocks cleanly', () => {
    const md = [
      '## Summary',
      'Fixed **schema** validation in `geminiAdapter.ts`.',
      '',
      '- [x] Normalized array `items`',
      '- [ ] Verify live chat',
      '',
      '| File | Status |',
      '| --- | --- |',
      '| `geminiSchema.ts` | Ready |',
      '',
      '```ts',
      'const ok = true;',
    ].join('\n');

    const blocks = parseMarkdownBlocks(md);
    assert.equal(blocks[0].type, 'heading');
    assert.equal(blocks[1].type, 'paragraph');
    assert.equal(blocks[2].type, 'list');
    if (blocks[2].type === 'list') {
      assert.equal(blocks[2].items[0].checked, true);
      assert.equal(blocks[2].items[1].checked, false);
    }
    assert.equal(blocks[3].type, 'table');
    if (blocks[3].type === 'table') {
      assert.deepEqual(blocks[3].headers, ['File', 'Status']);
      assert.equal(blocks[3].rows.length, 1);
    }
    assert.equal(blocks[4].type, 'code');
    if (blocks[4].type === 'code') {
      assert.equal(blocks[4].lang, 'ts');
      assert.equal(blocks[4].incomplete, true);
    }

    const inline = parseInlineTokens('Fixed **schema** in `gemini.ts` and [docs](https://example.com)');
    assert.equal(inline.some((t) => t.type === 'bold' && t.value === 'schema'), true);
    assert.equal(inline.some((t) => t.type === 'code' && t.value === 'gemini.ts'), true);
    assert.equal(inline.some((t) => t.type === 'link' && t.href === 'https://example.com'), true);
  });

  it('computes accurate net line additions and deletions for edit_file calls', () => {
    const stats = computeEditDiffStats('edit_file', {
      oldText: 'line1\noldA\noldB\nline4',
      newText: 'line1\nnewA\nline4',
    });
    assert.ok(stats);
    assert.equal(stats.removed, 2);
    assert.equal(stats.added, 1);
    assert.equal(stats.previewLines.filter((l) => l.kind === 'del').length, 2);
    assert.equal(stats.previewLines.filter((l) => l.kind === 'add').length, 1);
  });

  it('parses raw Gemini JSON ApiError blobs into clean human-readable summaries', () => {
    const raw =
      'Execution error: {"error":{"code":400,"message":"Invalid JSON payload received. Unknown name","status":"INVALID_ARGUMENT"}}';
    const formatted = formatAgentError(raw);
    assert.equal(formatted.title, 'Invalid model request');
    assert.equal(formatted.summary, 'Invalid JSON payload received. Unknown name');
    assert.ok(formatted.rawDetails && formatted.rawDetails.includes('INVALID_ARGUMENT'));
  });

  it('describes tool steps and groups session messages into chronological turns', () => {
    const base: Omit<SessionMessage, 'id' | 'role' | 'content'> = {
      sessionId: 's1',
      agentRole: 'orchestrator',
      phase: 'execute',
      createdAt: new Date().toISOString(),
    };
    const msgs: SessionMessage[] = [
      { ...base, id: 'm1', role: 'user', content: 'Inspect App.tsx' },
      {
        ...base,
        id: 'm2',
        role: 'tool',
        content: 'read_file (ok)',
        toolName: 'read_file',
        toolArgs: { path: 'src/App.tsx', startLine: 1, endLine: 40 },
        toolSuccess: true,
      },
      {
        ...base,
        id: 'm3',
        role: 'assistant',
        content: 'Inspected `src/App.tsx`.',
        thoughtSummary: 'Check App entry point first.',
        thoughtDurationMs: 1450,
      },
    ];

    const step = describeAntigravityStep(msgs[1]);
    assert.equal(step.verb, 'Analyzed');
    assert.equal(step.target, 'src/App.tsx');
    assert.equal(step.detail, 'L1–40');
    assert.equal(formatDurationSeconds(1450), '1.5s');

    const turns = groupMessagesIntoTurns(msgs);
    assert.equal(turns.length, 1);
    assert.equal(turns[0].userMessage?.id, 'm1');
    assert.equal(turns[0].items.length, 2);
  });

  it('collects unique generated artifact IDs per chat turn so they render at the bottom of that turn', () => {
    const base: Omit<SessionMessage, 'id' | 'role' | 'content'> = {
      sessionId: 's1',
      agentRole: 'orchestrator',
      phase: 'plan',
      createdAt: new Date().toISOString(),
    };
    const msgs: SessionMessage[] = [
      { ...base, id: 'u1', role: 'user', content: 'Create CampusOS plan' },
      {
        ...base,
        id: 't1',
        role: 'tool',
        content: 'create_artifact (ok)',
        toolName: 'create_artifact',
        toolResult: JSON.stringify({ artifactId: 'art_1', title: 'CampusOS Plan' }),
        toolSuccess: true,
      },
      {
        ...base,
        id: 't2',
        role: 'tool',
        content: 'update_artifact (ok)',
        toolName: 'update_artifact',
        toolArgs: { artifactId: 'art_1' },
        toolResult: JSON.stringify({ artifactId: 'art_1' }),
        toolSuccess: true,
      },
      {
        ...base,
        id: 'a1',
        role: 'assistant',
        content: 'Created the CampusOS implementation plan for your review.',
      },
      { ...base, id: 'u2', role: 'user', content: 'Now explain phase 1' },
      {
        ...base,
        id: 'a2',
        role: 'assistant',
        content: 'Phase 1 sets up the core FastAPI and PostgreSQL scaffolding.',
      },
    ];

    assert.equal(extractArtifactIdFromMessage(msgs[1]), 'art_1');
    assert.equal(extractArtifactIdFromMessage(msgs[3]), null);

    const turns = groupMessagesIntoTurns(msgs);
    assert.equal(turns.length, 2);
    assert.deepEqual(collectTurnArtifactIds(turns[0]), ['art_1']);
    assert.deepEqual(collectTurnArtifactIds(turns[1]), []);
  });

  it('anchors earlier unloaded/collapsed artifacts above visible turns instead of sticking them to the bottom', () => {
    const mkArtifact = (
      id: string,
      type: ArtifactRecord['type'],
      title: string,
      status: ArtifactRecord['status'],
      createdAt: string
    ): ArtifactRecord => ({
      id,
      projectId: 'proj_1',
      sessionId: 's1',
      taskId: null,
      type,
      title,
      summary: `${title} summary`,
      contentMarkdown: `# ${title}`,
      simpleExplanation: '',
      diagrams: [],
      citations: [],
      status,
      version: 1,
      exportedPath: null,
      comments: [],
      createdAt,
      updatedAt: createdAt,
    });
    const planCreatedEarly = mkArtifact(
      'art_early_plan',
      'implementation_plan',
      'CampusOS Platform - Implementation Plan',
      'in_progress',
      '2026-12-11T03:47:31.694Z'
    );
    const collapsedTurnArtifact = mkArtifact(
      'art_collapsed_turn',
      'implementation_plan',
      'Collapsed Spec',
      'approved',
      '2026-12-11T10:50:00.000Z'
    );
    const newTailArtifact = mkArtifact(
      'art_recent_tail',
      'walkthrough',
      'Final Walkthrough',
      'approved',
      '2026-12-11T11:30:00.000Z'
    );

    const earliestVisibleTsMs = getEarliestVisibleTimestampMs([
      {
        id: 'turn_visible_1',
        userMessage: {
          id: 'turn_visible_1',
          sessionId: 's1',
          role: 'user',
          agentRole: 'orchestrator',
          phase: 'execute',
          content: 'Continue',
          createdAt: '2026-12-11T11:00:00.000Z',
        },
        items: [],
      },
    ]);
    assert.equal(earliestVisibleTsMs, Date.parse('2026-12-11T11:00:00.000Z'));

    const res = partitionArtifactsByTimeline({
      artifacts: [planCreatedEarly, collapsedTurnArtifact, newTailArtifact],
      visibleAttachedArtifactIds: new Set<string>(),
      earlierHiddenAttachedArtifactIds: new Set(['art_collapsed_turn']),
      earliestVisibleTsMs,
    });
    assert.deepEqual(
      res.earlier.map((a) => a.id),
      ['art_early_plan', 'art_collapsed_turn']
    );
    assert.deepEqual(
      res.bottom.map((a) => a.id),
      ['art_recent_tail']
    );
  });

  it('keeps active or tail-window parallel subagent batches near the live tail and older batches above', () => {
    const earliestVisibleTsMs = Date.parse('2026-12-11T11:00:00.000Z');
    const mkSub = (id: string, batchId: string, status: SubagentRun['status'], createdAt: string): SubagentRun => ({
      id,
      sessionId: 's1',
      parentAgentId: null,
      role: 'developer',
      batchId,
      task: 'Work',
      modelId: 'model',
      allowedTools: [],
      depth: 1,
      status,
      outputSummary: '',
      lockedFiles: [],
      inputTokens: 0,
      outputTokens: 0,
      createdAt,
      updatedAt: createdAt,
    });

    const oldCompleted = mkSub('s_old', 'batch_old', 'completed', '2026-12-11T04:00:00.000Z');
    const oldRunningBatch = mkSub('s_run', 'batch_active', 'running', '2026-12-11T10:59:00.000Z');
    const newTailDone = mkSub('s_new', 'batch_new', 'completed', '2026-12-11T11:05:00.000Z');

    const part = partitionSubagentsByTimeline({
      subagents: [oldCompleted, oldRunningBatch, newTailDone],
      earliestVisibleTsMs,
    });
    assert.deepEqual(
      part.earlier.map((s) => s.id),
      ['s_old']
    );
    assert.deepEqual(
      part.tail.map((s) => s.id),
      ['s_run', 's_new']
    );
  });
});
