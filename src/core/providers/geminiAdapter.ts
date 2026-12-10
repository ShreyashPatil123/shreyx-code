import { GoogleGenAI, ThinkingLevel, type Content, type FunctionDeclaration, type Part } from '@google/genai';
import type {
  CanonicalCompletionRequest,
  CanonicalCompletionResponse,
  CanonicalToolCall,
  ModelProviderAdapter,
  ProviderTestResult,
} from './types';
import type { ProviderWithStatus } from '../types';
import { toGeminiFunctionDeclaration } from './geminiSchema';
import {
  buildSanitizedGeminiContents,
  extractGeminiToolCalls,
  mergeGeminiStreamParts,
} from './historySanitizer';

function createClient(apiKey: string, timeoutMs = 30_000): GoogleGenAI {
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      timeout: timeoutMs,
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

export class GeminiProviderAdapter implements ModelProviderAdapter {
  readonly protocol = 'gemini' as const;

  async testAndDiscover(provider: ProviderWithStatus, apiKey: string | null): Promise<ProviderTestResult> {
    const start = Date.now();
    if (!apiKey) {
      return {
        ok: false,
        latencyMs: Date.now() - start,
        discoveredModels: [],
        error: `Environment variable ${provider.apiKeyEnvVar ?? 'GEMINI_API_KEY'} is not configured on the server.`,
      };
    }

    try {
      const ai = createClient(apiKey, 15_000);
      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: 'Respond with the single word OK.',
        config: {
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        },
      });
      const text = (response.text ?? '').trim();
      return {
        ok: text.length > 0,
        latencyMs: Date.now() - start,
        discoveredModels: [
          {
            modelId: 'gemini-4-hydrogen',
            displayName: 'Gemini 4 Flash (Hydrogen)',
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
          },
        ],
      };
    } catch (err) {
      return {
        ok: false,
        latencyMs: Date.now() - start,
        discoveredModels: [],
        error: err instanceof Error ? err.message : 'Failed to connect to Gemini API.',
      };
    }
  }

  async complete(
    request: CanonicalCompletionRequest,
    apiKey: string | null
  ): Promise<CanonicalCompletionResponse> {
    const start = Date.now();
    if (!apiKey) {
      throw new Error(
        `Google Gemini credential (${request.provider.apiKeyEnvVar ?? 'GEMINI_API_KEY'}) is not set on the server.`
      );
    }

    const requestTimeoutMs = request.reasoningEffort === 'low' ? 60_000 : 150_000;
    const ai = createClient(apiKey, requestTimeoutMs);

    const contents: Content[] = buildSanitizedGeminiContents(request.messages);

    const functionDeclarations: FunctionDeclaration[] | undefined =
      request.tools && request.tools.length > 0 && request.model.capabilities.toolCalling
        ? request.tools.map((t) => toGeminiFunctionDeclaration(t))
        : undefined;

    const modelName = request.model.modelId;
    const isGemini4 = modelName.startsWith('gemini-4-');
    const isFlashLite = modelName.includes('flash-lite');
    const isGemini3 = modelName.startsWith('gemini-3');

    const effort = request.reasoningEffort ?? 'medium';

    let thinkingConfig: { thinkingLevel?: ThinkingLevel; includeThoughts?: boolean } | undefined;
    if (isGemini4) {
      thinkingConfig = {
        thinkingLevel:
          effort === 'low' ? ThinkingLevel.LOW : effort === 'high' ? ThinkingLevel.HIGH : ThinkingLevel.MEDIUM,
        includeThoughts: true,
      };
    } else if (isFlashLite) {
      thinkingConfig =
        effort === 'low'
          ? { thinkingLevel: ThinkingLevel.MINIMAL }
          : effort === 'high'
            ? { thinkingLevel: ThinkingLevel.MEDIUM, includeThoughts: true }
            : { thinkingLevel: ThinkingLevel.LOW, includeThoughts: true };
    } else if (isGemini3 && request.model.capabilities.reasoning) {
      thinkingConfig = {
        thinkingLevel:
          effort === 'low' ? ThinkingLevel.LOW : effort === 'high' ? ThinkingLevel.HIGH : ThinkingLevel.MEDIUM,
        includeThoughts: true,
      };
    }

    const config = {
      systemInstruction: request.systemPrompt,
      ...(request.signal ? { abortSignal: request.signal } : {}),
      ...(functionDeclarations ? { tools: [{ functionDeclarations }] } : {}),
      ...(thinkingConfig ? { thinkingConfig } : {}),
    };

    const isTransientOverload = (err: unknown): boolean => {
      const msg = err instanceof Error ? err.message : String(err ?? '');
      return /503|UNAVAILABLE|high demand|overloaded|temporarily unavailable/i.test(msg);
    };

    const sleepWithSignal = (ms: number) =>
      new Promise<void>((resolve, reject) => {
        if (request.signal?.aborted) {
          reject(new Error('Aborted'));
          return;
        }
        const timer = setTimeout(() => {
          request.signal?.removeEventListener('abort', onAbort);
          resolve();
        }, ms);
        const onAbort = () => {
          clearTimeout(timer);
          reject(new Error('Aborted'));
        };
        request.signal?.addEventListener('abort', onAbort, { once: true });
      });

    // At most 1 fast retry only if the first attempt failed quickly (< 6s elapsed).
    // If upstream already stalled, bubble immediately so AgentCore can fail over to an alternate model.
    const withTransientRetry = async <T>(fn: () => Promise<T>): Promise<T> => {
      try {
        return await fn();
      } catch (err) {
        const elapsed = Date.now() - start;
        if (request.signal?.aborted || !isTransientOverload(err) || elapsed > 6_000) {
          throw err;
        }
        await sleepWithSignal(450);
        return await fn();
      }
    };

    const normalizeTimeoutError = (err: unknown): Error => {
      if (request.signal?.aborted) {
        return err instanceof Error ? err : new Error('Aborted');
      }
      const raw = err instanceof Error ? err.message : String(err ?? '');
      const name = err instanceof Error ? err.name : '';
      if (name === 'AbortError' || name === 'TimeoutError' || /this operation was aborted/i.test(raw)) {
        return new Error(
          `Model request timed out after ${Math.round(requestTimeoutMs / 1000)}s while waiting for ${modelName}.`
        );
      }
      return err instanceof Error ? err : new Error(raw || 'Gemini API request failed.');
    };

    if ((request.onTextDelta || request.onThoughtDelta) && request.model.capabilities.streaming !== false) {
      let stream: Awaited<ReturnType<typeof ai.models.generateContentStream>>;
      try {
        stream = await withTransientRetry(() =>
          ai.models.generateContentStream({
            model: modelName,
            contents,
            config,
          })
        );
      } catch (err) {
        throw normalizeTimeoutError(err);
      }

      let fullText = '';
      let fullThought = '';
      let thoughtStartMs: number | null = null;
      let thoughtEndMs: number | null = null;
      const fallbackFunctionCalls: Array<{ id?: string; name?: string; args?: unknown }> = [];
      const accumulatedParts: Part[] = [];
      let inputTokens = 0;
      let outputTokens = 0;
      let finishReason = 'STOP';

      try {
        for await (const chunk of stream) {
          if (request.signal?.aborted) {
            finishReason = 'ABORTED';
            break;
          }

          const chunkParts = chunk.candidates?.[0]?.content?.parts ?? [];
          if (chunkParts.length > 0) {
            for (const part of chunkParts) {
              accumulatedParts.push(part);
              if (typeof part.text === 'string' && part.text.length > 0) {
                if (part.thought === true) {
                  const now = Date.now();
                  if (thoughtStartMs === null) thoughtStartMs = now;
                  thoughtEndMs = now;
                  fullThought += part.text;
                  request.onThoughtDelta?.(part.text);
                } else {
                  fullText += part.text;
                  request.onTextDelta?.(part.text);
                }
              }
            }
          } else {
            const delta = chunk.text ?? '';
            if (delta) {
              fullText += delta;
              request.onTextDelta?.(delta);
            }
          }

          if (chunk.functionCalls && chunk.functionCalls.length > 0) {
            for (const fc of chunk.functionCalls) {
              fallbackFunctionCalls.push({ id: fc.id, name: fc.name, args: fc.args });
            }
          }
          if (chunk.candidates?.[0]?.finishReason) {
            finishReason = String(chunk.candidates[0].finishReason);
          }
          if (chunk.usageMetadata) {
            inputTokens = chunk.usageMetadata.promptTokenCount ?? inputTokens;
            outputTokens = chunk.usageMetadata.candidatesTokenCount ?? outputTokens;
          }
        }
      } catch (err) {
        if (!request.signal?.aborted) {
          throw normalizeTimeoutError(err);
        }
        finishReason = 'ABORTED';
      }

      const mergedParts = mergeGeminiStreamParts(accumulatedParts);
      const toolCalls: CanonicalToolCall[] = extractGeminiToolCalls(mergedParts, fallbackFunctionCalls);
      const rawProviderContent: Content | undefined =
        mergedParts.length > 0 ? { role: 'model', parts: mergedParts } : undefined;
      const thoughtDurationMs =
        thoughtStartMs !== null && thoughtEndMs !== null ? Math.max(100, thoughtEndMs - thoughtStartMs) : undefined;

      return {
        text: fullText,
        toolCalls,
        inputTokens,
        outputTokens,
        latencyMs: Date.now() - start,
        finishReason,
        rawProviderContent,
        rawProviderProtocol: 'gemini',
        streamed: true,
        thoughtSummary: fullThought.trim() || undefined,
        thoughtDurationMs,
      };
    }

    let response: Awaited<ReturnType<typeof ai.models.generateContent>>;
    try {
      response = await withTransientRetry(() =>
        ai.models.generateContent({
          model: modelName,
          contents,
          config,
        })
      );
    } catch (err) {
      throw normalizeTimeoutError(err);
    }

    const rawCandidateContent = response.candidates?.[0]?.content;
    const rawParts = mergeGeminiStreamParts(rawCandidateContent?.parts ?? []);
    const thoughtSummary = rawParts
      .filter((p) => p.thought === true && typeof p.text === 'string')
      .map((p) => p.text)
      .join('')
      .trim();

    const toolCalls: CanonicalToolCall[] = extractGeminiToolCalls(rawParts, response.functionCalls ?? []);

    return {
      text: response.text ?? '',
      toolCalls,
      inputTokens: response.usageMetadata?.promptTokenCount ?? 0,
      outputTokens: response.usageMetadata?.candidatesTokenCount ?? 0,
      latencyMs: Date.now() - start,
      finishReason: String(response.candidates?.[0]?.finishReason ?? 'STOP'),
      rawProviderContent: rawParts.length > 0 ? { role: 'model', parts: rawParts } : rawCandidateContent,
      rawProviderProtocol: 'gemini',
      streamed: false,
      thoughtSummary: thoughtSummary || undefined,
    };
  }
}
