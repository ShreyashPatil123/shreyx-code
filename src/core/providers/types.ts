import type { ModelCapabilities, ModelDefinition, ProviderWithStatus } from '../types';

export interface CanonicalToolParameter {
  type: 'string' | 'number' | 'integer' | 'boolean' | 'array' | 'object';
  description?: string;
  enum?: string[];
  items?: CanonicalToolParameter;
  properties?: Record<string, CanonicalToolParameter>;
  required?: string[];
}

export interface CanonicalToolDefinition {
  name: string;
  description: string;
  parameters: {
    type: 'object';
    properties: Record<string, CanonicalToolParameter>;
    required?: string[];
  };
}

export interface CanonicalToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
  /** Provider-specific encrypted reasoning signature (e.g. Gemini 3/4 thoughtSignature). */
  thoughtSignature?: string;
}

export interface CanonicalMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  toolCalls?: CanonicalToolCall[];
  toolCallId?: string;
  toolName?: string;
  rawProviderContent?: unknown;
  rawProviderProtocol?: ProviderWithStatus['protocol'];
}

export interface CanonicalCompletionRequest {
  model: ModelDefinition;
  provider: ProviderWithStatus;
  systemPrompt: string;
  messages: CanonicalMessage[];
  tools?: CanonicalToolDefinition[];
  reasoningEffort?: 'low' | 'medium' | 'high';
  signal?: AbortSignal;
  /** Optional real-time text delta hook emitted directly from provider streaming endpoints. */
  onTextDelta?: (delta: string) => void;
  /** Optional real-time thought/reasoning summary delta hook (e.g. Gemini includeThoughts). */
  onThoughtDelta?: (delta: string) => void;
}

export interface CanonicalCompletionResponse {
  text: string;
  toolCalls: CanonicalToolCall[];
  inputTokens: number;
  outputTokens: number;
  latencyMs: number;
  finishReason: string;
  rawProviderContent?: unknown;
  rawProviderProtocol?: ProviderWithStatus['protocol'];
  /** True when the provider genuinely streamed incremental tokens; false on non-streaming fallback. */
  streamed?: boolean;
  /** Real model reasoning/thought summary returned by thinking-capable models. */
  thoughtSummary?: string;
  /** Elapsed thinking time in milliseconds when thought tokens were emitted. */
  thoughtDurationMs?: number;
}

export interface ProviderTestResult {
  ok: boolean;
  latencyMs: number;
  discoveredModels: Array<{
    modelId: string;
    displayName: string;
    capabilities: ModelCapabilities;
  }>;
  error?: string;
}

export interface ModelProviderAdapter {
  readonly protocol: ProviderWithStatus['protocol'];
  testAndDiscover(provider: ProviderWithStatus, apiKey: string | null): Promise<ProviderTestResult>;
  complete(request: CanonicalCompletionRequest, apiKey: string | null): Promise<CanonicalCompletionResponse>;
}
