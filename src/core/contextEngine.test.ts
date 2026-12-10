import test from 'node:test';
import assert from 'node:assert/strict';
import { compactConversationHistory, estimateTokens, formatHandoffForPrompt } from './contextEngine';
import { createEmptyHandoff } from './db';
import type { SessionMessage } from './types';

test('compactConversationHistory shrinks long histories while preserving structured TaskHandoff', () => {
  const handoff = createEmptyHandoff('Implement universal provider discovery and tests');
  handoff.filesModified = ['src/core/providers/registry.ts'];
  handoff.decisionsMade = ['Store env var references instead of raw API keys'];

  const longHistory: SessionMessage[] = Array.from({ length: 20 }, (_, i) => ({
    id: `m_${i}`,
    sessionId: 's_1',
    role: i % 2 === 0 ? 'user' : 'assistant',
    agentRole: 'developer',
    phase: 'execute',
    content: `Step ${i}: ${'engineering context '.repeat(45)}`,
    createdAt: new Date().toISOString(),
  }));

  const compacted = compactConversationHistory(longHistory, handoff, 1800);
  assert.equal(compacted.compacted, true);
  assert.ok(compacted.messages.length < longHistory.length);
  assert.ok(compacted.messages[0].content.includes('Implement universal provider discovery and tests'));
  assert.ok(compacted.messages[0].content.includes('src/core/providers/registry.ts'));
});

test('formatHandoffForPrompt includes objective, plan steps, and tests executed', () => {
  const handoff = createEmptyHandoff('Fix path traversal bug');
  handoff.testsExecuted.push({
    command: 'npm test',
    passed: true,
    summary: 'All 6 unit tests passed',
    timestamp: new Date().toISOString(),
  });
  const text = formatHandoffForPrompt(handoff);
  assert.ok(text.includes('Fix path traversal bug'));
  assert.ok(text.includes('PASS `npm test`'));
  assert.ok(estimateTokens(text) > 10);
});
