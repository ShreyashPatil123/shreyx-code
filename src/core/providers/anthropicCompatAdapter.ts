import crypto from 'node:crypto';
import type {
  CanonicalCompletionRequest,
  CanonicalCompletionResponse,
  CanonicalToolCall,
  ModelProviderAdapter,
  ProviderTestResult,
} from './types';
import type { ProviderWithStatus } from '../types';
import { validateProviderBaseUrl } from '../sandbox';
import { buildSanitizedAnthropicMessages } from './historySanitizer';

export class AnthropicCompatibleAdapter implements ModelProviderAdapter {
  readonly protocol = 'anthropic-compatible' as const;

  async testAndDiscover(provider: ProviderWithStatus, apiKey: string | null): Promise<ProviderTestResult> {
    const start = Date.now();
    try {
      const base = validateProviderBaseUrl(provider.baseUrl, provider.locality);
      if (provider.locality === 'cloud' && !apiKey) {
        return {
          ok: false,
          latencyMs: Date.now() - start,
          discoveredModels: [],
          error: `Environment variable ${provider.apiKeyEnvVar ?? 'ANTHROPIC_API_KEY'} is not configured on the server.`,
        };
      }

      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'anthropic-version': '2023-06-01',
      };
      if (apiKey) {
        headers['x-api-key'] = apiKey;
      }

      const endpoint = `${base.toString().replace(/\/$/, '')}/models`;
      const res = await fetch(endpoint, {
        method: 'GET',
        headers,
        signal: AbortSignal.timeout(8000),
      });

      if (!res.ok) {
        const body = await res.text().catch(() => '');
        return {
          ok: false,
          latencyMs: Date.now() - start,
          discoveredModels: [],
          error: `HTTP ${res.status}: ${body.slice(0, 240) || res.statusText}`,
        };
      }

      const payload = (await res.json()) as { data?: Array<{ id: string; display_name?: string }> };
      return {
        ok: true,
        latencyMs: Date.now() - start,
        discoveredModels: (payload.data ?? []).map((m) => ({
          modelId: m.id,
          displayName: m.display_name || m.id,
          capabilities: {
            toolCalling: true,
            structuredOutput: true,
            streaming: true,
            vision: true,
            reasoning: true,
            parallelToolCalls: true,
            contextLength: 200000,
          },
        })),
      };
    } catch (err) {
      return {
        ok: false,
        latencyMs: Date.now() - start,
        discoveredModels: [],
        error: err instanceof Error ? err.message : 'Unable to reach Anthropic-compatible endpoint.',
      };
    }
  }

  async complete(
    request: CanonicalCompletionRequest,
    apiKey: string | null
  ): Promise<CanonicalCompletionResponse> {
    const start = Date.now();
    const base = validateProviderBaseUrl(request.provider.baseUrl, request.provider.locality);
    if (request.provider.locality === 'cloud' && !apiKey) {
      throw new Error(
        `Provider "${request.provider.name}" requires server environment variable ${request.provider.apiKeyEnvVar}.`
      );
    }

    const messages = buildSanitizedAnthropicMessages(request.messages);

    const body: Record<string, unknown> = {
      model: request.model.modelId,
      max_tokens: 4096,
      system: request.systemPrompt,
      messages,
    };

    if (request.tools && request.tools.length > 0 && request.model.capabilities.toolCalling) {
      body.tools = request.tools.map((t) => ({
        name: t.name,
        description: t.description,
        input_schema: t.parameters,
      }));
    }

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'anthropic-version': '2023-06-01',
    };
    if (apiKey) {
      headers['x-api-key'] = apiKey;
    }

    const wantStream = Boolean(request.onTextDelta && request.model.capabilities.streaming !== false);
    if (wantStream) {
      body.stream = true;
    }

    const endpoint = `${base.toString().replace(/\/$/, '')}/messages`;
    const res = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: request.signal ?? AbortSignal.timeout(90000),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      const retryAfter = res.headers.get('retry-after');
      const retryHint = retryAfter && /^\d+(?:\.\d+)?$/.test(retryAfter.trim()) ? ` (retry after ${retryAfter.trim()}s)` : '';
      throw new Error(
        `Provider "${request.provider.name}" returned HTTP ${res.status}${retryHint}: ${errText.slice(0, 360)}`
      );
    }

    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    if (wantStream && res.body && contentType.includes('text/event-stream')) {
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let fullText = '';
      let inputTokens = 0;
      let outputTokens = 0;
      let finishReason = 'end_turn';
      const toolAccum = new Map<number, { id: string; name: string; jsonBuf: string }>();

      try {
        while (true) {
          if (request.signal?.aborted) {
            finishReason = 'aborted';
            break;
          }
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split('\n');
          buffer = lines.pop() ?? '';
          for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed.startsWith('data:')) continue;
            const raw = trimmed.slice(5).trim();
            if (!raw) continue;
            try {
              const ev = JSON.parse(raw) as Record<string, unknown>;
              if (ev.type === 'message_start') {
                const usage = (ev.message as { usage?: { input_tokens?: number } } | undefined)?.usage;
                if (usage?.input_tokens) inputTokens = usage.input_tokens;
              } else if (ev.type === 'content_block_start') {
                const cb = ev.content_block as { type?: string; id?: string; name?: string } | undefined;
                if (cb?.type === 'tool_use') {
                  toolAccum.set(Number(ev.index ?? 0), {
                    id: cb.id || `call_${crypto.randomBytes(4).toString('hex')}`,
                    name: cb.name || '',
                    jsonBuf: '',
                  });
                }
              } else if (ev.type === 'content_block_delta') {
                const delta = ev.delta as { type?: string; text?: string; partial_json?: string } | undefined;
                if (delta?.type === 'text_delta' && delta.text) {
                  fullText += delta.text;
                  request.onTextDelta?.(delta.text);
                } else if (delta?.type === 'input_json_delta' && delta.partial_json) {
                  const slot = toolAccum.get(Number(ev.index ?? 0));
                  if (slot) slot.jsonBuf += delta.partial_json;
                }
              } else if (ev.type === 'message_delta') {
                const d = ev.delta as { stop_reason?: string } | undefined;
                if (d?.stop_reason) finishReason = d.stop_reason;
                const u = ev.usage as { output_tokens?: number } | undefined;
                if (u?.output_tokens) outputTokens = u.output_tokens;
              }
            } catch {
              // ignore non-json SSE line
            }
          }
        }
      } finally {
        reader.releaseLock();
      }

      const toolCalls: CanonicalToolCall[] = Array.from(toolAccum.values()).map((tc) => {
        let parsed: Record<string, unknown> = {};
        try {
          parsed = tc.jsonBuf ? JSON.parse(tc.jsonBuf) : {};
        } catch {
          parsed = { raw: tc.jsonBuf };
        }
        return { id: tc.id, name: tc.name, arguments: parsed };
      });

      return {
        text: fullText,
        toolCalls,
        inputTokens,
        outputTokens,
        latencyMs: Date.now() - start,
        finishReason,
        streamed: true,
      };
    }

    const json = (await res.json()) as {
      content?: Array<{
        type: string;
        text?: string;
        id?: string;
        name?: string;
        input?: Record<string, unknown>;
      }>;
      stop_reason?: string;
      usage?: { input_tokens?: number; output_tokens?: number };
    };

    const texts: string[] = [];
    const toolCalls: CanonicalToolCall[] = [];
    for (const block of json.content ?? []) {
      if (block.type === 'text' && block.text) {
        texts.push(block.text);
      } else if (block.type === 'tool_use' && block.name) {
        toolCalls.push({
          id: block.id || `call_${crypto.randomBytes(4).toString('hex')}`,
          name: block.name,
          arguments: block.input ?? {},
        });
      }
    }

    return {
      text: texts.join('\n'),
      toolCalls,
      inputTokens: json.usage?.input_tokens ?? 0,
      outputTokens: json.usage?.output_tokens ?? 0,
      latencyMs: Date.now() - start,
      finishReason: json.stop_reason ?? 'end_turn',
      streamed: false,
    };
  }
}
