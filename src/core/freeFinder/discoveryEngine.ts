import { classifyService } from './classifier';
import { getResearchedBaselineProviders } from './researchCatalog';
import type {
  FreeClassification,
  FreeModelEntry,
  FreeProviderEntry,
  FreeRegistrySnapshot,
  RegistryChangeLog,
} from './types';

interface OpenRouterRawModel {
  id: string;
  name?: string;
  context_length?: number;
  pricing?: {
    prompt?: string | number;
    completion?: string | number;
  };
  supported_parameters?: string[];
  architecture?: {
    input_modalities?: string[];
    modality?: string;
  };
}

interface ModelsDevRawModel {
  id: string;
  name?: string;
  tool_call?: boolean;
  reasoning?: boolean;
  structured_output?: boolean;
  modalities?: {
    input?: string[];
    output?: string[];
  };
  limit?: {
    context?: number;
    output?: number;
  };
  cost?: {
    input?: number;
    output?: number;
  };
  status?: string;
}

interface ModelsDevRawProvider {
  id: string;
  name?: string;
  api?: string;
  doc?: string;
  env?: string[];
  models?: Record<string, ModelsDevRawModel>;
}

/**
 * Extensible discovery adapter interface so new catalogues or vendor APIs can be
 * plugged in without rewriting the core discovery engine or application UI.
 */
export interface DiscoverySourceAdapter {
  readonly id: string;
  readonly name: string;
  readonly url: string;
  fetchAndMerge(
    providersById: Map<string, FreeProviderEntry>,
    nowIso: string
  ): Promise<{ ok: boolean; itemCount: number; error?: string }>;
}

const MODELS_DEV_TO_REGISTRY_ID: Record<string, string> = {
  openrouter: 'openrouter',
  google: 'google-ai-studio',
  groq: 'groq',
  'cloudflare-workers-ai': 'cloudflare-workers-ai',
  zai: 'zai',
  zhipuai: 'zai',
  nvidia: 'nvidia-nim',
  opencode: 'opencode-zen',
  modelscope: 'modelscope',
  siliconflow: 'siliconflow',
  huggingface: 'huggingface',
  cohere: 'cohere-trial',
  cerebras: 'cerebras',
  'novita-ai': 'novita',
  deepinfra: 'deepinfra',
  mistral: 'mistral',
  'github-models': 'github-models',
  sambanova: 'sambanova',
  chutes: 'chutes',
};

function parseUsdPrice(val: string | number | undefined | null): number | null {
  if (val === undefined || val === null || val === '') return null;
  const n = Number(val);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function isSafeHttpsUrl(raw: string | undefined | null): string | null {
  if (!raw || typeof raw !== 'string') return null;
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol === 'https:') return parsed.toString();
    return null;
  } catch {
    return null;
  }
}

/**
 * Adapter 1: Live OpenRouter Public Model Catalogue (https://openrouter.ai/api/v1/models)
 */
export class OpenRouterCatalogueAdapter implements DiscoverySourceAdapter {
  readonly id = 'openrouter_api';
  readonly name = 'OpenRouter Models API';
  readonly url = 'https://openrouter.ai/api/v1/models';

  async fetchAndMerge(
    providersById: Map<string, FreeProviderEntry>,
    nowIso: string
  ): Promise<{ ok: boolean; itemCount: number; error?: string }> {
    try {
      const res = await fetch(this.url, {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(10000),
      });
      if (!res.ok) {
        return { ok: false, itemCount: 0, error: `HTTP ${res.status} from OpenRouter catalogue` };
      }
      const json = (await res.json()) as { data?: OpenRouterRawModel[] };
      const allModels = Array.isArray(json.data) ? json.data : [];

      const orProvider = providersById.get('openrouter');
      if (!orProvider) {
        return { ok: true, itemCount: 0 };
      }

      const discovered: FreeModelEntry[] = [];
      const seenIds = new Set<string>();

      for (const m of allModels) {
        if (!m.id || typeof m.id !== 'string') continue;
        const promptPerTok = parseUsdPrice(m.pricing?.prompt);
        const compPerTok = parseUsdPrice(m.pricing?.completion);
        const promptPerM = promptPerTok !== null ? Number((promptPerTok * 1_000_000).toFixed(6)) : null;
        const compPerM = compPerTok !== null ? Number((compPerTok * 1_000_000).toFixed(6)) : null;

        const isFreeSlug = m.id.endsWith(':free') || m.id === 'openrouter/free';
        const isZeroPriced = promptPerM === 0 && compPerM === 0;
        if (!isFreeSlug && !isZeroPriced) continue;

        const params = new Set((m.supported_parameters ?? []).map((p) => p.toLowerCase()));
        const inputMods = new Set((m.architecture?.input_modalities ?? []).map((x) => x.toLowerCase()));

        // Only explicit :free variants and openrouter/free are guaranteed recurring-free on OpenRouter;
        // temporary stealth/alpha $0 models without :free are classified as FREE_MODEL (not permanent recurring).
        const classification: FreeClassification = isFreeSlug ? 'RECURRING_FREE' : 'FREE_MODEL';

        seenIds.add(m.id);
        discovered.push({
          providerId: 'openrouter',
          modelId: m.id,
          displayName: m.name?.trim() || m.id,
          contextLength: Math.max(4096, Number(m.context_length ?? 32768)),
          inputPricePerMillionUsd: promptPerM ?? 0,
          outputPricePerMillionUsd: compPerM ?? 0,
          freeClassification: classification,
          toolCalling: params.has('tools') || params.has('tool_choice') || m.id === 'openrouter/free',
          streaming: true,
          vision: inputMods.has('image') || /vision|vl|gemma-3|gemini/i.test(m.id),
          reasoning: params.has('reasoning') || params.has('include_reasoning') || /r1|thinking|reason/i.test(m.id),
          structuredOutput: params.has('structured_outputs') || params.has('response_format'),
          regionRestrictions: null,
          availabilityStatus: 'available',
          sourceCatalogue: 'openrouter_api',
          verifiedAt: nowIso,
        });
      }

      // Ensure openrouter/free router stays present even if omitted from raw model list
      if (!seenIds.has('openrouter/free')) {
        discovered.unshift({
          providerId: 'openrouter',
          modelId: 'openrouter/free',
          displayName: 'OpenRouter Free Router (Auto)',
          contextLength: 200000,
          inputPricePerMillionUsd: 0,
          outputPricePerMillionUsd: 0,
          freeClassification: 'RECURRING_FREE',
          toolCalling: true,
          streaming: true,
          vision: true,
          reasoning: true,
          structuredOutput: true,
          regionRestrictions: null,
          availabilityStatus: 'available',
          sourceCatalogue: 'openrouter_api',
          verifiedAt: nowIso,
        });
      } else {
        // Put openrouter/free at the top for visibility
        discovered.sort((a, b) => {
          if (a.modelId === 'openrouter/free') return -1;
          if (b.modelId === 'openrouter/free') return 1;
          return b.contextLength - a.contextLength;
        });
      }

      orProvider.models = discovered;
      orProvider.verifiedAt = nowIso;
      return { ok: true, itemCount: discovered.length };
    } catch (err) {
      return {
        ok: false,
        itemCount: 0,
        error: err instanceof Error ? err.message : 'Failed to fetch OpenRouter models',
      };
    }
  }
}

/**
 * Adapter 2: Live Models.dev Public Registry (https://models.dev/api.json?type=all)
 * Enriches verified providers with live model specs AND discovers additional $0-priced
 * providers from the broader ecosystem (marking unverified ones strictly UNVERIFIED).
 */
export class ModelsDevCatalogueAdapter implements DiscoverySourceAdapter {
  readonly id = 'models_dev';
  readonly name = 'Models.dev Registry';
  readonly url = 'https://models.dev/api.json?type=all';

  async fetchAndMerge(
    providersById: Map<string, FreeProviderEntry>,
    nowIso: string
  ): Promise<{ ok: boolean; itemCount: number; error?: string }> {
    try {
      const res = await fetch(this.url, {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(12000),
      });
      if (!res.ok) {
        return { ok: false, itemCount: 0, error: `HTTP ${res.status} from Models.dev` };
      }
      const catalog = (await res.json()) as Record<string, ModelsDevRawProvider>;
      let matchedCount = 0;
      let extraDiscoveredProviders = 0;

      for (const [rawKey, rawProv] of Object.entries(catalog ?? {})) {
        if (!rawProv || typeof rawProv !== 'object' || !rawProv.models) continue;
        const rawModels = Object.values(rawProv.models);
        if (rawModels.length === 0) continue;

        const mappedId = MODELS_DEV_TO_REGISTRY_ID[rawKey];
        if (mappedId && providersById.has(mappedId)) {
          const target = providersById.get(mappedId)!;
          // Do not overwrite OpenRouter's richer direct API feed or discontinued providers
          if (mappedId === 'openrouter' || target.classification === 'DISCONTINUED' || target.classification === 'PAID') {
            continue;
          }

          const existingByModelId = new Map(target.models.map((m) => [m.modelId, m]));
          for (const rm of rawModels) {
            if (!rm.id || rm.status === 'deprecated') continue;
            const inCost = parseUsdPrice(rm.cost?.input);
            const outCost = parseUsdPrice(rm.cost?.output);

            // For Google AI Studio free tier, only include Flash / Flash-Lite / Gemma (never flagship Pro)
            const isGoogleFreeEligible =
              mappedId === 'google-ai-studio' && /flash|gemma/i.test(rm.id) && !/pro|ultra|argon|carbon/i.test(rm.id);
            const isGroqFreeEligible =
              mappedId === 'groq' && !/whisper|guard|tts|playai/i.test(rm.id);
            const isZeroPriced = inCost === 0 && outCost === 0;
            const isExistingCurated = existingByModelId.has(rm.id);

            if (!isZeroPriced && !isGoogleFreeEligible && !isGroqFreeEligible && !isExistingCurated) {
              continue;
            }

            const inputMods = new Set((rm.modalities?.input ?? []).map((x) => x.toLowerCase()));
            const effectiveInPrice =
              target.classification === 'RECURRING_FREE' || target.classification === 'FREE_QUOTA' || target.classification === 'FREE_MODEL'
                ? 0
                : inCost;
            const effectiveOutPrice =
              target.classification === 'RECURRING_FREE' || target.classification === 'FREE_QUOTA' || target.classification === 'FREE_MODEL'
                ? 0
                : outCost;

            existingByModelId.set(rm.id, {
              providerId: target.id,
              modelId: rm.id,
              displayName: rm.name?.trim() || rm.id,
              contextLength: Math.max(4096, Number(rm.limit?.context ?? 32768)),
              inputPricePerMillionUsd: effectiveInPrice,
              outputPricePerMillionUsd: effectiveOutPrice,
              freeClassification: target.classification,
              toolCalling: rm.tool_call !== false,
              streaming: true,
              vision: inputMods.has('image'),
              reasoning: Boolean(rm.reasoning),
              structuredOutput: rm.structured_output !== false,
              regionRestrictions: null,
              availabilityStatus: 'available',
              sourceCatalogue: 'models_dev',
              verifiedAt: nowIso,
            });
            matchedCount++;
          }

          target.models = Array.from(existingByModelId.values()).slice(0, 30);
          continue;
        }

        // Discover additional providers advertising $0/$0 models — strictly fail closed as UNVERIFIED!
        if (extraDiscoveredProviders >= 12) continue;
        const zeroModels = rawModels.filter((rm) => {
          if (!rm.id || rm.status === 'deprecated') return false;
          return parseUsdPrice(rm.cost?.input) === 0 && parseUsdPrice(rm.cost?.output) === 0;
        });
        if (zeroModels.length === 0) continue;

        const safeApiUrl = isSafeHttpsUrl(rawProv.api);
        const safeDocUrl = isSafeHttpsUrl(rawProv.doc);
        if (!safeApiUrl) continue;

        const cleanId = `discovered-${rawKey.toLowerCase().replace(/[^a-z0-9-]/g, '-')}`;
        if (providersById.has(cleanId)) continue;

        const evidence = {
          creditCardRequired: null,
          fundedAccountRequired: null,
          creditPurchaseRequired: null,
          accessExpires: null,
          quotaRenews: null,
          nonCommercialOnly: null,
          dataRetentionNote: 'Review official provider documentation before sending sensitive code.',
          usageRestrictions: 'Discovered via Models.dev with $0 listed price; billing & card requirements not yet independently verified.',
          confidence: 'low' as const,
          summary:
            'Auto-discovered via Models.dev catalogue advertising $0 models. Excluded from strict Free Only mode until billing terms are verified.',
        };

        const outcome = classifyService({
          locality: 'cloud',
          inputPricePerMillionUsd: 0,
          outputPricePerMillionUsd: 0,
          evidence,
        });

        providersById.set(cleanId, {
          id: cleanId,
          name: rawProv.name?.trim() || rawKey,
          vendor: rawProv.name?.trim() || rawKey,
          website: safeDocUrl || new URL(safeApiUrl).origin,
          docsUrl: safeDocUrl || new URL(safeApiUrl).origin,
          signupUrl: safeDocUrl || new URL(safeApiUrl).origin,
          authUrl: safeDocUrl || new URL(safeApiUrl).origin,
          apiBaseUrl: safeApiUrl,
          modelsEndpoint: `${safeApiUrl.replace(/\/$/, '')}/models`,
          protocol: 'openai-compatible',
          locality: 'cloud',
          authType: 'manual_api_key',
          oauthSupported: false,
          autoKeyProvisioning: false,
          envVarName: Array.isArray(rawProv.env) && rawProv.env[0] ? String(rawProv.env[0]) : null,
          classification: outcome.classification, // Guaranteed UNVERIFIED by classifier!
          freeQuota: 'Unverified — catalogue lists $0/M tokens; verify plan requirements before use',
          rateLimits: 'Unverified (check provider docs)',
          paymentMethodRequirement: 'Unverified',
          regionalAvailability: 'Unknown',
          evidence,
          verifiedAt: nowIso,
          sources: [
            { title: 'Models.dev Catalogue Entry', url: 'https://models.dev/api.json?type=all', verifiedAt: nowIso },
            ...(safeDocUrl ? [{ title: `${rawProv.name || rawKey} Docs`, url: safeDocUrl, verifiedAt: nowIso }] : []),
          ],
          models: zeroModels.slice(0, 12).map((rm) => ({
            providerId: cleanId,
            modelId: rm.id,
            displayName: rm.name?.trim() || rm.id,
            contextLength: Math.max(4096, Number(rm.limit?.context ?? 32768)),
            inputPricePerMillionUsd: 0,
            outputPricePerMillionUsd: 0,
            freeClassification: outcome.classification,
            toolCalling: rm.tool_call !== false,
            streaming: true,
            vision: (rm.modalities?.input ?? []).includes('image'),
            reasoning: Boolean(rm.reasoning),
            structuredOutput: rm.structured_output !== false,
            regionRestrictions: null,
            availabilityStatus: 'unverified',
            sourceCatalogue: 'models_dev',
            verifiedAt: nowIso,
          })),
        });
        extraDiscoveredProviders++;
        matchedCount += Math.min(zeroModels.length, 12);
      }

      return { ok: true, itemCount: matchedCount };
    } catch (err) {
      return {
        ok: false,
        itemCount: 0,
        error: err instanceof Error ? err.message : 'Failed to fetch Models.dev catalogue',
      };
    }
  }
}

/**
 * Adapter 3: Local Self-Hosted Runtime Auto-Discovery (Ollama / LM Studio / llama.cpp)
 */
export class LocalRuntimeProbeAdapter implements DiscoverySourceAdapter {
  readonly id = 'local_probe';
  readonly name = 'Local Inference Probe (Ollama / LM Studio / llama.cpp)';
  readonly url = 'http://127.0.0.1:11434/api/tags';

  async fetchAndMerge(
    providersById: Map<string, FreeProviderEntry>,
    nowIso: string
  ): Promise<{ ok: boolean; itemCount: number; error?: string }> {
    const localProv = providersById.get('local-ollama');
    if (!localProv) return { ok: true, itemCount: 0 };

    const discovered: FreeModelEntry[] = [];

    // Probe Ollama (11434)
    try {
      const res = await fetch('http://127.0.0.1:11434/api/tags', { signal: AbortSignal.timeout(900) });
      if (res.ok) {
        const data = (await res.json()) as { models?: Array<{ name: string }> };
        for (const m of data.models ?? []) {
          discovered.push({
            providerId: 'local-ollama',
            modelId: m.name,
            displayName: `${m.name} (Local Ollama)`,
            contextLength: 65536,
            inputPricePerMillionUsd: 0,
            outputPricePerMillionUsd: 0,
            freeClassification: 'LOCAL_SELF_HOSTED',
            toolCalling: true,
            streaming: true,
            vision: /llava|vision|vl|gemma3/i.test(m.name),
            reasoning: /r1|deepseek-r1|qwq|thinking/i.test(m.name),
            structuredOutput: true,
            regionRestrictions: null,
            availabilityStatus: 'available',
            sourceCatalogue: 'local_probe',
            verifiedAt: nowIso,
          });
        }
      }
    } catch {
      // Ollama not running locally — normal in headless cloud containers
    }

    // Probe LM Studio (1234) & llama.cpp (8080)
    for (const candidate of [
      { label: 'LM Studio', url: 'http://127.0.0.1:1234/v1/models' },
      { label: 'llama.cpp', url: 'http://127.0.0.1:8080/v1/models' },
    ]) {
      try {
        const res = await fetch(candidate.url, { signal: AbortSignal.timeout(700) });
        if (res.ok) {
          const data = (await res.json()) as { data?: Array<{ id: string }> };
          for (const m of data.data ?? []) {
            discovered.push({
              providerId: 'local-ollama',
              modelId: m.id,
              displayName: `${m.id} (${candidate.label})`,
              contextLength: 65536,
              inputPricePerMillionUsd: 0,
              outputPricePerMillionUsd: 0,
              freeClassification: 'LOCAL_SELF_HOSTED',
              toolCalling: true,
              streaming: true,
              vision: /vision|vl|llava/i.test(m.id),
              reasoning: /r1|reason|think/i.test(m.id),
              structuredOutput: true,
              regionRestrictions: null,
              availabilityStatus: 'available',
              sourceCatalogue: 'local_probe',
              verifiedAt: nowIso,
            });
          }
        }
      } catch {
        // Not running locally
      }
    }

    localProv.models = discovered;
    localProv.verifiedAt = nowIso;
    return { ok: true, itemCount: discovered.length };
  }
}

/**
 * Pure diff helper comparing previous and next registry snapshots to detect
 * newly added providers, added/discontinued models, and pricing shifts.
 */
export function computeRegistryChanges(
  previous: FreeRegistrySnapshot | null,
  nextProviders: FreeProviderEntry[],
  nextVersion: number,
  scannedAt: string,
  sourcesQueried: RegistryChangeLog['sourcesQueried']
): RegistryChangeLog {
  if (!previous) {
    return {
      scannedAt,
      registryVersion: nextVersion,
      addedProviders: nextProviders.map((p) => p.id),
      addedModels: nextProviders.reduce((acc, p) => acc + p.models.length, 0),
      discontinuedModels: 0,
      priceChanges: 0,
      sourcesQueried,
    };
  }

  const prevProviderIds = new Set(previous.providers.map((p) => p.id));
  const addedProviders = nextProviders.filter((p) => !prevProviderIds.has(p.id)).map((p) => p.id);

  const prevModels = new Map<string, FreeModelEntry>();
  for (const p of previous.providers) {
    for (const m of p.models) {
      prevModels.set(`${p.id}::${m.modelId}`, m);
    }
  }

  const nextKeys = new Set<string>();
  let addedModels = 0;
  let priceChanges = 0;

  for (const p of nextProviders) {
    for (const m of p.models) {
      const key = `${p.id}::${m.modelId}`;
      nextKeys.add(key);
      const old = prevModels.get(key);
      if (!old) {
        addedModels++;
      } else if (
        old.inputPricePerMillionUsd !== m.inputPricePerMillionUsd ||
        old.outputPricePerMillionUsd !== m.outputPricePerMillionUsd
      ) {
        priceChanges++;
      }
    }
  }

  let discontinuedModels = 0;
  for (const key of prevModels.keys()) {
    if (!nextKeys.has(key)) {
      discontinuedModels++;
    }
  }

  return {
    scannedAt,
    registryVersion: nextVersion,
    addedProviders,
    addedModels,
    discontinuedModels,
    priceChanges,
    sourcesQueried,
  };
}

export class FreeDiscoveryEngine {
  private adapters: DiscoverySourceAdapter[] = [];
  private snapshot: FreeRegistrySnapshot | null = null;
  private cacheTtlMinutes: number;
  private onPersist?: (snap: FreeRegistrySnapshot) => void;

  constructor(options?: {
    cacheTtlMinutes?: number;
    initialSnapshot?: FreeRegistrySnapshot | null;
    onPersist?: (snap: FreeRegistrySnapshot) => void;
    adapters?: DiscoverySourceAdapter[];
  }) {
    this.cacheTtlMinutes = options?.cacheTtlMinutes ?? 60;
    this.snapshot = options?.initialSnapshot ?? null;
    this.onPersist = options?.onPersist;
    if (options?.adapters) {
      this.adapters = [...options.adapters];
    } else {
      this.registerAdapter(new OpenRouterCatalogueAdapter());
      this.registerAdapter(new ModelsDevCatalogueAdapter());
      this.registerAdapter(new LocalRuntimeProbeAdapter());
    }
  }

  registerAdapter(adapter: DiscoverySourceAdapter): void {
    this.adapters.push(adapter);
  }

  getCachedSnapshot(): FreeRegistrySnapshot {
    if (this.snapshot) return this.snapshot;
    const baseline = getResearchedBaselineProviders();
    return {
      version: 1,
      lastScannedAt: baseline[0]?.verifiedAt ?? new Date().toISOString(),
      cacheTtlMinutes: this.cacheTtlMinutes,
      providers: baseline,
      lastChangeLog: null,
    };
  }

  isCacheStale(): boolean {
    if (!this.snapshot) return true;
    const ageMs = Date.now() - new Date(this.snapshot.lastScannedAt).getTime();
    return ageMs > this.cacheTtlMinutes * 60 * 1000;
  }

  async discover(options?: { force?: boolean }): Promise<FreeRegistrySnapshot> {
    if (!options?.force && this.snapshot && !this.isCacheStale()) {
      return this.snapshot;
    }

    const nowIso = new Date().toISOString();
    const baseline = getResearchedBaselineProviders();
    const providersById = new Map<string, FreeProviderEntry>();
    for (const p of baseline) {
      providersById.set(p.id, { ...p, models: p.models.map((m) => ({ ...m })) });
    }

    const sourcesQueried: RegistryChangeLog['sourcesQueried'] = [];

    // Run adapters sequentially/in-parallel safely (OpenRouter + Models.dev + Local Probe)
    const results = await Promise.all(
      this.adapters.map(async (adapter) => {
        const start = Date.now();
        const res = await adapter.fetchAndMerge(providersById, nowIso);
        return {
          name: adapter.name,
          url: adapter.url,
          ok: res.ok,
          durationMs: Date.now() - start,
          itemCount: res.itemCount,
          error: res.error,
        };
      })
    );
    sourcesQueried.push(...results);

    const nextProviders = Array.from(providersById.values());
    const nextVersion = (this.snapshot?.version ?? 0) + 1;
    const changeLog = computeRegistryChanges(this.snapshot, nextProviders, nextVersion, nowIso, sourcesQueried);

    const nextSnapshot: FreeRegistrySnapshot = {
      version: nextVersion,
      lastScannedAt: nowIso,
      cacheTtlMinutes: this.cacheTtlMinutes,
      providers: nextProviders,
      lastChangeLog: changeLog,
    };

    this.snapshot = nextSnapshot;
    this.onPersist?.(nextSnapshot);
    return nextSnapshot;
  }
}
