import type {
  AgentRole,
  ModelDefinition,
  ProviderWithStatus,
  RoutingDecision,
  RoutingMode,
  RoutingPolicy,
} from './types';
import { isFreeOnlyEligibleClassification } from './freeFinder/classifier';
import {
  getIneligibleChatModelReason,
  isChatEligibleModelId,
  isSlowOrReasoningModel,
} from './providers/modelClassification';

export type TaskRoutingTier = 'planning' | 'fast_execution' | 'deep_debug';

export interface RouteRequest {
  role: AgentRole;
  taskTier?: TaskRoutingTier;
  requireToolCalling?: boolean;
  minContextTokens?: number;
  requireReasoning?: boolean;
  modeOverride?: RoutingMode;
  manualModelIdOverride?: string | null;
  excludeProviderIds?: Set<string>;
  excludeModelIds?: Set<string>;
  exhaustedProviderIds?: Set<string>;
}

interface Candidate {
  model: ModelDefinition;
  provider: ProviderWithStatus;
  score: number;
}

/**
 * Strictly validates whether a (model, provider) pair is eligible under Free Only mode.
 *
 * Fail-closed guarantees:
 * - Only RECURRING_FREE, FREE_QUOTA, FREE_MODEL, or LOCAL_SELF_HOSTED are eligible.
 * - TRIAL, PROMOTIONAL_CREDIT, PAID, UNVERIFIED, DISCONTINUED, and untagged cloud models are REJECTED.
 * - Any cloud model with missing or positive (> 0) input/output cost is REJECTED.
 * - Exhausted, discontinued, unverified, or requires_paid_plan models are REJECTED.
 */
export function isCandidateVerifiedFree(model: ModelDefinition, provider: ProviderWithStatus): boolean {
  if (provider.locality === 'local') {
    return model.availabilityStatus !== 'discontinued' && model.availabilityStatus !== 'exhausted';
  }

  if (!isFreeOnlyEligibleClassification(model.freeClassification)) {
    return false;
  }

  if (
    model.availabilityStatus &&
    model.availabilityStatus !== 'available'
  ) {
    return false;
  }

  // Must explicitly have verified $0 input & output pricing — undefined/unknown fails closed
  if (
    model.costPer1kInputUsd === undefined ||
    model.costPer1kOutputUsd === undefined ||
    model.costPer1kInputUsd > 0 ||
    model.costPer1kOutputUsd > 0
  ) {
    return false;
  }

  return true;
}

export function selectModelForTask(
  providers: ProviderWithStatus[],
  policy: RoutingPolicy,
  req: RouteRequest
): RoutingDecision {
  const effectiveMode: RoutingMode = policy.freeOnlyEnforced
    ? 'free-only'
    : (req.modeOverride ?? policy.mode);
  const freeOnlyActive = effectiveMode === 'free-only' || Boolean(policy.freeOnlyEnforced);

  const enabledProviders = providers.filter((p) => p.enabled);

  const candidates: Candidate[] = [];

  for (const provider of enabledProviders) {
    if (req.excludeProviderIds?.has(provider.id)) continue;
    if (req.exhaustedProviderIds?.has(provider.id)) continue;

    // Enforce hard locality boundaries — NEVER silently fall back to cloud in local-only mode.
    if (effectiveMode === 'local-only' && provider.locality !== 'local') {
      continue;
    }
    if (effectiveMode === 'cloud-only' && provider.locality !== 'cloud') {
      continue;
    }
    // Cloud providers must have server-side credentials configured to be routable.
    if (provider.locality === 'cloud' && !provider.credentialConfigured) {
      continue;
    }

    for (const model of provider.models) {
      if (!model.enabled) continue;
      if (!isChatEligibleModelId(model.modelId)) continue;
      if (req.excludeModelIds?.has(model.id)) continue;
      if (req.requireToolCalling && !model.capabilities.toolCalling) continue;
      if (req.minContextTokens && model.capabilities.contextLength < req.minContextTokens) continue;
      if (req.requireReasoning && !model.capabilities.reasoning) continue;

      // Hard Free-Only gate — fail closed! Never allow paid, trial, promo-credit, or unverified models.
      if (freeOnlyActive && !isCandidateVerifiedFree(model, provider)) {
        continue;
      }

      const score = scoreCandidate(model, provider, effectiveMode, req.role, req.taskTier);
      candidates.push({ model, provider, score });
    }
  }

  if (candidates.length === 0) {
    if (freeOnlyActive) {
      throw new Error(
        'No verified free model is currently available under Free Only policy. Paid, trial, promotional-credit, exhausted, and unverified endpoints are strictly blocked. Open "Find Free Models" to connect a verified free provider or start a local runtime.'
      );
    }
    if (effectiveMode === 'local-only') {
      throw new Error(
        'No eligible local model available under local-only routing policy. Cloud fallback is strictly disabled in local-only mode. Enable or register a local model (e.g., Ollama, LM Studio, llama.cpp).'
      );
    }
    throw new Error(
      `No eligible model available for role "${req.role}" under "${effectiveMode}" routing mode. Verify that at least one enabled provider has credentials configured or a local runtime connected.`
    );
  }

  // 1. Explicit manual model override (when in manual mode or explicit override)
  // NOTE: Under Free Only mode, manual overrides MUST ALSO pass the verified-free candidate filter!
  const manualId = req.manualModelIdOverride ?? (effectiveMode === 'manual' ? policy.manualModelId : null);
  if (manualId) {
    const manualMatch = candidates.find((c) => c.model.id === manualId);
    if (manualMatch) {
      return buildDecision(
        manualMatch,
        candidates,
        effectiveMode,
        req.role,
        freeOnlyActive
          ? `Verified free manual selection (${manualMatch.model.displayName} · ${manualMatch.model.freeClassification ?? 'LOCAL_SELF_HOSTED'}).`
          : `Explicit manual model selection (${manualMatch.model.displayName}).`
      );
    }
    if (freeOnlyActive) {
      throw new Error(
        `Requested model override "${manualId}" is blocked by Free Only policy (not verified recurring-free/free-quota/free-model/local or currently exhausted). Refusing to fall back to paid inference.`
      );
    }
    // Check if the user explicitly picked a non-chat/specialized endpoint (e.g. PII extraction NIM)
    const rawRequested = enabledProviders
      .flatMap((p) => p.models)
      .find((m) => m.id === manualId);
    if (rawRequested) {
      const ineligibleReason = getIneligibleChatModelReason(rawRequested.modelId);
      if (ineligibleReason && effectiveMode === 'manual') {
        throw new Error(
          `Model "${rawRequested.displayName}" cannot be used for chat or coding because it is a ${ineligibleReason}. Select a chat/coding model instead.`
        );
      }
    }
  }

  // 2. Role-specific override from routing policy (still subject to locality, Free Only & capability filters!)
  const roleModelId = policy.roleOverrides[req.role];
  if (roleModelId) {
    const roleMatch = candidates.find((c) => c.model.id === roleModelId);
    if (roleMatch) {
      return buildDecision(
        roleMatch,
        candidates,
        effectiveMode,
        req.role,
        `Assigned by role routing matrix for ${req.role} (${roleMatch.model.displayName}).`
      );
    }
  }

  // 3. Rank remaining candidates by policy score
  candidates.sort((a, b) => b.score - a.score);
  const top = candidates[0];
  const reasonParts = [
    `Selected ${top.model.displayName} via ${top.provider.name} (${top.provider.locality})`,
    `mode=${effectiveMode}`,
    `coding=${top.model.codingScore}`,
    `toolReliability=${top.model.toolReliability}`,
  ];
  if (freeOnlyActive) {
    reasonParts.push(`freeTier=${top.model.freeClassification ?? 'LOCAL_SELF_HOSTED'}`);
  }
  if (req.requireToolCalling) {
    reasonParts.push('toolCalling=verified');
  }

  return buildDecision(top, candidates, effectiveMode, req.role, reasonParts.join(' · '));
}

function scoreCandidate(
  model: ModelDefinition,
  provider: ProviderWithStatus,
  mode: RoutingMode,
  role: AgentRole,
  taskTier?: TaskRoutingTier
): number {
  const inputCost = model.costPer1kInputUsd ?? (provider.locality === 'local' ? 0 : 0.002);
  const outputCost = model.costPer1kOutputUsd ?? (provider.locality === 'local' ? 0 : 0.008);
  const blendedCost = inputCost * 0.4 + outputCost * 0.6;
  const isSlowModel = isSlowOrReasoningModel(model.modelId, model.capabilities);
  const latencyPenalty = Math.min(20, (model.avgLatencyMs ?? 800) / 150);
  const healthBonus = provider.lastStatus === 'healthy' ? 12 : provider.lastStatus === 'error' ? -25 : 0;

  const isReasoningHeavy =
    taskTier === 'planning' ||
    taskTier === 'deep_debug' ||
    role === 'planner' ||
    role === 'architect' ||
    role === 'debugger' ||
    role === 'security_reviewer';
  const reasoningBonus = isReasoningHeavy && model.capabilities.reasoning ? 10 : 0;
  const toolBonus = model.capabilities.toolCalling ? model.toolReliability * 0.35 : -30;

  if (taskTier === 'fast_execution') {
    const effectiveLatencyMs = Math.max(
      model.avgLatencyMs ?? 900,
      isSlowModel && (!model.avgLatencyMs || model.avgLatencyMs < 1500) ? 9_500 : 0
    );
    const fastLatencyPenalty = Math.min(48, effectiveLatencyMs / 280);
    const tinyModelPenalty = model.codingScore < 76 || model.toolReliability < 76 ? -28 : 0;
    const fastBonus = !isSlowModel && effectiveLatencyMs <= 3500 ? 10 : 0;
    const tierPreference =
      mode === 'free-only'
        ? model.freeClassification === 'LOCAL_SELF_HOSTED'
          ? 12
          : model.freeClassification === 'RECURRING_FREE'
            ? 10
            : 6
        : 0;
    const costScore = mode === 'cost-efficient' ? Math.max(0, 40 - blendedCost * 10000) : 0;
    return (
      tierPreference +
      costScore +
      fastBonus +
      model.codingScore * 0.55 +
      toolBonus +
      healthBonus +
      (model.capabilities.parallelToolCalls ? 5 : 0) +
      tinyModelPenalty -
      fastLatencyPenalty
    );
  }

  if (mode === 'free-only') {
    const tierPreference =
      model.freeClassification === 'LOCAL_SELF_HOSTED'
        ? 14
        : model.freeClassification === 'RECURRING_FREE'
          ? 12
          : model.freeClassification === 'FREE_QUOTA'
            ? 8
            : 5;
    return tierPreference + model.codingScore * 0.6 + toolBonus + reasoningBonus + healthBonus - latencyPenalty * 0.25;
  }

  if (mode === 'cost-efficient') {
    const costScore = Math.max(0, 60 - blendedCost * 12000);
    return costScore + model.codingScore * 0.45 + toolBonus + healthBonus - latencyPenalty * 0.4;
  }

  if (mode === 'local-only') {
    return model.codingScore * 0.6 + toolBonus + reasoningBonus + healthBonus - latencyPenalty * 0.3;
  }

  // best-available / cloud-only / manual fallback
  return (
    model.codingScore * 0.65 +
    toolBonus +
    reasoningBonus +
    healthBonus +
    (model.capabilities.parallelToolCalls ? 4 : 0) -
    latencyPenalty * 0.25
  );
}

function buildDecision(
  chosen: Candidate,
  allCandidates: Candidate[],
  mode: RoutingMode,
  role: AgentRole,
  reason: string
): RoutingDecision {
  const fallbackChain = allCandidates
    .filter((c) => c.model.id !== chosen.model.id)
    .sort((a, b) => b.score - a.score)
    .slice(0, 3)
    .map((c) => `${c.model.displayName} (${c.provider.name})`);

  return {
    selectedModel: chosen.model,
    provider: chosen.provider,
    reason,
    mode,
    role,
    fallbackChain,
  };
}
