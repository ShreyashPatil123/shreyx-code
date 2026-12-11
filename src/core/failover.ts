import { STRICT_FREE_ONLY_CLASSIFICATIONS } from './freeFinder/types';
import { isChatEligibleModelId, isSlowOrReasoningModel } from './providers/modelClassification';
import type { ModelDefinition, ProviderWithStatus, RoutingMode } from './types';

export type CompletionErrorKind =
  | 'user_aborted'
  | 'timeout'
  | 'transient_network'
  | 'transient_overload'
  | 'rate_limit_tpm'
  | 'quota_daily'
  | 'payload_too_large'
  | 'tool_call_malformed'
  | 'history_protocol_mismatch'
  | 'model_incompatible'
  | 'auth'
  | 'invalid_request'
  | 'unknown';

export interface ClassifiedCompletionError {
  kind: CompletionErrorKind;
  message: string;
  retryableWithFailover: boolean;
  /** Suggested wait/cooldown for the specific model (in ms), parsed from provider message if present. */
  retryAfterMs: number | null;
  /** Whether the ENTIRE provider (not just one model) should be cooled down in persistent quota state. */
  cooldownWholeProvider: boolean;
  /** True when compacting verbose in-loop tool outputs can resolve the failure. */
  shouldCompactHistory?: boolean;
  /** True when flattening structured tool-call history to plain text can heal a provider 400 mismatch. */
  shouldFlattenHistory?: boolean;
  /** True when injecting a tool-schema correction hint helps the model recover from malformed tool output. */
  shouldInjectToolHint?: boolean;
}

/**
 * Extracts a retry delay (ms) from provider error text like:
 * - "Please try again in 28.395s"
 * - "Please try again in 2m15s"
 * - "retry after 12 seconds"
 * - "(retry after 8s)"
 */
export function parseRetryAfterMs(errMsg: string): number | null {
  const minSecMatch = /try again in\s+(\d+)m\s*(\d+(?:\.\d+)?)s/i.exec(errMsg);
  if (minSecMatch) {
    const mins = Number(minSecMatch[1]);
    const secs = Number(minSecMatch[2]);
    if (Number.isFinite(mins) && Number.isFinite(secs)) {
      return Math.round((mins * 60 + secs) * 1000);
    }
  }

  const secMatch = /(?:try again in|retry(?:\s+after|\s+in)?)\s+(\d+(?:\.\d+)?)\s*(?:s|sec|secs|second|seconds)\b/i.exec(
    errMsg
  );
  if (secMatch) {
    const secs = Number(secMatch[1]);
    if (Number.isFinite(secs) && secs >= 0) {
      return Math.round(secs * 1000);
    }
  }

  const msMatch = /(?:try again in|retry(?:\s+after|\s+in)?)\s+(\d+)\s*ms\b/i.exec(errMsg);
  if (msMatch) {
    const ms = Number(msMatch[1]);
    if (Number.isFinite(ms) && ms >= 0) {
      return ms;
    }
  }

  return null;
}

/**
 * Classifies model/provider completion errors so AgentCore can recover automatically across:
 * - user cancellations (stop immediately),
 * - Gemini thought_signature / cross-provider tool history mismatches (flatten & heal),
 * - Groq/OpenAI tool_use_failed / malformed tool calls (hint + failover),
 * - 413 payload / context overflow & per-minute TPM limits (compact + failover),
 * - 5xx / 503 overload, timeouts & network stream drops (wait/retry + failover),
 * - true daily quota exhaustion (cooldown provider + switch provider).
 */
export function classifyCompletionError(err: unknown, userAborted: boolean): ClassifiedCompletionError {
  const rawMsg = err instanceof Error ? err.message : String(err ?? 'Unknown model error');
  const errName = err instanceof Error ? err.name : '';

  if (userAborted) {
    return {
      kind: 'user_aborted',
      message: rawMsg,
      retryableWithFailover: false,
      retryAfterMs: null,
      cooldownWholeProvider: false,
    };
  }

  // Non-user-initiated abort or timeout (e.g. SDK httpOptions.timeout throwing DOMException "This operation was aborted")
  if (
    errName === 'TimeoutError' ||
    errName === 'AbortError' ||
    /this operation was aborted|timed out|timeout|ETIMEDOUT|headers timeout|DEADLINE_EXCEEDED|deadline expired/i.test(
      rawMsg
    )
  ) {
    return {
      kind: 'timeout',
      message: rawMsg,
      retryableWithFailover: true,
      retryAfterMs: 3_000,
      cooldownWholeProvider: false,
    };
  }

  // Transient network/stream disconnects & upstream 500 internal errors
  if (
    /fetch failed|ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|UND_ERR_SOCKET|socket hang up|terminated|stream ended|unexpected end of json|\b500\b|internal server error/i.test(
      rawMsg
    )
  ) {
    return {
      kind: 'transient_network',
      message: rawMsg,
      retryableWithFailover: true,
      retryAfterMs: 2_000,
      cooldownWholeProvider: false,
    };
  }

  // Payload / request too large (Groq 413 TPM single-request limit or context overflow)
  if (
    /\b413\b|request too large|payload too large|context_length_exceeded|maximum context length|tokens? exceeds? the limit|reduce the length|input token count.*exceeds/i.test(
      rawMsg
    )
  ) {
    return {
      kind: 'payload_too_large',
      message: rawMsg,
      retryableWithFailover: true,
      retryAfterMs: parseRetryAfterMs(rawMsg) ?? 10_000,
      cooldownWholeProvider: false,
      shouldCompactHistory: true,
    };
  }

  // Transient upstream overload (503 / 502 / 504 / 529 / high demand)
  if (
    /\b(502|503|504|529)\b|UNAVAILABLE|high demand|overloaded|temporarily unavailable|service unavailable|bad gateway/i.test(
      rawMsg
    )
  ) {
    return {
      kind: 'transient_overload',
      message: rawMsg,
      retryableWithFailover: true,
      retryAfterMs: parseRetryAfterMs(rawMsg) ?? 3_500,
      cooldownWholeProvider: false,
    };
  }

  // Rate limit / quota (429 / RESOURCE_EXHAUSTED)
  if (/\b429\b|rate[_\s-]*limit|too many requests|quota|exhausted|RESOURCE_EXHAUSTED/i.test(rawMsg)) {
    const retryAfterMs = parseRetryAfterMs(rawMsg);
    const isExplicitBillingOrDailyQuota =
      /\b(TPD|RPD)\b|per day|daily limit|daily quota|insufficient_quota|out of credits|credit balance|check your plan and billing|billing details/i.test(
        rawMsg
      );
    const isShortRetryableWindow = retryAfterMs !== null && retryAfterMs <= 120_000;

    // Generic 429 "Too Many Requests" / burst RPM / TPM limits (e.g. NVIDIA NIM, Groq, OpenRouter)
    // OR quota errors with a short retryAfter window are transient per-model rate limits —
    // NEVER lock out the whole provider for 15 minutes over a burst 429!
    if (!isExplicitBillingOrDailyQuota || isShortRetryableWindow) {
      return {
        kind: 'rate_limit_tpm',
        message: rawMsg,
        retryableWithFailover: true,
        retryAfterMs: retryAfterMs !== null ? Math.min(60_000, Math.max(2_000, retryAfterMs)) : 8_000,
        cooldownWholeProvider: false,
        shouldCompactHistory: /\b(TPM|ITPM|OTPM)\b|tokens per minute/i.test(rawMsg),
      };
    }

    // True billing/daily quota exhaustion -> short 2-minute circuit breaker (auto-probed if all providers cool down)
    return {
      kind: 'quota_daily',
      message: rawMsg,
      retryableWithFailover: true,
      retryAfterMs: Math.min(2 * 60 * 1000, retryAfterMs ?? 2 * 60 * 1000),
      cooldownWholeProvider: true,
    };
  }

  // Malformed model tool call output (Groq tool_use_failed / failed_generation / schema violation)
  if (
    /tool_use_failed|failed to call a function|failed_generation|tool call validation failed|invalid tool call|invalid function arguments/i.test(
      rawMsg
    )
  ) {
    return {
      kind: 'tool_call_malformed',
      message: rawMsg,
      retryableWithFailover: true,
      retryAfterMs: 1_000,
      cooldownWholeProvider: false,
      shouldInjectToolHint: true,
    };
  }

  // Cross-provider / multi-turn tool history protocol mismatches (Gemini thought_signature, orphaned tool turns, etc.)
  if (
    /thought_signature|thoughtSignature|functionCall parts|function response turn|must be a response to a preceding message with 'tool_calls'|unexpected `tool_use_id`|tool_result.*without.*tool_use|contents\.parts must not be empty|must alternate between/i.test(
      rawMsg
    )
  ) {
    return {
      kind: 'history_protocol_mismatch',
      message: rawMsg,
      retryableWithFailover: true,
      retryAfterMs: null,
      cooldownWholeProvider: false,
      shouldFlattenHistory: true,
    };
  }

  // Non-chat, extraction, decommissioned, missing, or tool-incompatible model endpoints (e.g. NVIDIA NIM HTTP 422 on gliner2-pii, HTTP 404, unsupported tools/chat)
  if (
    /invalid extraction request|check model,\s*messages,\s*labels|not a chat model|does not support chat|does not support tool|does not support function|tools? (?:are|is) not supported|model_decommissioned|model_not_found|model\s+['"`]?[^\s'"]+['"`]?\s+(?:not found|does not exist)|unsupported model|\b404\b/i.test(
      rawMsg
    )
  ) {
    return {
      kind: 'model_incompatible',
      message: rawMsg,
      retryableWithFailover: true,
      retryAfterMs: 30 * 60 * 1000,
      cooldownWholeProvider: false,
    };
  }

  // HTTP 422 Unprocessable Entity (e.g. NVIDIA NIM / vLLM validation or content-safety rejection)
  if (/\b422\b|unprocessable entity|unprocessable content/i.test(rawMsg)) {
    const isContentSafety = /content safety|safety screening|safety filter|policy violation/i.test(rawMsg);
    if (isContentSafety) {
      return {
        kind: 'model_incompatible',
        message: rawMsg,
        retryableWithFailover: true,
        retryAfterMs: 60_000,
        cooldownWholeProvider: false,
      };
    }
    const isMessageSchemaIssue = /\b(messages?|role|content|tool_calls?|tool_call_id|parameters?)\b/i.test(rawMsg);
    return {
      kind: isMessageSchemaIssue ? 'history_protocol_mismatch' : 'model_incompatible',
      message: rawMsg,
      retryableWithFailover: true,
      retryAfterMs: isMessageSchemaIssue ? null : 10 * 60 * 1000,
      cooldownWholeProvider: false,
      shouldFlattenHistory: isMessageSchemaIssue,
    };
  }

  // Authentication / permission errors
  if (/\b(401|403)\b|invalid api key|unauthorized|permission_denied|API_KEY_INVALID/i.test(rawMsg)) {
    return {
      kind: 'auth',
      message: rawMsg,
      retryableWithFailover: true,
      retryAfterMs: null,
      cooldownWholeProvider: false,
    };
  }

  if (/\b400\b|INVALID_ARGUMENT|invalid_request_error/i.test(rawMsg)) {
    const looksIncompatible = /not supported|does not exist|unsupported|not available|chat completion/i.test(rawMsg);
    return {
      kind: looksIncompatible ? 'model_incompatible' : 'invalid_request',
      message: rawMsg,
      retryableWithFailover: looksIncompatible,
      retryAfterMs: looksIncompatible ? 10 * 60 * 1000 : null,
      cooldownWholeProvider: false,
      shouldFlattenHistory: !looksIncompatible && /\b(messages?|role|content|tool_calls?)\b/i.test(rawMsg),
    };
  }

  return {
    kind: 'unknown',
    message: rawMsg,
    retryableWithFailover: true,
    retryAfterMs: 2_000,
    cooldownWholeProvider: false,
  };
}

export interface FailoverCandidate {
  provider: ProviderWithStatus;
  model: ModelDefinition;
}

/**
 * Selects the next best eligible failover model after a failure, respecting:
 * - already-tried model IDs in this turn (never loops back to a failed model),
 * - short per-model cooldowns (e.g. a single Groq model's 30s TPM bucket),
 * - exhausted whole providers,
 * - locality boundaries (local-only NEVER crosses to cloud, cloud-only NEVER crosses to local),
 * - strict Free Only enforcement,
 * - tool-calling requirements,
 * - payload-size preference (when failing over from 413/TPM, prefer larger-context or different-provider models first).
 */
export function selectNextFailoverCandidate(params: {
  providers: ProviderWithStatus[];
  currentProviderId: string;
  triedModelIds: Set<string>;
  cooldownModelIds?: Set<string>;
  exhaustedProviderIds?: Set<string>;
  requireToolCalling: boolean;
  effectiveMode: RoutingMode;
  freeOnlyActive: boolean;
  preferDifferentProvider?: boolean;
  taskTier?: 'planning' | 'fast_execution' | 'deep_debug';
}): FailoverCandidate | null {
  const {
    providers,
    currentProviderId,
    triedModelIds,
    cooldownModelIds = new Set(),
    exhaustedProviderIds = new Set(),
    requireToolCalling,
    effectiveMode,
    freeOnlyActive,
    preferDifferentProvider = false,
    taskTier,
  } = params;

  const isEligibleProvider = (p: ProviderWithStatus): boolean => {
    if (!p.enabled) return false;
    if (exhaustedProviderIds.has(p.id)) return false;
    if (effectiveMode === 'local-only' && p.locality !== 'local') return false;
    if (effectiveMode === 'cloud-only' && p.locality !== 'cloud') return false;
    if (p.locality === 'cloud' && !p.credentialConfigured) return false;
    return true;
  };

  const isEligibleModel = (p: ProviderWithStatus, m: ModelDefinition): boolean => {
    if (!m.enabled) return false;
    if (!isChatEligibleModelId(m.modelId)) return false;
    if (triedModelIds.has(m.id)) return false;
    if (cooldownModelIds.has(m.id)) return false;
    if (requireToolCalling && !m.capabilities.toolCalling) return false;
    if (freeOnlyActive && p.locality === 'cloud') {
      const hasZeroCost =
        m.costPer1kInputUsd !== undefined &&
        m.costPer1kOutputUsd !== undefined &&
        m.costPer1kInputUsd === 0 &&
        m.costPer1kOutputUsd === 0;
      const isRecurringFree = m.freeClassification ? STRICT_FREE_ONLY_CLASSIFICATIONS.has(m.freeClassification) : false;
      if (!hasZeroCost || !isRecurringFree) return false;
    }
    return true;
  };

  const sameProviderList: FailoverCandidate[] = [];
  const otherProviderList: FailoverCandidate[] = [];

  for (const p of providers) {
    if (!isEligibleProvider(p)) continue;
    for (const m of p.models) {
      if (!isEligibleModel(p, m)) continue;
      if (p.id === currentProviderId) {
        sameProviderList.push({ provider: p, model: m });
      } else {
        otherProviderList.push({ provider: p, model: m });
      }
    }
  }

  const scoreFailover = (c: FailoverCandidate): number => {
    const health = c.provider.lastStatus === 'healthy' ? 10 : c.provider.lastStatus === 'error' ? -10 : 0;
    const isSlow = isSlowOrReasoningModel(c.model.modelId, c.model.capabilities);
    if (taskTier === 'fast_execution') {
      const effectiveLatencyMs = Math.max(
        c.model.avgLatencyMs ?? 900,
        isSlow && (!c.model.avgLatencyMs || c.model.avgLatencyMs < 1500) ? 9_500 : 0
      );
      const latencyPenalty = Math.min(48, effectiveLatencyMs / 280);
      const fastBonus = !isSlow && effectiveLatencyMs <= 3500 ? 12 : 0;
      return (
        fastBonus +
        (c.model.codingScore ?? 0) * 0.55 +
        (c.model.toolReliability ?? 0) * 0.35 +
        health -
        latencyPenalty
      );
    }
    const ctxBonus = preferDifferentProvider ? Math.min(20, (c.model.capabilities.contextLength ?? 0) / 50000) : 0;
    const toolBonus = (c.model.toolReliability ?? 0) * 0.25 + (c.model.capabilities.reasoning ? 2 : 0);
    return (c.model.codingScore ?? 0) + toolBonus + health + ctxBonus;
  };

  const rank = (list: FailoverCandidate[]) => list.sort((a, b) => scoreFailover(b) - scoreFailover(a));

  rank(sameProviderList);
  rank(otherProviderList);

  if (preferDifferentProvider) {
    return otherProviderList[0] ?? sameProviderList[0] ?? null;
  }
  return sameProviderList[0] ?? otherProviderList[0] ?? null;
}

export interface CooldownRecoveryCandidate extends FailoverCandidate {
  waitMs: number;
}

/**
 * When every eligible model is temporarily in a short per-minute rate-limit cooldown
 * (e.g. all Groq free models hit their rolling 60s ITPM/TPM bucket), finds the eligible
 * model whose cooldown expires soonest so AgentCore can wait cleanly and resume instead
 * of failing the run.
 */
export function findSoonestCooldownCandidate(params: {
  providers: ProviderWithStatus[];
  cooldownUntilByModelId: Map<string, number>;
  nowMs?: number;
  maxWaitMs?: number;
  exhaustedProviderIds?: Set<string>;
  requireToolCalling: boolean;
  effectiveMode: RoutingMode;
  freeOnlyActive: boolean;
}): CooldownRecoveryCandidate | null {
  const {
    providers,
    cooldownUntilByModelId,
    nowMs = Date.now(),
    maxWaitMs = 65_000,
    exhaustedProviderIds = new Set(),
    requireToolCalling,
    effectiveMode,
    freeOnlyActive,
  } = params;

  const candidates: CooldownRecoveryCandidate[] = [];

  for (const p of providers) {
    if (!p.enabled) continue;
    if (exhaustedProviderIds.has(p.id)) continue;
    if (effectiveMode === 'local-only' && p.locality !== 'local') continue;
    if (effectiveMode === 'cloud-only' && p.locality !== 'cloud') continue;
    if (p.locality === 'cloud' && !p.credentialConfigured) continue;

    for (const m of p.models) {
      if (!m.enabled) continue;
      if (!isChatEligibleModelId(m.modelId)) continue;
      if (requireToolCalling && !m.capabilities.toolCalling) continue;
      if (freeOnlyActive && p.locality === 'cloud') {
        const hasZeroCost =
          m.costPer1kInputUsd !== undefined &&
          m.costPer1kOutputUsd !== undefined &&
          m.costPer1kInputUsd === 0 &&
          m.costPer1kOutputUsd === 0;
        const isRecurringFree = m.freeClassification ? STRICT_FREE_ONLY_CLASSIFICATIONS.has(m.freeClassification) : false;
        if (!hasZeroCost || !isRecurringFree) continue;
      }

      const until = cooldownUntilByModelId.get(m.id);
      if (until === undefined) continue;
      const remaining = Math.max(1_000, until - nowMs);
      if (remaining <= maxWaitMs) {
        candidates.push({ provider: p, model: m, waitMs: remaining });
      }
    }
  }

  if (candidates.length === 0) return null;
  candidates.sort((a, b) => {
    // Prefer the model becoming ready soonest; break near-ties (<3s) by stronger coding score
    if (Math.abs(a.waitMs - b.waitMs) > 3_000) {
      return a.waitMs - b.waitMs;
    }
    return (b.model.codingScore ?? 0) - (a.model.codingScore ?? 0);
  });
  return candidates[0];
}

/**
 * Returns true if the provider is known to have tight free-tier TPM limits (e.g. Groq on_demand 6K–12K TPM),
 * so AgentCore can keep prompt/tool payloads lean and avoid unnecessary 429s.
 */
export function isTightTpmProvider(provider: Pick<ProviderWithStatus, 'id' | 'baseUrl' | 'name'>): boolean {
  const haystack = `${provider.id} ${provider.baseUrl} ${provider.name}`.toLowerCase();
  return haystack.includes('groq');
}
