import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SKIP_THOUGHT_SIGNATURE_VALIDATOR,
  buildSanitizedAnthropicMessages,
  buildSanitizedGeminiContents,
  buildSanitizedOpenAIMessages,
  compactLoopMessages,
  extractGeminiToolCalls,
  flattenToolHistoryToText,
  mergeGeminiStreamParts,
} from './historySanitizer';
import type { CanonicalMessage } from './types';

test('buildSanitizedGeminiContents attaches skip_thought_signature_validator on cross-provider Groq tool calls', () => {
  const messages: CanonicalMessage[] = [
    { role: 'user', content: 'Inspect the repository' },
    {
      role: 'assistant',
      content: 'Let me inspect the workspace first.',
      rawProviderProtocol: 'openai-compatible',
      toolCalls: [
        { id: 'call_groq_1', name: 'list_files', arguments: { directory: '.' } },
        { id: 'call_groq_2', name: 'read_file', arguments: { path: 'docs/ARCHITECTURE.md' } },
      ],
    },
    { role: 'tool', toolCallId: 'call_groq_1', toolName: 'list_files', content: '{"files":["docs/ARCHITECTURE.md"]}' },
    { role: 'tool', toolCallId: 'call_groq_2', toolName: 'read_file', content: '# Architecture' },
  ];

  const contents = buildSanitizedGeminiContents(messages);
  assert.equal(contents.length, 3);
  assert.equal(contents[0].role, 'user');
  assert.equal(contents[1].role, 'model');
  assert.equal(contents[2].role, 'user');

  const fnParts = (contents[1].parts ?? []).filter((p) => 'functionCall' in p && p.functionCall);
  assert.equal(fnParts.length, 2);
  for (const part of fnParts) {
    assert.equal(part.thoughtSignature, SKIP_THOUGHT_SIGNATURE_VALIDATOR);
  }

  const respParts = (contents[2].parts ?? []).filter((p) => 'functionResponse' in p && p.functionResponse);
  assert.equal(respParts.length, 2);
  assert.equal(respParts[0].functionResponse?.name, 'list_files');
  assert.equal(respParts[1].functionResponse?.name, 'read_file');
});

test('buildSanitizedGeminiContents preserves authentic Gemini thoughtSignature when replaying native Gemini turn', () => {
  const realSig = 'Cm8KAXLI2nxFakeAuthenticThoughtSignatureBytes12345';
  const rawContent = {
    role: 'model' as const,
    parts: [
      { text: 'Thinking about layout', thought: true },
      { functionCall: { id: 'fc_1', name: 'list_files', args: { directory: '.' } }, thoughtSignature: realSig },
    ],
  };

  const messages: CanonicalMessage[] = [
    { role: 'user', content: 'Inspect files' },
    {
      role: 'assistant',
      content: '',
      rawProviderProtocol: 'gemini',
      rawProviderContent: rawContent,
      toolCalls: [{ id: 'fc_1', name: 'list_files', arguments: { directory: '.' }, thoughtSignature: realSig }],
    },
    { role: 'tool', toolCallId: 'fc_1', toolName: 'list_files', content: 'package.json' },
  ];

  const contents = buildSanitizedGeminiContents(messages);
  const modelParts = contents[1].parts ?? [];
  const fnPart = modelParts.find((p) => p.functionCall?.name === 'list_files');
  assert.ok(fnPart);
  assert.equal(fnPart.thoughtSignature, realSig);
});

test('buildSanitizedGeminiContents demotes orphaned tool outputs to plain text so Gemini never rejects ordering', () => {
  const messages: CanonicalMessage[] = [
    { role: 'tool', toolCallId: 'orphan_1', toolName: 'read_file', content: 'README content' },
    { role: 'user', content: 'Summarize what you found' },
  ];

  const contents = buildSanitizedGeminiContents(messages);
  assert.equal(contents.length, 1);
  assert.equal(contents[0].role, 'user');
  const combinedText = (contents[0].parts ?? []).map((p) => p.text ?? '').join('\n');
  assert.match(combinedText, /\[Observed output from read_file\]/);
  assert.match(combinedText, /Summarize what you found/);
  assert.equal(
    (contents[0].parts ?? []).some((p) => Boolean(p.functionResponse)),
    false
  );
});

test('mergeGeminiStreamParts coalesces text & thought chunks while preserving functionCall thoughtSignature', () => {
  const merged = mergeGeminiStreamParts([
    { text: 'First ', thought: true },
    { text: 'thought.', thought: true },
    { text: 'Hello ' },
    { text: 'world' },
    {
      functionCall: { id: 'fc_a', name: 'read_file', args: { path: 'a.ts' } },
      thoughtSignature: 'sig_abc',
    },
  ]);

  assert.equal(merged.length, 3);
  assert.equal(merged[0].thought, true);
  assert.equal(merged[0].text, 'First thought.');
  assert.equal(merged[1].text, 'Hello world');
  assert.equal(merged[2].functionCall?.name, 'read_file');
  assert.equal(merged[2].thoughtSignature, 'sig_abc');

  const extracted = extractGeminiToolCalls(merged);
  assert.equal(extracted.length, 1);
  assert.equal(extracted[0].thoughtSignature, 'sig_abc');
  assert.equal(extracted[0].name, 'read_file');
});

test('buildSanitizedOpenAIMessages pairs tool results cleanly and demotes orphaned or interrupted tool turns', () => {
  const messages: CanonicalMessage[] = [
    { role: 'user', content: 'Check package.json' },
    {
      role: 'assistant',
      content: '',
      toolCalls: [{ id: 'tc_1', name: 'read_file', arguments: { path: 'package.json' } }],
    },
    { role: 'tool', toolCallId: 'tc_1', toolName: 'read_file', content: '{"name":"demo"}' },
    // Orphaned tool result with unknown id
    { role: 'tool', toolCallId: 'tc_unknown', toolName: 'list_files', content: 'index.ts' },
    { role: 'user', content: 'Now explain it' },
  ];

  const out = buildSanitizedOpenAIMessages('You are a coding agent.', messages);
  assert.equal(out[0].role, 'system');
  assert.equal(out[1].role, 'user');
  assert.equal(out[2].role, 'assistant');
  assert.equal(out[3].role, 'tool');
  assert.equal(out[3].tool_call_id, 'tc_1');
  // Orphan must have been demoted to a user text message, never left as an orphan role='tool'
  assert.equal(out[4].role, 'user');
  assert.match(String(out[4].content), /list_files/);
});

test('buildSanitizedAnthropicMessages groups parallel tool results into one user turn', () => {
  const messages: CanonicalMessage[] = [
    { role: 'user', content: 'Read two files' },
    {
      role: 'assistant',
      content: 'Reading both',
      toolCalls: [
        { id: 't1', name: 'read_file', arguments: { path: 'a.ts' } },
        { id: 't2', name: 'read_file', arguments: { path: 'b.ts' } },
      ],
    },
    { role: 'tool', toolCallId: 't1', toolName: 'read_file', content: 'file A' },
    { role: 'tool', toolCallId: 't2', toolName: 'read_file', content: 'file B' },
  ];

  const out = buildSanitizedAnthropicMessages(messages);
  assert.equal(out.length, 3);
  assert.equal(out[2].role, 'user');
  assert.ok(Array.isArray(out[2].content));
  const blocks = out[2].content as Array<Record<string, unknown>>;
  assert.equal(blocks.length, 2);
  assert.equal(blocks[0].type, 'tool_result');
  assert.equal(blocks[1].type, 'tool_result');
});

test('compactLoopMessages shrinks old bulky tool outputs while preserving recent tool pairs intact', () => {
  const hugeOutput = 'line of output\n'.repeat(1500);
  const messages: CanonicalMessage[] = [
    { role: 'user', content: 'Build the application' },
    {
      role: 'assistant',
      content: 'Step 1',
      toolCalls: [{ id: 'tc1', name: 'read_file', arguments: { path: 'big1.ts' } }],
    },
    { role: 'tool', toolCallId: 'tc1', toolName: 'read_file', content: hugeOutput },
    {
      role: 'assistant',
      content: 'Step 2',
      toolCalls: [{ id: 'tc2', name: 'read_file', arguments: { path: 'big2.ts' } }],
    },
    { role: 'tool', toolCallId: 'tc2', toolName: 'read_file', content: hugeOutput },
    {
      role: 'assistant',
      content: 'Step 3',
      toolCalls: [{ id: 'tc3', name: 'read_file', arguments: { path: 'small.ts' } }],
    },
    { role: 'tool', toolCallId: 'tc3', toolName: 'read_file', content: 'export const ok = true;' },
  ];

  const { messages: compacted, compacted: didCompact } = compactLoopMessages(messages, 3000);
  assert.equal(didCompact, true);
  assert.equal(compacted[0].role, 'user');
  const lastMsg = compacted[compacted.length - 1];
  assert.equal(lastMsg.role, 'tool');
  assert.equal(lastMsg.toolCallId, 'tc3');
  assert.equal(lastMsg.content, 'export const ok = true;');
  // Ensure the assistant paired with tc3 is immediately before it
  assert.equal(compacted[compacted.length - 2].role, 'assistant');
  assert.equal(compacted[compacted.length - 2].toolCalls?.[0]?.id, 'tc3');
});

test('flattenToolHistoryToText removes structured toolCalls and rawProviderContent cleanly', () => {
  const messages: CanonicalMessage[] = [
    { role: 'user', content: 'Inspect repo' },
    {
      role: 'assistant',
      content: 'Checking files',
      rawProviderProtocol: 'gemini',
      rawProviderContent: { role: 'model', parts: [] },
      toolCalls: [{ id: 'tc1', name: 'list_files', arguments: { directory: '.' } }],
    },
    { role: 'tool', toolCallId: 'tc1', toolName: 'list_files', content: '["package.json"]' },
  ];

  const flattened = flattenToolHistoryToText(messages);
  for (const m of flattened) {
    assert.equal(m.toolCalls, undefined);
    assert.equal(m.rawProviderContent, undefined);
    assert.notEqual(m.role, 'tool');
  }
  const combined = flattened.map((m) => m.content).join('\n');
  assert.match(combined, /list_files/);
  assert.match(combined, /package\.json/);
});
