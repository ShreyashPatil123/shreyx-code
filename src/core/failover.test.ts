import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyCompletionError,
  isTightTpmProvider,
  parseRetryAfterMs,
  selectNextFailoverCandidate,
} from './failover';
import { compactConversationHistory, formatHandoffForPrompt } from './contextEngine';
import { formatAgentError } from '../utils/antigravityTimeline';
import type { ProviderWithStatus, SessionMessage, TaskHandoff } from './types';

function makeProviders(): ProviderWithStatus[] {
  return [
    {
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
      lastLatencyMs: 320,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      models: [
        {
          id: 'mdl_gpt_oss_120b',
          providerId: 'prov_groq',
          modelId: 'openai/gpt-oss-120b',
          displayName: 'GPT-OSS 120B (Groq Free)',
          enabled: true,
          isManual: false,
          codingScore: 88,
          toolReliability: 86,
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
          id: 'mdl_gpt_oss_20b',
          providerId: 'prov_groq',
          modelId: 'openai/gpt-oss-20b',
          displayName: 'GPT-OSS 20B (Groq Free)',
          enabled: true,
          isManual: false,
          codingScore: 80,
          toolReliability: 82,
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
    },
    {
      id: 'prov_google_gemini',
      name: 'Google Gemini',
      vendor: 'Google',
      protocol: 'gemini',
      locality: 'cloud',
      baseUrl: 'https://generativelanguage.googleapis.com',
      apiKeyEnvVar: 'GEMINI_API_KEY',
      enabled: true,
      credentialConfigured: true,
      lastTestedAt: null,
      lastStatus: 'healthy',
      lastError: null,
      lastLatencyMs: 650,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      models: [
        {
          id: 'mdl_gemini_4_hydrogen',
          providerId: 'prov_google_gemini',
          modelId: 'gemini-4-hydrogen',
          displayName: 'Gemini 4 Flash',
          enabled: true,
          isManual: false,
          codingScore: 95,
          toolReliability: 94,
          costPer1kInputUsd: 0,
          costPer1kOutputUsd: 0,
          freeClassification: 'FREE_QUOTA',
          capabilities: {
            toolCalling: true,
            structuredOutput: true,
            streaming: true,
            vision: true,
            reasoning: true,
            parallelToolCalls: true,
            contextLength: 1048576,
          },
        },
        {
          id: 'mdl_gemini_31_flash_lite',
          providerId: 'prov_google_gemini',
          modelId: 'gemini-3.1-flash-lite',
          displayName: 'Gemini 3.1 Flash-Lite',
          enabled: true,
          isManual: false,
          codingScore: 84,
          toolReliability: 88,
          costPer1kInputUsd: 0,
          costPer1kOutputUsd: 0,
          freeClassification: 'FREE_QUOTA',
          capabilities: {
            toolCalling: true,
            structuredOutput: true,
            streaming: true,
            vision: true,
            reasoning: false,
            parallelToolCalls: true,
            contextLength: 1048576,
          },
        },
      ],
    },
  ];
}

test('parseRetryAfterMs extracts seconds and minutes+seconds cleanly', () => {
  assert.equal(parseRetryAfterMs('Please try again in 28.395s. Need more tokens?'), 28395);
  assert.equal(parseRetryAfterMs('Please try again in 1m30.5s'), 90500);
  assert.equal(parseRetryAfterMs('Retry after 500ms'), 500);
  assert.equal(parseRetryAfterMs('No delay info here'), null);
});

test('classifyCompletionError distinguishes non-user AbortError timeout from user cancel', () => {
  const abortErr = new DOMException('This operation was aborted', 'AbortError');
  const timeoutCls = classifyCompletionError(abortErr, false);
  assert.equal(timeoutCls.kind, 'timeout');
  assert.equal(timeoutCls.retryableWithFailover, true);
  assert.equal(timeoutCls.cooldownWholeProvider, false);

  const userCls = classifyCompletionError(abortErr, true);
  assert.equal(userCls.kind, 'user_aborted');
  assert.equal(userCls.retryableWithFailover, false);
});

test('classifyCompletionError keeps Groq TPM 429 model-scoped instead of banning whole provider', () => {
  const groqTpm = new Error(
    'Provider "Groq Cloud" returned HTTP 429: {"error":{"message":"Rate limit reached for model `openai/gpt-oss-120b` on tokens per minute (TPM): Limit 8000, Used 5604, Requested 6182. Please try again in 28.395s."}}'
  );
  const cls = classifyCompletionError(groqTpm, false);
  assert.equal(cls.kind, 'rate_limit_tpm');
  assert.equal(cls.retryableWithFailover, true);
  assert.equal(cls.cooldownWholeProvider, false);
  assert.equal(cls.retryAfterMs, 28395);

  const dailyQuota = new Error('HTTP 429: Rate limit reached on tokens per day (TPD): Limit 200000, Used 200000.');
  const dailyCls = classifyCompletionError(dailyQuota, false);
  assert.equal(dailyCls.kind, 'quota_daily');
  assert.equal(dailyCls.cooldownWholeProvider, true);
});

test('classifyCompletionError identifies 503 overload and 413 payload too large as failover-eligible', () => {
  const overload = classifyCompletionError(new Error('{"code":503,"status":"UNAVAILABLE","message":"high demand"}'), false);
  assert.equal(overload.kind, 'transient_overload');
  assert.equal(overload.retryableWithFailover, true);

  const tooLarge = classifyCompletionError(new Error('HTTP 413: Request too large for model on TPM'), false);
  assert.equal(tooLarge.kind, 'payload_too_large');
  assert.equal(tooLarge.retryableWithFailover, true);
});

test('selectNextFailoverCandidate cycles across models and providers without repeating failed models', () => {
  const providers = makeProviders();
  const tried = new Set(['mdl_gpt_oss_120b']);

  // On TPM / payload pressure, prefer a different provider with huge context first (Gemini 4 Flash)
  const firstFallback = selectNextFailoverCandidate({
    providers,
    currentProviderId: 'prov_groq',
    triedModelIds: tried,
    requireToolCalling: true,
    effectiveMode: 'best-available',
    freeOnlyActive: false,
    preferDifferentProvider: true,
  });
  assert.equal(firstFallback?.model.id, 'mdl_gemini_4_hydrogen');

  // If Gemini 4 Flash also 503s, try Gemini 3.1 Flash-Lite
  tried.add('mdl_gemini_4_hydrogen');
  const secondFallback = selectNextFailoverCandidate({
    providers,
    currentProviderId: 'prov_google_gemini',
    triedModelIds: tried,
    requireToolCalling: true,
    effectiveMode: 'best-available',
    freeOnlyActive: false,
  });
  assert.equal(secondFallback?.model.id, 'mdl_gemini_31_flash_lite');

  // If Gemini 3.1 Flash-Lite also fails, still has GPT-OSS 20B on Groq!
  tried.add('mdl_gemini_31_flash_lite');
  const thirdFallback = selectNextFailoverCandidate({
    providers,
    currentProviderId: 'prov_google_gemini',
    triedModelIds: tried,
    requireToolCalling: true,
    effectiveMode: 'best-available',
    freeOnlyActive: false,
  });
  assert.equal(thirdFallback?.model.id, 'mdl_gpt_oss_20b');

  // Local-only mode must NEVER fail over to cloud
  const localOnly = selectNextFailoverCandidate({
    providers,
    currentProviderId: 'prov_groq',
    triedModelIds: new Set(['mdl_gpt_oss_120b']),
    requireToolCalling: true,
    effectiveMode: 'local-only',
    freeOnlyActive: false,
  });
  assert.equal(localOnly, null);
});

test('isTightTpmProvider identifies Groq Cloud', () => {
  assert.equal(
    isTightTpmProvider({ id: 'prov_groq', baseUrl: 'https://api.groq.com/openai/v1', name: 'Groq Cloud' }),
    true
  );
  assert.equal(
    isTightTpmProvider({ id: 'prov_google_gemini', baseUrl: 'https://generativelanguage.googleapis.com', name: 'Google Gemini' }),
    false
  );
});

test('compactConversationHistory deduplicates repeated identical Retry prompts and keeps tokens bounded', () => {
  const giantPrompt = 'Build ShreyX Learn with Flutter, Media3, adaptive tutor, notes, quizzes.\n'.repeat(300);
  const handoff: TaskHandoff = {
    originalObjective: giantPrompt,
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

  // Format handoff must cap originalObjective so systemPrompt does not duplicate a 20KB prompt
  const handoffText = formatHandoffForPrompt(handoff);
  assert.ok(handoffText.length < 1500, `Expected compact handoff, got ${handoffText.length} chars`);

  const mkMsg = (id: string, role: SessionMessage['role'], content: string): SessionMessage => ({
    id,
    sessionId: 'sess_test',
    role,
    agentRole: 'orchestrator',
    phase: 'understand',
    content,
    createdAt: new Date().toISOString(),
  });

  const repeatedMessages: SessionMessage[] = [
    mkMsg('m1', 'user', giantPrompt),
    mkMsg('m2', 'assistant', ''),
    mkMsg('m3', 'user', giantPrompt),
    mkMsg('m4', 'user', giantPrompt),
    mkMsg('m5', 'user', giantPrompt),
  ];

  const result = compactConversationHistory(repeatedMessages, handoff, 16000);
  const userMsgs = result.messages.filter((m) => m.role === 'user');
  assert.equal(userMsgs.length, 1, 'Repeated identical Retry prompts should collapse to 1 copy');
  assert.equal(result.compacted, true);
});

test('formatAgentError formats timeout abort and truncated Groq 429 JSON cleanly', () => {
  const abortFmt = formatAgentError('Execution error: This operation was aborted');
  assert.equal(abortFmt.title, 'Model request timed out');
  assert.match(abortFmt.summary, /timed out/i);

  const groqTruncated =
    'Execution error: Provider "Groq Cloud" returned HTTP 429: {"error":{"message":"Rate limit reached for model `openai/gpt-oss-120b` on tokens per minute (TPM): Limit 8000, Used 5604, Requested 6182. Please try again in 28.395s.","type":"tokens","code":"rate_limit_exceeded';
  const groqFmt = formatAgentError(groqTruncated);
  assert.equal(groqFmt.title, 'Rate limit or quota reached');
  assert.match(groqFmt.summary, /Rate limit reached for model/i);
  assert.ok(groqFmt.rawDetails);
});

test('classifyCompletionError recognizes thought_signature, tool_use_failed, transient_network, and 413 compaction', () => {
  const thoughtSig = classifyCompletionError(
    new Error(
      '{"error":{"code":400,"message":"Function call is missing a thought_signature in functionCall parts.","status":"INVALID_ARGUMENT"}}'
    ),
    false
  );
  assert.equal(thoughtSig.kind, 'history_protocol_mismatch');
  assert.equal(thoughtSig.shouldFlattenHistory, true);
  assert.equal(thoughtSig.retryableWithFailover, true);

  const toolMalformed = classifyCompletionError(
    new Error(
      'Provider "Groq Cloud" returned HTTP 400: {"error":{"message":"Failed to call a function. Please adjust your prompt.","type":"invalid_request_error","code":"tool_use_failed","failed_generation":"<function=list_files>"}}'
    ),
    false
  );
  assert.equal(toolMalformed.kind, 'tool_call_malformed');
  assert.equal(toolMalformed.shouldInjectToolHint, true);
  assert.equal(toolMalformed.retryableWithFailover, true);

  const networkDrop = classifyCompletionError(new Error('TypeError: fetch failed (ECONNRESET)'), false);
  assert.equal(networkDrop.kind, 'transient_network');
  assert.equal(networkDrop.retryableWithFailover, true);

  const payloadTooLarge = classifyCompletionError(
    new Error('Provider "Groq Cloud" returned HTTP 413 (retry after 4s): Request too large for model on TPM'),
    false
  );
  assert.equal(payloadTooLarge.kind, 'payload_too_large');
  assert.equal(payloadTooLarge.shouldCompactHistory, true);
  assert.equal(payloadTooLarge.retryAfterMs, 4000);
});


