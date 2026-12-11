import test from 'node:test';
import assert from 'node:assert/strict';
import { selectModelForTask } from './router';
import type { ProviderWithStatus, RoutingPolicy } from './types';

function makeProviders(): ProviderWithStatus[] {
  return [
    {
      id: 'prov_cloud',
      name: 'Cloud Provider',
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
      lastLatencyMs: 400,
      createdAt: '',
      updatedAt: '',
      models: [
        {
          id: 'm_cloud_pro',
          providerId: 'prov_cloud',
          modelId: 'cloud-pro',
          displayName: 'Cloud Pro',
          capabilities: {
            toolCalling: true,
            structuredOutput: true,
            streaming: true,
            vision: true,
            reasoning: true,
            parallelToolCalls: true,
            contextLength: 200000,
          },
          costPer1kInputUsd: 0.003,
          costPer1kOutputUsd: 0.015,
          avgLatencyMs: 700,
          codingScore: 95,
          toolReliability: 96,
          isManual: true,
          enabled: true,
        },
        {
          id: 'm_cloud_lite',
          providerId: 'prov_cloud',
          modelId: 'cloud-lite',
          displayName: 'Cloud Lite',
          capabilities: {
            toolCalling: true,
            structuredOutput: true,
            streaming: true,
            vision: false,
            reasoning: false,
            parallelToolCalls: true,
            contextLength: 128000,
          },
          costPer1kInputUsd: 0.0001,
          costPer1kOutputUsd: 0.0003,
          avgLatencyMs: 250,
          codingScore: 82,
          toolReliability: 88,
          isManual: true,
          enabled: true,
        },
      ],
    },
    {
      id: 'prov_local',
      name: 'Ollama Local',
      vendor: 'Ollama',
      protocol: 'ollama',
      locality: 'local',
      baseUrl: 'http://127.0.0.1:11434',
      apiKeyEnvVar: null,
      enabled: true,
      credentialConfigured: true,
      lastTestedAt: null,
      lastStatus: 'healthy',
      lastError: null,
      lastLatencyMs: 600,
      createdAt: '',
      updatedAt: '',
      models: [
        {
          id: 'm_local_coder',
          providerId: 'prov_local',
          modelId: 'qwen2.5-coder:14b',
          displayName: 'Qwen 2.5 Coder 14B',
          capabilities: {
            toolCalling: true,
            structuredOutput: true,
            streaming: true,
            vision: false,
            reasoning: false,
            parallelToolCalls: false,
            contextLength: 32768,
          },
          costPer1kInputUsd: 0,
          costPer1kOutputUsd: 0,
          avgLatencyMs: 800,
          codingScore: 84,
          toolReliability: 82,
          isManual: true,
          enabled: true,
        },
      ],
    },
  ];
}

const basePolicy: RoutingPolicy = {
  mode: 'best-available',
  allowFallback: true,
  maxCostPerSessionUsd: 5,
  roleOverrides: {},
  manualModelId: null,
};

test('local-only mode strictly selects local model and NEVER falls back to cloud', () => {
  const providers = makeProviders();
  const decision = selectModelForTask(providers, { ...basePolicy, mode: 'local-only' }, {
    role: 'developer',
    requireToolCalling: true,
  });
  assert.equal(decision.provider.locality, 'local');
  assert.equal(decision.selectedModel.id, 'm_local_coder');

  // Disable local provider — must throw instead of silently routing to cloud
  providers[1].enabled = false;
  assert.throws(
    () =>
      selectModelForTask(providers, { ...basePolicy, mode: 'local-only' }, {
        role: 'developer',
        requireToolCalling: true,
      }),
    /Cloud fallback is strictly disabled/i
  );
});

test('best-available vs cost-efficient routing selects appropriate models transparently', () => {
  const providers = makeProviders();
  const best = selectModelForTask(providers, { ...basePolicy, mode: 'best-available' }, {
    role: 'architect',
    requireToolCalling: true,
  });
  assert.equal(best.selectedModel.id, 'm_cloud_pro');

  const cheap = selectModelForTask(providers, { ...basePolicy, mode: 'cost-efficient' }, {
    role: 'developer',
    requireToolCalling: true,
  });
  assert.ok(cheap.selectedModel.id === 'm_local_coder' || cheap.selectedModel.id === 'm_cloud_lite');
  assert.notEqual(cheap.selectedModel.id, 'm_cloud_pro');
});

test('role override is respected when model satisfies capability and locality constraints', () => {
  const providers = makeProviders();
  const decision = selectModelForTask(
    providers,
    { ...basePolicy, roleOverrides: { tester: 'm_cloud_lite' } },
    { role: 'tester', requireToolCalling: true }
  );
  assert.equal(decision.selectedModel.id, 'm_cloud_lite');
  assert.match(decision.reason, /role routing matrix/i);
});

test('two-speed taskTier routing prefers fast capable coder for fast_execution and flagship for planning', () => {
  const providers = makeProviders();
  // Simulate observed slow latency on heavyweight reasoning flagship
  providers[0].models[0].avgLatencyMs = 14_500;
  providers[0].models[1].avgLatencyMs = 350;

  const planning = selectModelForTask(providers, { ...basePolicy, mode: 'best-available' }, {
    role: 'orchestrator',
    taskTier: 'planning',
    requireToolCalling: true,
  });
  assert.equal(planning.selectedModel.id, 'm_cloud_pro');

  const fastExec = selectModelForTask(providers, { ...basePolicy, mode: 'best-available' }, {
    role: 'developer',
    taskTier: 'fast_execution',
    requireToolCalling: true,
  });
  assert.equal(fastExec.selectedModel.id, 'm_cloud_lite');
});
