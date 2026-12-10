import crypto from 'node:crypto';
import type { ShreyXDatabase } from '../db';
import type { ModelDefinition, ProviderProtocol, ProviderWithStatus } from '../types';
import type {
  CanonicalCompletionRequest,
  CanonicalCompletionResponse,
  ModelProviderAdapter,
  ProviderTestResult,
} from './types';
import { GeminiProviderAdapter } from './geminiAdapter';
import { OpenAICompatibleAdapter } from './openaiCompatAdapter';
import { AnthropicCompatibleAdapter } from './anthropicCompatAdapter';
import { OllamaProviderAdapter } from './ollamaAdapter';
import type { CredentialVault } from '../freeFinder/vault';

export class ProviderRegistry {
  private adapters = new Map<ProviderProtocol, ModelProviderAdapter>();
  private vault: CredentialVault | null;

  constructor(private db: ShreyXDatabase, vault?: CredentialVault) {
    this.vault = vault ?? null;
    this.registerAdapter(new GeminiProviderAdapter());
    this.registerAdapter(new OpenAICompatibleAdapter());
    this.registerAdapter(new AnthropicCompatibleAdapter());
    this.registerAdapter(new OllamaProviderAdapter());
  }

  registerAdapter(adapter: ModelProviderAdapter): void {
    this.adapters.set(adapter.protocol, adapter);
  }

  getAdapter(protocol: ProviderProtocol): ModelProviderAdapter {
    const adapter =
      this.adapters.get(protocol) ??
      (protocol === 'custom-http' ? this.adapters.get('openai-compatible') : undefined);
    if (!adapter) {
      throw new Error(`No provider adapter registered for protocol "${protocol}".`);
    }
    return adapter;
  }

  resolveApiKey(provider: ProviderWithStatus): string | null {
    if (provider.locality === 'local') {
      return null;
    }
    if (this.vault) {
      const fromVault = this.vault.getSecret(provider.id);
      if (fromVault?.secret) {
        return fromVault.secret;
      }
    }
    if (!provider.apiKeyEnvVar) {
      return null;
    }
    const val = process.env[provider.apiKeyEnvVar];
    return val && val.trim().length > 0 ? val.trim() : null;
  }

  async testProvider(providerId: string): Promise<{
    provider: ProviderWithStatus;
    result: ProviderTestResult;
  }> {
    const provider = this.db.getProvider(providerId);
    if (!provider) {
      throw new Error(`Provider "${providerId}" not found.`);
    }

    const adapter = this.getAdapter(provider.protocol);
    const apiKey = this.resolveApiKey(provider);

    if (provider.locality === 'cloud' && !apiKey) {
      const updated = this.db.updateProvider(providerId, {
        lastTestedAt: new Date().toISOString(),
        lastStatus: 'missing_credential',
        lastError: `Server environment variable ${provider.apiKeyEnvVar ?? 'API_KEY'} is not set.`,
        lastLatencyMs: 0,
      })!;
      return {
        provider: updated,
        result: {
          ok: false,
          latencyMs: 0,
          discoveredModels: [],
          error: updated.lastError ?? undefined,
        },
      };
    }

    const result = await adapter.testAndDiscover(provider, apiKey);

    if (result.ok && result.discoveredModels.length > 0) {
      for (const m of result.discoveredModels) {
        const existing = provider.models.find((em) => em.modelId === m.modelId);
        if (!existing) {
          const newModel: ModelDefinition = {
            id: `mdl_${crypto.createHash('sha1').update(`${provider.id}:${m.modelId}`).digest('hex').slice(0, 12)}`,
            providerId: provider.id,
            modelId: m.modelId,
            displayName: m.displayName,
            capabilities: m.capabilities,
            costPer1kInputUsd: provider.locality === 'local' ? 0 : undefined,
            costPer1kOutputUsd: provider.locality === 'local' ? 0 : undefined,
            avgLatencyMs: result.latencyMs,
            codingScore: 80,
            toolReliability: m.capabilities.toolCalling ? 84 : 40,
            isManual: false,
            enabled: true,
          };
          this.db.upsertModel(newModel);
        }
      }
    }

    const updated = this.db.updateProvider(providerId, {
      lastTestedAt: new Date().toISOString(),
      lastStatus: result.ok ? 'healthy' : 'error',
      lastError: result.ok ? null : result.error ?? 'Connection check failed.',
      lastLatencyMs: result.latencyMs,
    })!;

    this.db.logAudit({
      projectId: null,
      sessionId: null,
      category: 'provider',
      action: `test_provider:${provider.name}`,
      outcome: result.ok ? 'success' : 'error',
      details: {
        providerId,
        latencyMs: result.latencyMs,
        discoveredCount: result.discoveredModels.length,
        error: result.error,
      },
    });

    return { provider: updated, result };
  }

  async complete(request: CanonicalCompletionRequest): Promise<CanonicalCompletionResponse> {
    const adapter = this.getAdapter(request.provider.protocol);
    const apiKey = this.resolveApiKey(request.provider);
    return adapter.complete(request, apiKey);
  }
}
