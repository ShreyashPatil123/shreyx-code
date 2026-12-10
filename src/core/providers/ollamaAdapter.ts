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

export class OllamaProviderAdapter implements ModelProviderAdapter {
  readonly protocol = 'ollama' as const;

  async testAndDiscover(provider: ProviderWithStatus): Promise<ProviderTestResult> {
    const start = Date.now();
    try {
      const base = validateProviderBaseUrl(provider.baseUrl, provider.locality);
      const endpoint = `${base.toString().replace(/\/$/, '')}/api/tags`;
      const res = await fetch(endpoint, {
        method: 'GET',
        signal: AbortSignal.timeout(5000),
      });

      if (!res.ok) {
        return {
          ok: false,
          latencyMs: Date.now() - start,
          discoveredModels: [],
          error: `Ollama endpoint returned HTTP ${res.status}.`,
        };
      }

      const payload = (await res.json()) as {
        models?: Array<{ name: string; details?: { parameter_size?: string } }>;
      };

      const discoveredModels = (payload.models ?? []).map((m) => ({
        modelId: m.name,
        displayName: m.details?.parameter_size
          ? `${m.name} (${m.details.parameter_size})`
          : m.name,
        capabilities: {
          toolCalling: !/r1|embed|nomic/i.test(m.name),
          structuredOutput: true,
          streaming: true,
          vision: /llava|vision|minicpm-v|qwen2-vl/i.test(m.name),
          reasoning: /r1|qwq|thinking/i.test(m.name),
          parallelToolCalls: false,
          contextLength: 32768,
        },
      }));

      return {
        ok: true,
        latencyMs: Date.now() - start,
        discoveredModels,
      };
    } catch (err) {
      return {
        ok: false,
        latencyMs: Date.now() - start,
        discoveredModels: [],
        error:
          err instanceof Error
            ? `Cannot reach local Ollama runtime at ${provider.baseUrl}: ${err.message}`
            : `Cannot reach local Ollama runtime at ${provider.baseUrl}.`,
      };
    }
  }

  async complete(request: CanonicalCompletionRequest): Promise<CanonicalCompletionResponse> {
    const start = Date.now();
    const base = validateProviderBaseUrl(request.provider.baseUrl, request.provider.locality);
    const endpoint = `${base.toString().replace(/\/$/, '')}/api/chat`;

    const messages: Array<Record<string, unknown>> = [
      { role: 'system', content: request.systemPrompt },
    ];
    for (const msg of request.messages) {
      if (msg.role === 'system') continue;
      if (msg.role === 'tool') {
        messages.push({ role: 'tool', content: msg.content });
      } else {
        messages.push({ role: msg.role, content: msg.content });
      }
    }

    const wantStream = Boolean(request.onTextDelta && request.model.capabilities.streaming !== false);
    const body: Record<string, unknown> = {
      model: request.model.modelId,
      messages,
      stream: wantStream,
    };

    if (request.tools && request.tools.length > 0 && request.model.capabilities.toolCalling) {
      body.tools = request.tools.map((t) => ({
        type: 'function',
        function: {
          name: t.name,
          description: t.description,
          parameters: t.parameters,
        },
      }));
    }

    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: request.signal ?? AbortSignal.timeout(120000),
    });

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Ollama returned HTTP ${res.status}: ${text.slice(0, 260)}`);
    }

    if (wantStream && res.body) {
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let fullText = '';
      const toolCalls: CanonicalToolCall[] = [];
      let inputTokens = 0;
      let outputTokens = 0;
      let finishReason = 'stop';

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
            if (!trimmed) continue;
            try {
              const ev = JSON.parse(trimmed) as {
                message?: {
                  content?: string;
                  tool_calls?: Array<{ function?: { name?: string; arguments?: Record<string, unknown> } }>;
                };
                prompt_eval_count?: number;
                eval_count?: number;
                done_reason?: string;
              };
              if (ev.message?.content) {
                fullText += ev.message.content;
                request.onTextDelta?.(ev.message.content);
              }
              if (ev.message?.tool_calls) {
                for (const tc of ev.message.tool_calls) {
                  toolCalls.push({
                    id: `call_${crypto.randomBytes(4).toString('hex')}`,
                    name: tc.function?.name ?? '',
                    arguments: tc.function?.arguments ?? {},
                  });
                }
              }
              if (ev.prompt_eval_count) inputTokens = ev.prompt_eval_count;
              if (ev.eval_count) outputTokens = ev.eval_count;
              if (ev.done_reason) finishReason = ev.done_reason;
            } catch {
              // skip malformed line
            }
          }
        }
      } finally {
        reader.releaseLock();
      }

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
      message?: {
        content?: string;
        tool_calls?: Array<{
          function?: { name?: string; arguments?: Record<string, unknown> };
        }>;
      };
      prompt_eval_count?: number;
      eval_count?: number;
      done_reason?: string;
    };

    const toolCalls: CanonicalToolCall[] = (json.message?.tool_calls ?? []).map((tc) => ({
      id: `call_${crypto.randomBytes(4).toString('hex')}`,
      name: tc.function?.name ?? '',
      arguments: tc.function?.arguments ?? {},
    }));

    return {
      text: json.message?.content ?? '',
      toolCalls,
      inputTokens: json.prompt_eval_count ?? 0,
      outputTokens: json.eval_count ?? 0,
      latencyMs: Date.now() - start,
      finishReason: json.done_reason ?? 'stop',
      streamed: false,
    };
  }
}
