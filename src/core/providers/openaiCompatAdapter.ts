import crypto from 'node:crypto';
import type {
  CanonicalCompletionRequest,
  CanonicalCompletionResponse,
  CanonicalToolCall,
  ModelProviderAdapter,
  ProviderTestResult,
} from './types';
import type { ProviderWithStatus } from '../types';
import { redactSecrets, validateProviderBaseUrl } from '../sandbox';
import { buildSanitizedOpenAIMessages } from './historySanitizer';
import {
  inferDiscoveredModelProfile,
  isChatEligibleModelId,
  isSlowOrReasoningModel,
} from './modelClassification';

export class OpenAICompatibleAdapter implements ModelProviderAdapter {
  readonly protocol = 'openai-compatible' as const;

  async testAndDiscover(provider: ProviderWithStatus, apiKey: string | null): Promise<ProviderTestResult> {
    const start = Date.now();
    try {
      const base = validateProviderBaseUrl(provider.baseUrl, provider.locality);
      if (provider.locality === 'cloud' && !apiKey) {
        return {
          ok: false,
          latencyMs: Date.now() - start,
          discoveredModels: [],
          error: `Environment variable ${provider.apiKeyEnvVar ?? 'API_KEY'} is not configured on the server.`,
        };
      }

      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (apiKey) {
        headers['Authorization'] = `Bearer ${apiKey}`;
      }

      const endpoint = `${base.toString().replace(/\/$/, '')}/models`;
      const res = await fetch(endpoint, {
        method: 'GET',
        headers,
        signal: AbortSignal.timeout(8000),
      });

      if (!res.ok) {
        const errBody = await res.text().catch(() => '');
        return {
          ok: false,
          latencyMs: Date.now() - start,
          discoveredModels: [],
          error: redactSecrets(`HTTP ${res.status}: ${errBody.slice(0, 240) || res.statusText}`),
        };
      }

      const payload = (await res.json()) as {
        data?: Array<{ id: string; active?: boolean; context_window?: number; context_length?: number }>;
      };
      const discoveredModels = (payload.data ?? [])
        .filter((m) => m.id && m.active !== false && isChatEligibleModelId(m.id))
        .map((m) => {
          const profile = inferDiscoveredModelProfile(m.id, m.context_window ?? m.context_length);
          return {
            modelId: m.id,
            displayName: m.id,
            capabilities: profile.capabilities,
            _rank: profile.codingScore * 100 + profile.toolReliability,
          };
        })
        .sort((a, b) => b._rank - a._rank)
        .slice(0, 40)
        .map(({ _rank: _unused, ...rest }) => rest);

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
        error: err instanceof Error ? err.message : 'Unable to reach OpenAI-compatible endpoint.',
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

    const messages = buildSanitizedOpenAIMessages(request.systemPrompt, request.messages);

    const body: Record<string, unknown> = {
      model: request.model.modelId,
      messages,
    };

    const isGroq = base.hostname.includes('groq.com');
    const isNativeOpenAI = base.hostname.includes('openai.com');
    const isOpenRouter = base.hostname.includes('openrouter.ai');
    const isNim = base.hostname.includes('nvidia.com');
    let appliedOptionalReasoningParam = false;

    if (
      request.reasoningEffort &&
      ((isGroq && /gpt-oss|qwen/i.test(request.model.modelId)) ||
        (isNativeOpenAI && /(?:^|[-_/])(o1|o3|o4)\b|gpt-5/i.test(request.model.modelId)))
    ) {
      body.reasoning_effort = request.reasoningEffort;
      appliedOptionalReasoningParam = true;
    } else if (isOpenRouter && request.reasoningEffort && request.model.capabilities.reasoning) {
      body.reasoning = {
        effort:
          request.reasoningEffort === 'high'
            ? 'high'
            : request.reasoningEffort === 'medium'
              ? 'medium'
              : 'low',
      };
      appliedOptionalReasoningParam = true;
    } else if (
      request.reasoningEffort === 'low' &&
      (isNim || (!isGroq && !isNativeOpenAI && !isOpenRouter)) &&
      /deepseek|qwen|kimi|nemotron|glm|step/i.test(request.model.modelId)
    ) {
      body.chat_template_kwargs = { enable_thinking: false };
      appliedOptionalReasoningParam = true;
    }
    if (request.tools && request.tools.length > 0 && request.model.capabilities.toolCalling) {
      body.tools = request.tools.map((t) => ({
        type: 'function',
        function: {
          name: t.name,
          description: isGroq && t.description.length > 140 ? `${t.description.slice(0, 137)}...` : t.description,
          parameters: t.parameters,
        },
      }));
    }

    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (apiKey) {
      headers['Authorization'] = `Bearer ${apiKey}`;
    }
    if (base.hostname.includes('openrouter.ai')) {
      headers['HTTP-Referer'] = process.env.APP_URL || 'http://localhost:3000';
      headers['X-Title'] = 'ShreyX Code';
    }

    const wantStream = Boolean((request.onTextDelta || request.onThoughtDelta) && request.model.capabilities.streaming !== false);
    if (wantStream) {
      body.stream = true;
    }

    const isSlowModel = isSlowOrReasoningModel(request.model.modelId, request.model.capabilities);
    const requestTimeoutMs =
      request.reasoningEffort === 'low'
        ? isSlowModel
          ? 95_000
          : 60_000
        : isSlowModel
          ? 140_000
          : 120_000;
    const timeoutSignal = AbortSignal.timeout(requestTimeoutMs);
    const combinedSignal =
      request.signal && typeof AbortSignal.any === 'function'
        ? AbortSignal.any([request.signal, timeoutSignal])
        : request.signal ?? timeoutSignal;

    const normalizeTimeoutError = (err: unknown): Error => {
      if (request.signal?.aborted) {
        return err instanceof Error ? err : new Error('Aborted');
      }
      const raw = err instanceof Error ? err.message : String(err ?? '');
      const name = err instanceof Error ? err.name : '';
      if (name === 'AbortError' || name === 'TimeoutError' || /this operation was aborted/i.test(raw)) {
        return new Error(
          `Model request timed out after ${Math.round(requestTimeoutMs / 1000)}s while waiting for ${request.model.modelId}.`
        );
      }
      return err instanceof Error ? err : new Error(raw || 'Provider request failed.');
    };

    const endpoint = `${base.toString().replace(/\/$/, '')}/chat/completions`;
    let res: Response;
    try {
      res = await fetch(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: combinedSignal,
      });
    } catch (err) {
      throw normalizeTimeoutError(err);
    }

    if (!res.ok) {
      let errText = await res.text().catch(() => '');
      if (
        res.status === 400 &&
        appliedOptionalReasoningParam &&
        /chat_template_kwargs|reasoning_effort|\breasoning\b|extra[_\s-]?forbidden|unrecognized|unknown field|additional properties/i.test(
          errText
        )
      ) {
        delete body.chat_template_kwargs;
        delete body.reasoning;
        delete body.reasoning_effort;
        try {
          res = await fetch(endpoint, {
            method: 'POST',
            headers,
            body: JSON.stringify(body),
            signal: combinedSignal,
          });
        } catch (retryErr) {
          throw normalizeTimeoutError(retryErr);
        }
        if (!res.ok) {
          errText = await res.text().catch(() => '');
        }
      }
      if (!res.ok) {
        const retryAfter = res.headers.get('retry-after');
        const retryHint =
          retryAfter && /^\d+(?:\.\d+)?$/.test(retryAfter.trim()) ? ` (retry after ${retryAfter.trim()}s)` : '';
        throw new Error(
          redactSecrets(
            `Provider "${request.provider.name}" (model "${request.model.modelId}") returned HTTP ${res.status}${retryHint}: ${errText.slice(0, 360)}`
          )
        );
      }
    }

    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    if (wantStream && res.body && contentType.includes('text/event-stream')) {
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let fullText = '';
      let fullThought = '';
      let thoughtStartMs: number | null = null;
      let thoughtEndMs: number | null = null;
      let finishReason = 'stop';
      let inputTokens = 0;
      let outputTokens = 0;
      const toolAccum = new Map<number, { id: string; name: string; args: string }>();

      try {
        while (true) {
          if (request.signal?.aborted) {
            finishReason = 'aborted';
            break;
          }
          let readRes: ReadableStreamReadResult<Uint8Array>;
          try {
            readRes = await reader.read();
          } catch (readErr) {
            if (request.signal?.aborted) {
              finishReason = 'aborted';
              break;
            }
            throw normalizeTimeoutError(readErr);
          }
          const { done, value } = readRes;
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split('\n');
          buffer = lines.pop() ?? '';

          for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed.startsWith('data:')) continue;
            const dataStr = trimmed.slice(5).trim();
            if (!dataStr || dataStr === '[DONE]') continue;
            try {
              const chunk = JSON.parse(dataStr) as {
                choices?: Array<{
                  delta?: {
                    content?: string | null;
                    reasoning?: string | null;
                    reasoning_content?: string | null;
                    tool_calls?: Array<{
                      index?: number;
                      id?: string;
                      function?: { name?: string; arguments?: string };
                    }>;
                  };
                  finish_reason?: string | null;
                }>;
                usage?: { prompt_tokens?: number; completion_tokens?: number };
                x_groq?: { usage?: { prompt_tokens?: number; completion_tokens?: number } };
              };
              const usage = chunk.usage ?? chunk.x_groq?.usage;
              if (usage) {
                inputTokens = usage.prompt_tokens ?? inputTokens;
                outputTokens = usage.completion_tokens ?? outputTokens;
              }
              const c = chunk.choices?.[0];
              if (c?.finish_reason) finishReason = c.finish_reason;
              const deltaThought = c?.delta?.reasoning ?? c?.delta?.reasoning_content;
              if (deltaThought) {
                const now = Date.now();
                if (thoughtStartMs === null) thoughtStartMs = now;
                thoughtEndMs = now;
                fullThought += deltaThought;
                request.onThoughtDelta?.(deltaThought);
              }
              const deltaText = c?.delta?.content;
              if (deltaText) {
                fullText += deltaText;
                request.onTextDelta?.(deltaText);
              }
              if (c?.delta?.tool_calls) {
                for (const tc of c.delta.tool_calls) {
                  const idx = tc.index ?? 0;
                  const entry = toolAccum.get(idx) ?? {
                    id: tc.id || `call_${crypto.randomBytes(4).toString('hex')}`,
                    name: '',
                    args: '',
                  };
                  if (tc.id) entry.id = tc.id;
                  if (tc.function?.name) {
                    if (!entry.name) {
                      entry.name = tc.function.name;
                    } else if (tc.function.name !== entry.name && !entry.name.endsWith(tc.function.name)) {
                      entry.name += tc.function.name;
                    }
                  }
                  if (tc.function?.arguments) entry.args += tc.function.arguments;
                  toolAccum.set(idx, entry);
                }
              }
            } catch {
              // ignore malformed SSE chunk
            }
          }
        }
      } finally {
        reader.releaseLock();
      }

      const toolCalls: CanonicalToolCall[] = Array.from(toolAccum.values())
        .filter((tc) => tc.name.trim().length > 0)
        .map((tc) => {
          let parsedArgs: Record<string, unknown> = {};
          try {
            const parsed = tc.args ? JSON.parse(tc.args) : {};
            parsedArgs = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : { value: parsed };
          } catch {
            parsedArgs = { raw: tc.args };
          }
          return { id: tc.id, name: tc.name.trim(), arguments: parsedArgs };
        });

      const thoughtDurationMs =
        thoughtStartMs !== null && thoughtEndMs !== null ? Math.max(100, thoughtEndMs - thoughtStartMs) : undefined;

      return {
        text: fullText,
        toolCalls,
        inputTokens,
        outputTokens,
        latencyMs: Date.now() - start,
        finishReason,
        streamed: true,
        thoughtSummary: fullThought.trim() || undefined,
        thoughtDurationMs,
      };
    }

    const json = (await res.json()) as {
      choices?: Array<{
        message?: {
          content?: string | null;
          reasoning?: string | null;
          reasoning_content?: string | null;
          tool_calls?: Array<{
            id?: string;
            function?: { name?: string; arguments?: string };
          }>;
        };
        finish_reason?: string;
      }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };

    const choice = json.choices?.[0];
    const toolCalls: CanonicalToolCall[] = (choice?.message?.tool_calls ?? []).map((tc) => {
      let parsedArgs: Record<string, unknown> = {};
      try {
        parsedArgs = tc.function?.arguments ? JSON.parse(tc.function.arguments) : {};
      } catch {
        parsedArgs = { raw: tc.function?.arguments ?? '' };
      }
      return {
        id: tc.id || `call_${crypto.randomBytes(4).toString('hex')}`,
        name: tc.function?.name ?? '',
        arguments: parsedArgs,
      };
    });

    const nonStreamThought = (choice?.message?.reasoning ?? choice?.message?.reasoning_content ?? '').trim();

    return {
      text: choice?.message?.content ?? '',
      toolCalls,
      inputTokens: json.usage?.prompt_tokens ?? 0,
      outputTokens: json.usage?.completion_tokens ?? 0,
      latencyMs: Date.now() - start,
      finishReason: choice?.finish_reason ?? 'stop',
      streamed: false,
      thoughtSummary: nonStreamThought || undefined,
    };
  }
}
