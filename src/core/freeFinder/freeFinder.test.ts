import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { classifyService, computeProviderGroup, isModelEligibleForFreeOnly } from './classifier';
import { CredentialVault, maskApiKey } from './vault';
import { FreeOAuthManager, generatePkcePair } from './oauthManager';
import { computeRegistryChanges } from './discoveryEngine';
import { selectModelForTask } from '../router';
import type { FreeModelEntry, FreeProviderEntry, FreeRegistrySnapshot, ProviderAccountStatus } from './types';
import type { ProviderWithStatus, RoutingPolicy } from '../types';

function makeBaseEvidence(overrides: Partial<FreeProviderEntry['evidence']> = {}): FreeProviderEntry['evidence'] {
  return {
    creditCardRequired: false,
    fundedAccountRequired: false,
    creditPurchaseRequired: false,
    accessExpires: false,
    quotaRenews: true,
    nonCommercialOnly: false,
    dataRetentionNote: 'Documented API terms.',
    usageRestrictions: 'Rate limited.',
    confidence: 'high',
    summary: 'Verified free developer tier.',
    ...overrides,
  };
}

test('classifyService: $0 catalogue listing without billing proof fails closed as UNVERIFIED', () => {
  const res = classifyService({
    locality: 'cloud',
    inputPricePerMillionUsd: 0,
    outputPricePerMillionUsd: 0,
    evidence: makeBaseEvidence({
      creditCardRequired: null,
      quotaRenews: null,
      confidence: 'low',
    }),
  });
  assert.equal(res.classification, 'UNVERIFIED');
  assert.equal(res.eligibleForFreeOnly, false);
});

test('classifyService: conflicting pricing or disappeared source fails closed as UNVERIFIED', () => {
  const conflict = classifyService({
    locality: 'cloud',
    inputPricePerMillionUsd: 0,
    outputPricePerMillionUsd: 0,
    isRecurringFreeTier: true,
    evidence: makeBaseEvidence({ pricingConflicting: true }),
  });
  assert.equal(conflict.classification, 'UNVERIFIED');
  assert.equal(conflict.eligibleForFreeOnly, false);

  const disappeared = classifyService({
    locality: 'cloud',
    inputPricePerMillionUsd: 0,
    outputPricePerMillionUsd: 0,
    isRecurringFreeTier: true,
    evidence: makeBaseEvidence({ sourceDisappeared: true }),
  });
  assert.equal(disappeared.classification, 'UNVERIFIED');
  assert.equal(disappeared.eligibleForFreeOnly, false);
});

test('classifyService: funded account or credit purchase required is PAID; credit card required is PROMOTIONAL_CREDIT', () => {
  const paid = classifyService({
    locality: 'cloud',
    inputPricePerMillionUsd: 0,
    outputPricePerMillionUsd: 0,
    evidence: makeBaseEvidence({ fundedAccountRequired: true }),
  });
  assert.equal(paid.classification, 'PAID');
  assert.equal(paid.eligibleForFreeOnly, false);

  const cardRequired = classifyService({
    locality: 'cloud',
    inputPricePerMillionUsd: 0,
    outputPricePerMillionUsd: 0,
    isRecurringFreeTier: true,
    evidence: makeBaseEvidence({ creditCardRequired: true }),
  });
  assert.equal(cardRequired.classification, 'PROMOTIONAL_CREDIT');
  assert.equal(cardRequired.eligibleForFreeOnly, false);
});

test('classifyService: separates TRIAL, PROMOTIONAL_CREDIT, RECURRING_FREE, FREE_QUOTA, FREE_MODEL, LOCAL_SELF_HOSTED', () => {
  assert.equal(
    classifyService({
      locality: 'cloud',
      inputPricePerMillionUsd: 0,
      outputPricePerMillionUsd: 0,
      isTrialOnly: true,
      evidence: makeBaseEvidence({ accessExpires: true, quotaRenews: false }),
    }).classification,
    'TRIAL'
  );

  assert.equal(
    classifyService({
      locality: 'cloud',
      inputPricePerMillionUsd: 0,
      outputPricePerMillionUsd: 0,
      isPromotionalCredit: true,
      evidence: makeBaseEvidence({ accessExpires: true, quotaRenews: false }),
    }).classification,
    'PROMOTIONAL_CREDIT'
  );

  const recurring = classifyService({
    locality: 'cloud',
    inputPricePerMillionUsd: 0,
    outputPricePerMillionUsd: 0,
    isRecurringFreeTier: true,
    evidence: makeBaseEvidence(),
  });
  assert.equal(recurring.classification, 'RECURRING_FREE');
  assert.equal(recurring.eligibleForFreeOnly, true);

  const quota = classifyService({
    locality: 'cloud',
    inputPricePerMillionUsd: 0,
    outputPricePerMillionUsd: 0,
    hasRecurringQuotaAllowance: true,
    evidence: makeBaseEvidence(),
  });
  assert.equal(quota.classification, 'FREE_QUOTA');
  assert.equal(quota.eligibleForFreeOnly, true);

  const model = classifyService({
    locality: 'cloud',
    inputPricePerMillionUsd: 0,
    outputPricePerMillionUsd: 0,
    isSpecificFreeModelOnly: true,
    evidence: makeBaseEvidence({ quotaRenews: false }),
  });
  assert.equal(model.classification, 'FREE_MODEL');
  assert.equal(model.eligibleForFreeOnly, true);

  const local = classifyService({
    locality: 'local',
    inputPricePerMillionUsd: 0,
    outputPricePerMillionUsd: 0,
    evidence: makeBaseEvidence(),
  });
  assert.equal(local.classification, 'LOCAL_SELF_HOSTED');
  assert.equal(local.eligibleForFreeOnly, true);
});

test('CredentialVault: AES-256-GCM disk encryption, no plaintext on disk, user/provider isolation, expiry, revocation', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shreyx-vault-test-'));
  const prevForce = process.env.SHREYX_FORCE_LOCAL_VAULT;
  process.env.SHREYX_FORCE_LOCAL_VAULT = '1';

  try {
    const vault = new CredentialVault({ dataDir: tmpDir, masterPassphrase: 'unit-test-master-passphrase' });
    const rawSecret = 'sk-or-v1-super-secret-token-9876543210';

    const meta = vault.setSecret({
      providerId: 'prov_openrouter',
      secret: rawSecret,
      authMethod: 'oauth_pkce',
      userId: 'alice',
    });

    assert.equal(meta.maskedCredential, maskApiKey(rawSecret));
    assert.ok(!meta.maskedCredential.includes('super-secret'));

    // Verify encrypted vault file on disk does NOT contain plaintext secret
    const diskRaw = fs.readFileSync(path.join(tmpDir, 'vault.enc.json'), 'utf8');
    assert.ok(!diskRaw.includes(rawSecret), 'Vault file on disk must never contain plaintext secret');

    // Round-trip decryption for owner succeeds
    const loaded = vault.getSecret('prov_openrouter', 'alice');
    assert.equal(loaded?.secret, rawSecret);

    // User isolation: different user cannot access Alice's secret
    assert.equal(vault.getSecret('prov_openrouter', 'bob'), null);
    assert.equal(vault.hasSecret('prov_openrouter', 'bob'), false);

    // Expired token returns null and hasSecret=false
    vault.setSecret({
      providerId: 'prov_hf',
      secret: 'hf_expired_token_1234567890',
      authMethod: 'oauth_pkce',
      userId: 'alice',
      expiresAt: new Date(Date.now() - 5000).toISOString(),
    });
    assert.equal(vault.hasSecret('prov_hf', 'alice'), false);
    assert.equal(vault.getSecret('prov_hf', 'alice'), null);
    assert.equal(vault.isExpired('prov_hf', 'alice'), true);

    // Revocation / deletion removes entry cleanly
    assert.equal(vault.deleteSecret('prov_openrouter', 'alice'), true);
    assert.equal(vault.hasSecret('prov_openrouter', 'alice'), false);
    assert.equal(vault.getSecret('prov_openrouter', 'alice'), null);
  } finally {
    if (prevForce === undefined) delete process.env.SHREYX_FORCE_LOCAL_VAULT;
    else process.env.SHREYX_FORCE_LOCAL_VAULT = prevForce;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('FreeOAuthManager: PKCE S256 derivation, single-use state validation, and mismatch rejection', () => {
  const pair = generatePkcePair();
  const expectedChallenge = crypto.createHash('sha256').update(pair.codeVerifier).digest('base64url');
  assert.equal(pair.codeChallenge, expectedChallenge);

  const mgr = new FreeOAuthManager();
  const started = mgr.startPkceFlow('openrouter', 'https://example.run.app');
  assert.ok(started.authorizationUrl.startsWith('https://openrouter.ai/auth?'));
  assert.ok(started.authorizationUrl.includes('code_challenge_method=S256'));
  assert.equal(started.callbackUrl, 'https://example.run.app/auth/openrouter/callback');

  // Wrong provider rejects state
  assert.throws(() => mgr.consumeSession(started.state, 'huggingface'), /does not match/i);

  // Valid consume returns PKCE session once
  const session = mgr.consumeSession(started.state, 'openrouter');
  assert.equal(session.providerId, 'openrouter');
  assert.equal(
    crypto.createHash('sha256').update(session.codeVerifier).digest('base64url'),
    session.codeChallenge
  );

  // Replaying the same state must fail (single-use)
  assert.throws(() => mgr.consumeSession(started.state, 'openrouter'), /invalid|expired|used/i);
});

test('selectModelForTask: strict Free-Only mode blocks paid, trial, promo, unverified, exhausted, AND paid manual overrides', () => {
  const now = new Date().toISOString();
  const providers: ProviderWithStatus[] = [
    {
      id: 'prov_paid_openai',
      name: 'OpenAI Paid',
      vendor: 'OpenAI',
      protocol: 'openai-compatible',
      locality: 'cloud',
      baseUrl: 'https://api.openai.com/v1',
      apiKeyEnvVar: 'OPENAI_API_KEY',
      enabled: true,
      credentialConfigured: true,
      lastTestedAt: now,
      lastStatus: 'healthy',
      lastError: null,
      lastLatencyMs: 200,
      createdAt: now,
      updatedAt: now,
      models: [
        {
          id: 'mdl_paid_gpt',
          providerId: 'prov_paid_openai',
          modelId: 'gpt-5',
          displayName: 'GPT-5 Paid',
          capabilities: {
            toolCalling: true,
            structuredOutput: true,
            streaming: true,
            vision: true,
            reasoning: true,
            parallelToolCalls: true,
            contextLength: 200000,
          },
          costPer1kInputUsd: 0.005,
          costPer1kOutputUsd: 0.015,
          codingScore: 99,
          toolReliability: 99,
          isManual: false,
          enabled: true,
          freeClassification: 'PAID',
          availabilityStatus: 'available',
        },
      ],
    },
    {
      id: 'prov_cohere_trial',
      name: 'Cohere Trial',
      vendor: 'Cohere',
      protocol: 'openai-compatible',
      locality: 'cloud',
      baseUrl: 'https://api.cohere.ai/compatibility/v1',
      apiKeyEnvVar: 'COHERE_API_KEY',
      enabled: true,
      credentialConfigured: true,
      lastTestedAt: now,
      lastStatus: 'healthy',
      lastError: null,
      lastLatencyMs: 300,
      createdAt: now,
      updatedAt: now,
      models: [
        {
          id: 'mdl_cohere_trial',
          providerId: 'prov_cohere_trial',
          modelId: 'command-r-plus',
          displayName: 'Command R+ Trial',
          capabilities: {
            toolCalling: true,
            structuredOutput: true,
            streaming: true,
            vision: false,
            reasoning: false,
            parallelToolCalls: true,
            contextLength: 128000,
          },
          costPer1kInputUsd: 0,
          costPer1kOutputUsd: 0,
          codingScore: 90,
          toolReliability: 90,
          isManual: false,
          enabled: true,
          freeClassification: 'TRIAL',
          availabilityStatus: 'available',
        },
      ],
    },
    {
      id: 'prov_unverified_zero',
      name: 'Unverified $0 Catalog',
      vendor: 'Unknown',
      protocol: 'openai-compatible',
      locality: 'cloud',
      baseUrl: 'https://api.unknown.example/v1',
      apiKeyEnvVar: 'UNKNOWN_KEY',
      enabled: true,
      credentialConfigured: true,
      lastTestedAt: now,
      lastStatus: 'healthy',
      lastError: null,
      lastLatencyMs: 250,
      createdAt: now,
      updatedAt: now,
      models: [
        {
          id: 'mdl_unverified',
          providerId: 'prov_unverified_zero',
          modelId: 'mystery-free',
          displayName: 'Mystery $0',
          capabilities: {
            toolCalling: true,
            structuredOutput: true,
            streaming: true,
            vision: false,
            reasoning: false,
            parallelToolCalls: true,
            contextLength: 64000,
          },
          costPer1kInputUsd: 0,
          costPer1kOutputUsd: 0,
          codingScore: 95,
          toolReliability: 95,
          isManual: false,
          enabled: true,
          freeClassification: 'UNVERIFIED',
          availabilityStatus: 'unverified',
        },
      ],
    },
    {
      id: 'prov_google_gemini',
      name: 'Google AI Studio',
      vendor: 'Google',
      protocol: 'gemini',
      locality: 'cloud',
      baseUrl: 'https://generativelanguage.googleapis.com',
      apiKeyEnvVar: 'GEMINI_API_KEY',
      enabled: true,
      credentialConfigured: true,
      lastTestedAt: now,
      lastStatus: 'healthy',
      lastError: null,
      lastLatencyMs: 420,
      createdAt: now,
      updatedAt: now,
      models: [
        {
          id: 'mdl_gemini_free',
          providerId: 'prov_google_gemini',
          modelId: 'gemini-3.1-flash-lite',
          displayName: 'Gemini 3.1 Flash-Lite',
          capabilities: {
            toolCalling: true,
            structuredOutput: true,
            streaming: true,
            vision: true,
            reasoning: false,
            parallelToolCalls: true,
            contextLength: 1048576,
          },
          costPer1kInputUsd: 0,
          costPer1kOutputUsd: 0,
          codingScore: 84,
          toolReliability: 90,
          isManual: false,
          enabled: true,
          freeClassification: 'RECURRING_FREE',
          availabilityStatus: 'available',
        },
      ],
    },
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
      lastTestedAt: now,
      lastStatus: 'healthy',
      lastError: null,
      lastLatencyMs: 180,
      createdAt: now,
      updatedAt: now,
      models: [
        {
          id: 'mdl_groq_free',
          providerId: 'prov_groq',
          modelId: 'llama-3.3-70b-versatile',
          displayName: 'Llama 3.3 70B Free',
          capabilities: {
            toolCalling: true,
            structuredOutput: true,
            streaming: true,
            vision: false,
            reasoning: false,
            parallelToolCalls: true,
            contextLength: 131072,
          },
          costPer1kInputUsd: 0,
          costPer1kOutputUsd: 0,
          codingScore: 82,
          toolReliability: 88,
          isManual: false,
          enabled: true,
          freeClassification: 'RECURRING_FREE',
          availabilityStatus: 'available',
        },
      ],
    },
  ];

  const freeOnlyPolicy: RoutingPolicy = {
    mode: 'free-only',
    allowFallback: true,
    maxCostPerSessionUsd: 0,
    roleOverrides: {},
    manualModelId: null,
    freeOnlyEnforced: true,
  };

  // 1. Selects verified recurring-free Gemini (not paid GPT-5, not trial Cohere, not unverified)
  const decision = selectModelForTask(providers, freeOnlyPolicy, { role: 'developer', requireToolCalling: true });
  assert.equal(decision.selectedModel.id, 'mdl_gemini_free');
  assert.ok(!decision.fallbackChain.some((f) => f.includes('GPT-5') || f.includes('Trial') || f.includes('Mystery')));

  // 2. Manual override pointing to PAID model is strictly BLOCKED under Free-Only
  assert.throws(
    () =>
      selectModelForTask(providers, freeOnlyPolicy, {
        role: 'developer',
        manualModelIdOverride: 'mdl_paid_gpt',
      }),
    /blocked by Free Only policy/i
  );

  // 3. Automatic failover when primary free provider is exhausted (HTTP 429): routes ONLY to Groq verified free
  const failover = selectModelForTask(providers, freeOnlyPolicy, {
    role: 'developer',
    requireToolCalling: true,
    exhaustedProviderIds: new Set(['prov_google_gemini']),
  });
  assert.equal(failover.selectedModel.id, 'mdl_groq_free');

  // 4. When ALL verified free providers are exhausted, FAILS CLOSED (never falls back to paid GPT-5 or trial)
  assert.throws(
    () =>
      selectModelForTask(providers, freeOnlyPolicy, {
        role: 'developer',
        requireToolCalling: true,
        exhaustedProviderIds: new Set(['prov_google_gemini', 'prov_groq']),
      }),
    /Free Only/i
  );
});

test('computeRegistryChanges: detects added providers, added models, discontinued models, and price changes', () => {
  const now = new Date().toISOString();
  const baseModel: FreeModelEntry = {
    providerId: 'openrouter',
    modelId: 'meta-llama/llama-3.3-70b:free',
    displayName: 'Llama 3.3 70B Free',
    contextLength: 131072,
    inputPricePerMillionUsd: 0,
    outputPricePerMillionUsd: 0,
    freeClassification: 'RECURRING_FREE',
    toolCalling: true,
    streaming: true,
    vision: false,
    reasoning: false,
    structuredOutput: true,
    regionRestrictions: null,
    availabilityStatus: 'available',
    sourceCatalogue: 'openrouter_api',
    verifiedAt: now,
  };
  const removedModel: FreeModelEntry = { ...baseModel, modelId: 'old/model:free', displayName: 'Old Model' };

  const prevProv: FreeProviderEntry = {
    id: 'openrouter',
    name: 'OpenRouter',
    vendor: 'OpenRouter',
    website: 'https://openrouter.ai',
    docsUrl: 'https://openrouter.ai/docs',
    signupUrl: 'https://openrouter.ai/keys',
    authUrl: 'https://openrouter.ai/auth',
    apiBaseUrl: 'https://openrouter.ai/api/v1',
    modelsEndpoint: 'https://openrouter.ai/api/v1/models',
    protocol: 'openai-compatible',
    locality: 'cloud',
    authType: 'oauth_pkce',
    oauthSupported: true,
    autoKeyProvisioning: true,
    envVarName: 'OPENROUTER_API_KEY',
    classification: 'RECURRING_FREE',
    freeQuota: '50 req/day',
    rateLimits: '20 RPM',
    paymentMethodRequirement: 'No card',
    regionalAvailability: 'Global',
    evidence: makeBaseEvidence(),
    verifiedAt: now,
    sources: [],
    models: [baseModel, removedModel],
  };

  const prevSnap: FreeRegistrySnapshot = {
    version: 1,
    lastScannedAt: now,
    cacheTtlMinutes: 60,
    providers: [prevProv],
    lastChangeLog: null,
  };

  const nextProvs: FreeProviderEntry[] = [
    {
      ...prevProv,
      models: [
        { ...baseModel, inputPricePerMillionUsd: 0.2 }, // price change
        { ...baseModel, modelId: 'new/coder:free', displayName: 'New Coder Free' }, // added
      ],
    },
    {
      ...prevProv,
      id: 'new-provider',
      name: 'New Provider',
      models: [],
    },
  ];

  const diff = computeRegistryChanges(prevSnap, nextProvs, 2, now, []);
  assert.deepEqual(diff.addedProviders, ['new-provider']);
  assert.equal(diff.addedModels, 1);
  assert.equal(diff.discontinuedModels, 1);
  assert.equal(diff.priceChanges, 1);

  // Also check helper predicates
  assert.equal(isModelEligibleForFreeOnly(baseModel), true);
  assert.equal(isModelEligibleForFreeOnly({ ...baseModel, inputPricePerMillionUsd: 0.2 }), false);

  const account: ProviderAccountStatus = {
    providerId: 'openrouter',
    connected: false,
    authSource: 'none',
    maskedCredential: null,
    storageBackend: null,
    expiresAt: null,
    lastTestedAt: null,
    lastLatencyMs: null,
    testStatus: 'missing_credential',
    testError: null,
    exhaustedUntil: null,
    exhaustedReason: null,
    registeredProviderId: null,
    planQuotaInfo: null,
    requestsCount24h: 0,
  };
  assert.equal(computeProviderGroup(prevProv, account), 'requires_login');
});

test('FreeFinderService: auto-syncs vault-backed Groq provider and free models on startup', async () => {
  const { ShreyXDatabase } = await import('../db');
  const { ProviderRegistry } = await import('../providers/registry');
  const { FreeDiscoveryEngine } = await import('./discoveryEngine');
  const { FreeFinderService } = await import('./service');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shreyx-groq-sync-'));
  const prevForce = process.env.SHREYX_FORCE_LOCAL_VAULT;
  process.env.SHREYX_FORCE_LOCAL_VAULT = '1';

  try {
    const db = new ShreyXDatabase(path.join(tmpDir, 'test.db'));
    const vault = new CredentialVault({ dataDir: tmpDir, masterPassphrase: 'test-sync-passphrase' });
    db.setVaultCredentialChecker((pid) => vault.hasSecret(pid));

    // Store a Groq key in encrypted vault while prov_groq is NOT yet in SQLite
    vault.setSecret({
      providerId: 'prov_groq',
      secret: 'gsk_unit_test_placeholder_key_1234567890',
      authMethod: 'manual_api_key',
      userId: 'local-user',
    });
    assert.equal(db.getProvider('prov_groq'), null);

    const registry = new ProviderRegistry(db, vault);
    const discovery = new FreeDiscoveryEngine({ cacheTtlMinutes: 60 });
    const oauth = new FreeOAuthManager();
    new FreeFinderService(db, registry, vault, discovery, oauth);

    const restoredGroq = db.getProvider('prov_groq');
    assert.ok(restoredGroq, 'Expected prov_groq to be restored automatically on startup');
    assert.equal(restoredGroq.enabled, true);
    assert.ok(restoredGroq.models.length >= 2, `Expected free Groq models, got ${restoredGroq.models.length}`);
    assert.ok(restoredGroq.models.every((m) => m.freeClassification === 'RECURRING_FREE'));
    db.close();
  } finally {
    if (prevForce === undefined) delete process.env.SHREYX_FORCE_LOCAL_VAULT;
    else process.env.SHREYX_FORCE_LOCAL_VAULT = prevForce;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

