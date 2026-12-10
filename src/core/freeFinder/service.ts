import crypto from 'node:crypto';
import type { ShreyXDatabase } from '../db';
import type { ProviderRegistry } from '../providers/registry';
import type { ModelDefinition, ProviderWithStatus } from '../types';
import { redactSecrets, validateProviderBaseUrl } from '../sandbox';
import { computeProviderGroup, isModelEligibleForFreeOnly } from './classifier';
import { FreeDiscoveryEngine } from './discoveryEngine';
import { FreeOAuthManager, type PkceStartResult } from './oauthManager';
import { CredentialVault } from './vault';
import type {
  EnrichedFreeProvider,
  FreeModelEntry,
  FreeProviderEntry,
  FreeRegistrySnapshot,
  ProviderAccountStatus,
} from './types';

const REGISTRY_TO_DB_PROVIDER_ID: Record<string, string> = {
  'google-ai-studio': 'prov_google_gemini',
  openrouter: 'prov_openrouter',
  groq: 'prov_groq',
  'cloudflare-workers-ai': 'prov_cloudflare_workers_ai',
  zai: 'prov_zai',
  'nvidia-nim': 'prov_nvidia_nim',
  'opencode-zen': 'prov_opencode_zen',
  modelscope: 'prov_modelscope',
  siliconflow: 'prov_siliconflow',
  huggingface: 'prov_huggingface',
  'local-ollama': 'prov_local_ollama',
  'cohere-trial': 'prov_cohere_trial',
  cerebras: 'prov_cerebras',
  novita: 'prov_novita',
  deepinfra: 'prov_deepinfra',
};

export function toDbProviderId(registryId: string): string {
  return REGISTRY_TO_DB_PROVIDER_ID[registryId] ?? `prov_free_${registryId.replace(/[^a-z0-9_]/gi, '_')}`;
}

export interface ConnectProviderInput {
  providerId: string;
  apiKey?: string;
  accountId?: string;
  authMethod?: 'oauth_pkce' | 'api_key_provisioning' | 'browser_login_key' | 'manual_api_key';
  runInferenceCheck?: boolean;
  userId?: string;
}

export interface ConnectProviderResult {
  ok: boolean;
  provider: EnrichedFreeProvider;
  registeredModelsCount: number;
  latencyMs: number;
  inferenceVerified: boolean;
  planQuotaInfo: string | null;
  error?: string;
}

/**
 * Orchestrates ShreyX Free Model Finder:
 * - Registry discovery & caching
 * - Secure credential vault storage & OAuth PKCE exchange
 * - Automatic endpoint configuration, model registration & real auth/inference testing
 * - Quota exhaustion tracking & disconnection
 */
export class FreeFinderService {
  constructor(
    private db: ShreyXDatabase,
    private providerRegistry: ProviderRegistry,
    private vault: CredentialVault,
    private discovery: FreeDiscoveryEngine,
    private oauth: FreeOAuthManager
  ) {
    this.syncExistingGeminiFreeMetadata();
    this.syncConfiguredProvidersOnStartup();
  }

  /**
   * Ensures any already-connected Google Gemini AI Studio provider reflects verified free-tier metadata
   * on Flash / Flash-Lite models so Free Only routing works cleanly when GEMINI_API_KEY is present.
   */
  private syncExistingGeminiFreeMetadata(): void {
    const gemini = this.db.getProvider('prov_google_gemini');
    if (!gemini) return;
    const now = new Date().toISOString();
    const seenModelIds = new Set<string>();
    for (const m of gemini.models) {
      if (seenModelIds.has(m.modelId)) {
        this.db.deleteModel(m.id);
        continue;
      }
      seenModelIds.add(m.modelId);
      if (/flash|gemma|hydrogen/i.test(m.modelId) && !/pro|ultra|argon|carbon/i.test(m.modelId)) {
        if (!m.freeClassification || (m.costPer1kInputUsd ?? 0) > 0) {
          this.db.upsertModel({
            ...m,
            costPer1kInputUsd: 0,
            costPer1kOutputUsd: 0,
            freeClassification: 'RECURRING_FREE',
            freeQuotaSummary: 'Google AI Studio recurring free developer tier',
            verificationDate: m.verificationDate ?? now,
            availabilityStatus: 'available',
          });
        }
      }
    }
  }

  /**
   * Restores or auto-registers any cloud free-tier provider (e.g., Groq, OpenRouter) whose API key is
   * present either in the encrypted local vault or in server environment secrets (e.g., GROQ_API_KEY),
   * ensuring its free models remain immediately selectable in the model picker after restarts.
   */
  syncConfiguredProvidersOnStartup(userId = 'local-user'): string[] {
    const restored: string[] = [];
    const snapshot = this.discovery.getCachedSnapshot();

    for (const entry of snapshot.providers) {
      if (entry.locality !== 'cloud' || entry.classification === 'DISCONTINUED' || entry.requiresAccountId) {
        continue;
      }
      const dbProvId = toDbProviderId(entry.id);
      const hasVault = this.vault.hasSecret(dbProvId, userId) || this.vault.hasSecret(entry.id, userId);
      const hasEnv = Boolean(entry.envVarName && process.env[entry.envVarName]?.trim());
      if (!hasVault && !hasEnv) continue;

      let dbProv = this.db.getProvider(dbProvId);
      // Respect explicit user disconnect when only env var exists and provider was manually disabled
      if (dbProv && !dbProv.enabled && !hasVault) continue;

      if (!dbProv) {
        try {
          validateProviderBaseUrl(entry.apiBaseUrl, entry.locality);
          dbProv = this.db.createProvider({
            id: dbProvId,
            name: entry.name,
            vendor: entry.vendor,
            protocol: entry.protocol,
            locality: entry.locality,
            baseUrl: entry.apiBaseUrl,
            apiKeyEnvVar: entry.envVarName,
            enabled: true,
          });
        } catch {
          continue;
        }
      } else if (!dbProv.enabled && hasVault) {
        dbProv = this.db.updateProvider(dbProvId, { enabled: true }) ?? dbProv;
      }

      if (dbProv.models.length === 0 && entry.models.length > 0) {
        const modelsToSeed = this.mergeDiscoveredModels(entry, []);
        for (const m of modelsToSeed) {
          const stableId = `mdl_${crypto.createHash('sha1').update(`${dbProvId}:${m.modelId}`).digest('hex').slice(0, 12)}`;
          const isZero = m.inputPricePerMillionUsd === 0 && m.outputPricePerMillionUsd === 0;
          this.db.upsertModel({
            id: stableId,
            providerId: dbProvId,
            modelId: m.modelId,
            displayName: m.displayName,
            capabilities: {
              toolCalling: m.toolCalling,
              structuredOutput: m.structuredOutput,
              streaming: m.streaming,
              vision: m.vision,
              reasoning: m.reasoning,
              parallelToolCalls: m.toolCalling,
              contextLength: m.contextLength,
            },
            costPer1kInputUsd: isZero ? 0 : m.inputPricePerMillionUsd !== null ? m.inputPricePerMillionUsd / 1000 : undefined,
            costPer1kOutputUsd: isZero ? 0 : m.outputPricePerMillionUsd !== null ? m.outputPricePerMillionUsd / 1000 : undefined,
            codingScore: /120b|70b/i.test(m.modelId) && m.reasoning ? 92 : m.reasoning ? 88 : 82,
            toolReliability: m.toolCalling ? 88 : 45,
            isManual: false,
            enabled: true,
            freeClassification: m.freeClassification,
            freeQuotaSummary: entry.freeQuota,
            verificationDate: m.verifiedAt,
            availabilityStatus: m.availabilityStatus,
          });
        }
        restored.push(entry.id);
      }
    }

    return restored;
  }

  /**
   * Background live model refresh for auto-configured providers whose status is still untested.
   */
  async refreshConfiguredProvidersLive(userId = 'local-user'): Promise<void> {
    const snapshot = this.discovery.getCachedSnapshot();
    for (const entry of snapshot.providers) {
      if (entry.locality !== 'cloud' || entry.classification === 'DISCONTINUED' || entry.requiresAccountId) continue;
      if (entry.id === 'google-ai-studio') continue;
      const dbProvId = toDbProviderId(entry.id);
      const dbProv = this.db.getProvider(dbProvId);
      if (!dbProv || !dbProv.enabled || dbProv.lastStatus === 'healthy') continue;
      const apiKey = this.providerRegistry.resolveApiKey(dbProv);
      if (!apiKey) continue;
      try {
        await this.connectProvider({
          providerId: entry.id,
          runInferenceCheck: false,
          userId,
        });
      } catch {
        // Non-blocking startup refresh; seeded catalog models remain available
      }
    }
  }

  async getSnapshot(options?: { forceScan?: boolean; userId?: string }): Promise<{
    snapshot: FreeRegistrySnapshot;
    providers: EnrichedFreeProvider[];
    policy: ReturnType<ShreyXDatabase['getRoutingPolicy']>;
    stats: {
      totalProviders: number;
      connectedFreeProviders: number;
      recurringFreeModels: number;
      trialModels: number;
      unverifiedProviders: number;
      requestsLast24h: number;
    };
  }> {
    const snapshot = options?.forceScan
      ? await this.discovery.discover({ force: true })
      : this.discovery.isCacheStale()
        ? await this.discovery.discover({ force: false })
        : this.discovery.getCachedSnapshot();

    const userId = options?.userId ?? 'local-user';
    const enriched = snapshot.providers.map((p) => this.enrichProvider(p, userId));

    const recurringFreeModels = enriched.reduce(
      (acc, p) => acc + p.models.filter((m) => isModelEligibleForFreeOnly(m)).length,
      0
    );
    const trialModels = enriched.reduce(
      (acc, p) =>
        acc +
        p.models.filter((m) => m.freeClassification === 'TRIAL' || m.freeClassification === 'PROMOTIONAL_CREDIT')
          .length,
      0
    );
    const connectedFreeProviders = enriched.filter((p) => p.group === 'connected_available').length;
    const unverifiedProviders = enriched.filter((p) => p.classification === 'UNVERIFIED').length;

    return {
      snapshot,
      providers: enriched,
      policy: this.db.getRoutingPolicy(),
      stats: {
        totalProviders: enriched.length,
        connectedFreeProviders,
        recurringFreeModels,
        trialModels,
        unverifiedProviders,
        requestsLast24h: this.db.countRequestsInWindow(null, 24),
      },
    };
  }

  enrichProvider(entry: FreeProviderEntry, userId = 'local-user'): EnrichedFreeProvider {
    const dbProvId = toDbProviderId(entry.id);
    const dbProv = this.db.getProvider(dbProvId);
    const vaultMeta = this.vault.getMetadata(dbProvId, userId) ?? this.vault.getMetadata(entry.id, userId);
    const hasVault = this.vault.hasSecret(dbProvId, userId) || this.vault.hasSecret(entry.id, userId);
    const hasEnv = Boolean(entry.envVarName && process.env[entry.envVarName]?.trim());
    const quotaState = this.db.getProviderQuotaState(dbProvId) ?? this.db.getProviderQuotaState(entry.id);

    const isExhausted = Boolean(
      quotaState?.exhaustedUntil && new Date(quotaState.exhaustedUntil).getTime() > Date.now()
    );

    let authSource: ProviderAccountStatus['authSource'] = 'none';
    if (entry.locality === 'local') {
      authSource = entry.models.length > 0 ? 'local' : 'none';
    } else if (hasVault) {
      authSource = vaultMeta?.authMethod === 'oauth_pkce' ? 'oauth_pkce' : 'vault';
    } else if (hasEnv) {
      authSource = 'env';
    }

    const connected =
      entry.locality === 'local'
        ? entry.models.length > 0
        : (hasVault || hasEnv) && Boolean(dbProv ? dbProv.enabled : true);

    const testStatus: ProviderAccountStatus['testStatus'] = isExhausted
      ? 'exhausted'
      : dbProv?.lastStatus ?? (connected ? 'untested' : 'missing_credential');

    const account: ProviderAccountStatus = {
      providerId: entry.id,
      connected,
      authSource,
      maskedCredential: vaultMeta?.maskedCredential ?? (hasEnv ? `env:${entry.envVarName}` : null),
      storageBackend: vaultMeta?.storageBackend ?? (hasEnv ? 'server-env' : null),
      expiresAt: vaultMeta?.expiresAt ?? null,
      lastTestedAt: dbProv?.lastTestedAt ?? null,
      lastLatencyMs: dbProv?.lastLatencyMs ?? null,
      testStatus,
      testError: dbProv?.lastError ?? null,
      exhaustedUntil: isExhausted ? quotaState?.exhaustedUntil ?? null : null,
      exhaustedReason: isExhausted ? quotaState?.exhaustedReason ?? null : null,
      registeredProviderId: dbProv?.id ?? null,
      planQuotaInfo: quotaState?.planQuotaInfo ?? null,
      requestsCount24h: this.db.countRequestsInWindow(dbProvId, 24),
    };

    const group = computeProviderGroup(entry, account);
    return { ...entry, account, group };
  }

  startOAuthPkce(providerId: string, origin?: string): PkceStartResult {
    return this.oauth.startPkceFlow(providerId, origin);
  }

  async completeOpenRouterOAuth(code: string, state: string, userId = 'local-user'): Promise<ConnectProviderResult> {
    const session = this.oauth.consumeSession(state, 'openrouter');
    const exchanged = await this.oauth.exchangeOpenRouterCode(code, session);
    return this.connectProvider({
      providerId: 'openrouter',
      apiKey: exchanged.key,
      authMethod: 'oauth_pkce',
      runInferenceCheck: false,
      userId,
    });
  }

  /**
   * Connects a discovered provider via official API verification:
   * 1. Stores credential encrypted in CredentialVault (never frontend localStorage).
   * 2. Configures the provider endpoint & protocol in ShreyX ProviderRegistry.
   * 3. Runs a real authentication/quota check + optional minimal inference test.
   * 4. Registers eligible discovered models into ShreyX's model selector.
   */
  async connectProvider(input: ConnectProviderInput): Promise<ConnectProviderResult> {
    const userId = input.userId ?? 'local-user';
    const snapshot = this.discovery.getCachedSnapshot();
    const entry = snapshot.providers.find((p) => p.id === input.providerId);
    if (!entry) {
      throw new Error(`Unknown provider "${input.providerId}" in Free Provider Registry.`);
    }
    if (entry.classification === 'DISCONTINUED') {
      throw new Error(`${entry.name} is discontinued and cannot be connected.`);
    }

    const dbProvId = toDbProviderId(entry.id);

    // Resolve API base URL (supports Cloudflare accountId interpolation)
    let resolvedBaseUrl = entry.apiBaseUrl;
    if (entry.requiresAccountId) {
      const acct = (input.accountId ?? this.vault.getMetadata(dbProvId, userId)?.accountId ?? '').trim();
      if (!/^[a-f0-9]{16,64}$/i.test(acct)) {
        throw new Error(`${entry.name} requires a valid Cloudflare Account ID (32-character hex ID).`);
      }
      resolvedBaseUrl = entry.apiBaseUrl.replace('{accountId}', acct);
    }

    validateProviderBaseUrl(resolvedBaseUrl, entry.locality);

    // Store credential in encrypted vault if provided
    if (entry.locality === 'cloud') {
      if (input.apiKey && input.apiKey.trim()) {
        this.vault.setSecret({
          providerId: dbProvId,
          secret: input.apiKey.trim(),
          authMethod: input.authMethod ?? 'manual_api_key',
          userId,
          accountId: input.accountId?.trim(),
        });
      } else {
        const hasExisting =
          this.vault.hasSecret(dbProvId, userId) ||
          Boolean(entry.envVarName && process.env[entry.envVarName]?.trim());
        if (!hasExisting) {
          throw new Error(`An API key or authorized token is required to connect ${entry.name}.`);
        }
      }
    }

    // Create or update provider in ShreyX database
    let dbProv = this.db.getProvider(dbProvId);
    if (!dbProv) {
      dbProv = this.db.createProvider({
        id: dbProvId,
        name: entry.name,
        vendor: entry.vendor,
        protocol: entry.protocol,
        locality: entry.locality,
        baseUrl: resolvedBaseUrl,
        apiKeyEnvVar: entry.envVarName,
        enabled: true,
      });
    } else {
      dbProv = this.db.updateProvider(dbProvId, {
        baseUrl: resolvedBaseUrl,
        enabled: true,
      })!;
    }

    // Run real authentication & plan-quota verification
    const start = Date.now();
    const apiKey = this.providerRegistry.resolveApiKey(dbProv);
    const verifyOutcome = await this.verifyProviderAuthentication(entry, dbProv, apiKey, Boolean(input.runInferenceCheck));
    const latencyMs = Date.now() - start;

    if (!verifyOutcome.ok) {
      const safeErr = redactSecrets(verifyOutcome.error || 'Authentication failed.');
      this.db.updateProvider(dbProvId, {
        lastTestedAt: new Date().toISOString(),
        lastStatus: verifyOutcome.rateLimited ? 'error' : 'error',
        lastError: safeErr,
        lastLatencyMs: latencyMs,
      });
      if (verifyOutcome.rateLimited) {
        this.markProviderExhausted(dbProvId, safeErr, 15);
      }
      this.db.logAudit({
        projectId: null,
        sessionId: null,
        category: 'provider',
        action: `free_finder_connect:${entry.id}`,
        outcome: 'error',
        details: { providerId: entry.id, error: safeErr, latencyMs },
      });
      return {
        ok: false,
        provider: this.enrichProvider(entry, userId),
        registeredModelsCount: 0,
        latencyMs,
        inferenceVerified: false,
        planQuotaInfo: verifyOutcome.planQuotaInfo,
        error: safeErr,
      };
    }

    // Clear exhaustion state & mark healthy
    this.db.setProviderQuotaState(dbProvId, {
      exhaustedUntil: null,
      exhaustedReason: null,
      planQuotaInfo: verifyOutcome.planQuotaInfo,
    });
    this.db.updateProvider(dbProvId, {
      lastTestedAt: new Date().toISOString(),
      lastStatus: 'healthy',
      lastError: null,
      lastLatencyMs: latencyMs,
    });

    // Register verified models into ShreyX model selector (reusing existing model row IDs to avoid duplicates)
    const existingByModelId = new Map<string, string>();
    for (const em of dbProv.models) {
      existingByModelId.set(em.modelId, em.id);
    }
    const modelsToRegister = this.mergeDiscoveredModels(entry, verifyOutcome.liveModels);
    let registeredCount = 0;
    for (const m of modelsToRegister) {
      const stableId =
        existingByModelId.get(m.modelId) ??
        `mdl_${crypto.createHash('sha1').update(`${dbProvId}:${m.modelId}`).digest('hex').slice(0, 12)}`;
      existingByModelId.set(m.modelId, stableId);
      const isZero = m.inputPricePerMillionUsd === 0 && m.outputPricePerMillionUsd === 0;
      const modelDef: ModelDefinition = {
        id: stableId,
        providerId: dbProvId,
        modelId: m.modelId,
        displayName: m.displayName,
        capabilities: {
          toolCalling: m.toolCalling,
          structuredOutput: m.structuredOutput,
          streaming: m.streaming,
          vision: m.vision,
          reasoning: m.reasoning,
          parallelToolCalls: m.toolCalling,
          contextLength: m.contextLength,
        },
        costPer1kInputUsd: isZero ? 0 : m.inputPricePerMillionUsd !== null ? m.inputPricePerMillionUsd / 1000 : undefined,
        costPer1kOutputUsd: isZero ? 0 : m.outputPricePerMillionUsd !== null ? m.outputPricePerMillionUsd / 1000 : undefined,
        avgLatencyMs: latencyMs,
        codingScore: /120b|70b/i.test(m.modelId) && m.reasoning ? 92 : m.reasoning ? 88 : 82,
        toolReliability: m.toolCalling ? 88 : 45,
        isManual: false,
        enabled: true,
        freeClassification: m.freeClassification,
        freeQuotaSummary: entry.freeQuota,
        verificationDate: m.verifiedAt,
        availabilityStatus: m.availabilityStatus,
      };
      this.db.upsertModel(modelDef);
      registeredCount++;
    }

    this.db.logAudit({
      projectId: null,
      sessionId: null,
      category: 'provider',
      action: `free_finder_connect:${entry.id}`,
      outcome: 'success',
      details: {
        providerId: entry.id,
        dbProvId,
        registeredCount,
        latencyMs,
        inferenceVerified: verifyOutcome.inferenceVerified,
        planQuotaInfo: verifyOutcome.planQuotaInfo,
      },
    });

    return {
      ok: true,
      provider: this.enrichProvider(entry, userId),
      registeredModelsCount: registeredCount,
      latencyMs,
      inferenceVerified: verifyOutcome.inferenceVerified,
      planQuotaInfo: verifyOutcome.planQuotaInfo,
    };
  }

  disconnectProvider(providerId: string, userId = 'local-user'): { ok: boolean; provider: EnrichedFreeProvider | null } {
    const dbProvId = toDbProviderId(providerId);
    this.vault.deleteSecret(dbProvId, userId);
    this.vault.deleteSecret(providerId, userId);

    const existing = this.db.getProvider(dbProvId);
    if (existing) {
      // Keep env-backed provider row disabled cleanly or delete vault-only free provider
      const hasEnv = Boolean(existing.apiKeyEnvVar && process.env[existing.apiKeyEnvVar]?.trim());
      if (hasEnv) {
        this.db.updateProvider(dbProvId, { enabled: false, lastStatus: 'untested' });
      } else {
        this.db.deleteProvider(dbProvId);
      }
    }

    this.db.logAudit({
      projectId: null,
      sessionId: null,
      category: 'provider',
      action: `free_finder_disconnect:${providerId}`,
      outcome: 'success',
      details: { providerId, dbProvId },
    });

    const entry = this.discovery.getCachedSnapshot().providers.find((p) => p.id === providerId);
    return { ok: true, provider: entry ? this.enrichProvider(entry, userId) : null };
  }

  markProviderExhausted(dbProviderId: string, reason: string, cooldownMinutes = 15): void {
    const until = new Date(Date.now() + cooldownMinutes * 60 * 1000).toISOString();
    this.db.setProviderQuotaState(dbProviderId, {
      exhaustedUntil: until,
      exhaustedReason: redactSecrets(reason).slice(0, 240),
    });
  }

  private mergeDiscoveredModels(entry: FreeProviderEntry, liveModels: FreeModelEntry[]): FreeModelEntry[] {
    if (entry.id === 'openrouter') {
      // Only register verified :free / openrouter/free models from OpenRouter! Never paid routes!
      return entry.models.filter((m) => isModelEligibleForFreeOnly(m)).slice(0, 25);
    }

    // When the provider's live authenticated /models endpoint returned models, trust ONLY live models
    // so retired/404 baseline entries are never registered into the model selector.
    if (liveModels.length > 0 && entry.id !== 'google-ai-studio') {
      return liveModels.slice(0, 20);
    }

    const byId = new Map<string, FreeModelEntry>();
    for (const m of entry.models) {
      byId.set(m.modelId, m);
    }
    for (const lm of liveModels) {
      if (!byId.has(lm.modelId)) {
        byId.set(lm.modelId, lm);
      }
    }
    return Array.from(byId.values()).slice(0, 20);
  }

  private async verifyProviderAuthentication(
    entry: FreeProviderEntry,
    dbProv: ProviderWithStatus,
    apiKey: string | null,
    runInferenceCheck: boolean
  ): Promise<{
    ok: boolean;
    rateLimited?: boolean;
    inferenceVerified: boolean;
    planQuotaInfo: string | null;
    liveModels: FreeModelEntry[];
    error?: string;
  }> {
    // Special official key-verification route for OpenRouter: GET /api/v1/key
    if (entry.id === 'openrouter' && apiKey) {
      try {
        const keyRes = await fetch('https://openrouter.ai/api/v1/key', {
          headers: { Authorization: `Bearer ${apiKey}` },
          signal: AbortSignal.timeout(8000),
        });
        if (!keyRes.ok) {
          const text = await keyRes.text().catch(() => '');
          return {
            ok: false,
            rateLimited: keyRes.status === 429,
            inferenceVerified: false,
            planQuotaInfo: null,
            liveModels: [],
            error: `OpenRouter rejected key (HTTP ${keyRes.status}): ${redactSecrets(text.slice(0, 180))}`,
          };
        }
        const keyJson = (await keyRes.json()) as {
          data?: {
            label?: string;
            is_free_tier?: boolean;
            limit?: number | null;
            limit_remaining?: number | null;
            usage_daily?: number;
          };
        };
        const info = keyJson.data;
        const planQuotaInfo = info?.is_free_tier
          ? `Free tier verified · 50 free req/day (20 RPM)`
          : `Verified account · 1,000 free req/day on :free routes`;

        let inferenceVerified = false;
        if (runInferenceCheck) {
          const pingRes = await fetch('https://openrouter.ai/api/v1/chat/completions', {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${apiKey}`,
              'Content-Type': 'application/json',
              'HTTP-Referer': process.env.APP_URL || 'http://localhost:3000',
              'X-Title': 'ShreyX Code',
            },
            body: JSON.stringify({
              model: 'openrouter/free',
              messages: [{ role: 'user', content: 'Reply with OK' }],
              max_tokens: 4,
            }),
            signal: AbortSignal.timeout(12000),
          });
          if (pingRes.status === 429) {
            return {
              ok: false,
              rateLimited: true,
              inferenceVerified: false,
              planQuotaInfo,
              liveModels: [],
              error: 'OpenRouter free tier rate limit reached (HTTP 429).',
            };
          }
          inferenceVerified = pingRes.ok;
        }

        return {
          ok: true,
          inferenceVerified,
          planQuotaInfo,
          liveModels: [],
        };
      } catch (err) {
        return {
          ok: false,
          inferenceVerified: false,
          planQuotaInfo: null,
          liveModels: [],
          error: err instanceof Error ? err.message : 'Unable to reach OpenRouter.',
        };
      }
    }

    // Standard adapter test + discovery (Gemini, Ollama, OpenAI-compatible: Groq, Cloudflare, Z.AI, NVIDIA, etc.)
    const adapter = this.providerRegistry.getAdapter(dbProv.protocol);
    const res = await adapter.testAndDiscover(dbProv, apiKey);

    if (!res.ok) {
      const rateLimited = /429|rate limit|quota|exhausted/i.test(res.error ?? '');
      return {
        ok: false,
        rateLimited,
        inferenceVerified: false,
        planQuotaInfo: null,
        liveModels: [],
        error: res.error ?? 'Provider verification failed.',
      };
    }

    const now = new Date().toISOString();
    const groqNonChatPattern =
      /whisper|tts|playai|orpheus|canopylabs|guard|safeguard|prompt-guard|moderation|embed|audio|speech|transcribe|allam/i;
    const formatGroqName = (id: string): string => {
      const cleaned = id.includes('/') ? id.split('/').pop() ?? id : id;
      const pretty = cleaned
        .replace(/-/g, ' ')
        .replace(/\bllama\b/i, 'Llama')
        .replace(/\bqwen(\d+(?:\.\d+)?)\b/i, 'Qwen $1')
        .replace(/\bqwen\b/i, 'Qwen')
        .replace(/\bgpt oss\b/i, 'GPT-OSS')
        .replace(/\bkimi\b/i, 'Kimi')
        .replace(/\bversatile\b/i, 'Versatile')
        .replace(/\binstant\b/i, 'Instant')
        .replace(/\bscout\b/i, 'Scout')
        .replace(/\bmaverick\b/i, 'Maverick')
        .replace(/\bcompound\b/i, 'Compound')
        .replace(/\b(\d+)b\b/gi, (_, n: string) => `${n}B`);
      return `${pretty} (Groq Free)`;
    };

    const liveModels: FreeModelEntry[] = res.discoveredModels
      .filter((m) => {
        if (entry.id === 'google-ai-studio') {
          return /flash|gemma|hydrogen/i.test(m.modelId) && !/pro|ultra|argon|carbon/i.test(m.modelId);
        }
        if (entry.id === 'zai') {
          return /flash/i.test(m.modelId);
        }
        if (entry.id === 'groq') {
          return !groqNonChatPattern.test(m.modelId);
        }
        return true;
      })
      .map((m) => ({
        providerId: entry.id,
        modelId: m.modelId,
        displayName: entry.id === 'groq' ? formatGroqName(m.modelId) : m.displayName,
        contextLength: m.capabilities.contextLength,
        inputPricePerMillionUsd: 0,
        outputPricePerMillionUsd: 0,
        freeClassification: entry.classification,
        toolCalling: m.capabilities.toolCalling,
        streaming: m.capabilities.streaming,
        vision: m.capabilities.vision,
        reasoning: m.capabilities.reasoning,
        structuredOutput: m.capabilities.structuredOutput,
        regionRestrictions: null,
        availabilityStatus: 'available',
        sourceCatalogue: 'provider_api',
        verifiedAt: now,
      }));

    let inferenceVerified = false;
    if (runInferenceCheck && (liveModels[0] || entry.models[0])) {
      const sample = liveModels[0] ?? entry.models[0];
      try {
        const comp = await adapter.complete(
          {
            model: {
              id: 'probe',
              providerId: dbProv.id,
              modelId: sample.modelId,
              displayName: sample.displayName,
              capabilities: {
                toolCalling: false,
                structuredOutput: false,
                streaming: false,
                vision: false,
                reasoning: false,
                parallelToolCalls: false,
                contextLength: sample.contextLength,
              },
              codingScore: 80,
              toolReliability: 80,
              isManual: false,
              enabled: true,
            },
            provider: dbProv,
            systemPrompt: 'Respond concisely.',
            messages: [{ role: 'user', content: 'Reply with OK' }],
          },
          apiKey
        );
        inferenceVerified = Boolean(comp.text && comp.text.trim().length > 0);
      } catch (err) {
        const msg = err instanceof Error ? err.message : '';
        if (/429|quota|rate limit/i.test(msg)) {
          return {
            ok: false,
            rateLimited: true,
            inferenceVerified: false,
            planQuotaInfo: entry.freeQuota,
            liveModels,
            error: redactSecrets(msg),
          };
        }
      }
    }

    return {
      ok: true,
      inferenceVerified,
      planQuotaInfo: entry.freeQuota,
      liveModels,
    };
  }
}
