import { isChatEligibleModelId } from './providers/modelClassification';
import { selectModelForTask, type RouteRequest } from './router';
import type {
  ModelDefinition,
  ProviderWithStatus,
  RoutingDecision,
  RoutingPolicy,
} from './types';

export interface SelfHealingRouteInput {
  providers: ProviderWithStatus[];
  policy: RoutingPolicy;
  request: RouteRequest;
  cooldownUntilByModelId?: Map<string, number>;
  exhaustedUntilByProviderId?: Map<string, number>;
  nowMs?: number;
}

export interface SelfHealingRouteResult {
  decision: RoutingDecision;
  healed: boolean;
  healedReason: string | null;
  waitBeforeUseMs: number;
  clearedProviderQuotaIds: string[];
  clearedModelCooldownIds: string[];
  autoEnabledModels: ModelDefinition[];
}

/**
 * Normalizes common LLM argument-name aliases before executing a tool so minor schema
 * hallucinations (e.g. `file_path` instead of `path`, `cmd` instead of `command`)
 * succeed automatically instead of causing tool errors.
 */
export function normalizeToolArguments(
  toolName: string,
  rawArgs: Record<string, unknown> | null | undefined
): Record<string, unknown> {
  const args: Record<string, unknown> = rawArgs && typeof rawArgs === 'object' ? { ...rawArgs } : {};

  if (['read_file', 'write_file', 'edit_file', 'delete_file', 'git_diff'].includes(toolName)) {
    if (!args.path) {
      const alias = args.file_path ?? args.filePath ?? args.filename ?? args.file ?? args.target;
      if (typeof alias === 'string' && alias.trim()) {
        args.path = alias;
      }
    }
  }

  if (toolName === 'write_file') {
    if (args.content === undefined) {
      const alias = args.code ?? args.text ?? args.body ?? args.data ?? args.file_content;
      if (typeof alias === 'string') {
        args.content = alias;
      }
    }
  }

  if (toolName === 'edit_file') {
    if (args.oldText === undefined) {
      const alias = args.old_text ?? args.old_string ?? args.oldString ?? args.search ?? args.targetContent;
      if (typeof alias === 'string') args.oldText = alias;
    }
    if (args.newText === undefined) {
      const alias = args.new_text ?? args.new_string ?? args.newString ?? args.replace ?? args.replacementContent;
      if (typeof alias === 'string') args.newText = alias;
    }
  }

  if (toolName === 'run_command' || toolName === 'open_browser_preview') {
    if (!args.command) {
      const alias = args.cmd ?? args.script ?? args.shell_command;
      if (typeof alias === 'string' && alias.trim()) {
        args.command = alias;
      }
    }
  }

  if (toolName === 'list_files') {
    if (!args.directory) {
      const alias = args.dir ?? args.path ?? args.folder;
      if (typeof alias === 'string' && alias.trim()) {
        args.directory = alias;
      }
    }
  }

  if (toolName === 'search_code' || toolName === 'search_web' || toolName === 'search_github') {
    if (!args.query) {
      const alias = args.pattern ?? args.search ?? args.q ?? args.text;
      if (typeof alias === 'string' && alias.trim()) {
        args.query = alias;
      }
    }
  }

  if (toolName === 'update_plan' && typeof args.steps === 'string') {
    try {
      const parsed = JSON.parse(args.steps);
      if (Array.isArray(parsed)) args.steps = parsed;
    } catch {
      // Leave as-is if not JSON
    }
  }

  return args;
}

/**
 * Appends a concise, actionable `[Auto-Fix Hint]` to failed tool output so the agent
 * automatically diagnoses and fixes the issue in the next turn instead of stopping or
 * asking the user to fix it manually.
 */
export function attachToolAutoFixHint(toolName: string, output: string): string {
  const lower = output.toLowerCase();
  if (lower.includes('[auto-fix hint]')) return output;

  let hint = '';
  if (toolName === 'edit_file' && /(not found|did not match|could not find|target|oldtext)/i.test(output)) {
    hint =
      'The target snippet did not match the file contents verbatim. Call read_file on this file to check exact lines, then re-apply edit_file (or write_file) automatically.';
  } else if (/(enoent|no such file or directory|does not exist|not found)/i.test(output) && ['read_file', 'edit_file', 'list_files', 'delete_file'].includes(toolName)) {
    hint =
      'Path does not exist. Call list_files on the parent folder to verify exact names or create the missing file/folder automatically.';
  } else if (/(cannot find module|module_not_found|modulenotfounderror|no module named|cannot resolve|err_module_not_found)/i.test(output)) {
    hint =
      'A dependency or import is missing. Install the required package automatically (npm install / pip install) or correct the import path, then re-run verification.';
  } else if (/(eaddrinuse|address already in use)/i.test(output)) {
    hint =
      'The requested port is already in use. Re-run with a different port or omit the port in open_browser_preview to auto-select a free port.';
  } else if (/(error ts\d+|syntaxerror|typeerror|referenceerror|indentationerror|eslint|pytest|failed\s+\d+)/i.test(output)) {
    hint =
      'Build/typecheck/test error detected. Inspect the exact file and line above, patch the code automatically, and re-run verification until it passes.';
  } else if (/(timed out|etimedout)/i.test(output)) {
    hint =
      'Command timed out. If this is a long-running dev server, launch it with open_browser_preview instead of run_command; otherwise narrow the command scope and retry.';
  }

  if (!hint) return output;
  return `${output}\n\n[Auto-Fix Hint]: ${hint}`;
}

/**
 * Multi-stage autonomous model selection with built-in self-healing:
 * 1. Normal routing respecting cooldowns and exhausted providers.
 * 2. Drops stale/ineligible manual model overrides if they block selection.
 * 3. Relaxes expired/all-blocked model cooldowns (waiting briefly if expiring within 25s).
 * 4. Half-open circuit breaker probe: if ALL configured providers are locked in `exhaustedProviderIds`
 *    (e.g. after transient 429 bursts), automatically unblocks the soonest-expiring provider so
 *    ShreyX Code recovers automatically instead of throwing "No eligible model available".
 * 5. Relaxes `requireToolCalling` when discovered models weren't flagged as tool-capable.
 * 6. Auto-enables the strongest chat-eligible model on an enabled configured provider if all
 *    models on that provider were accidentally disabled.
 */
export function selectModelWithSelfHealing(input: SelfHealingRouteInput): SelfHealingRouteResult {
  const {
    providers,
    policy,
    request,
    cooldownUntilByModelId = new Map<string, number>(),
    exhaustedUntilByProviderId = new Map<string, number>(),
    nowMs = Date.now(),
  } = input;

  // Stage 1: Standard routing
  try {
    const decision = selectModelForTask(providers, policy, request);
    return {
      decision,
      healed: false,
      healedReason: null,
      waitBeforeUseMs: 0,
      clearedProviderQuotaIds: [],
      clearedModelCooldownIds: [],
      autoEnabledModels: [],
    };
  } catch (primaryErr) {
    const effectiveMode = policy.freeOnlyEnforced ? 'free-only' : (request.modeOverride ?? policy.mode);
    const freeOnlyActive = effectiveMode === 'free-only' || Boolean(policy.freeOnlyEnforced);

    // Stage 2: Drop stale/blocked manual model override (unless strictly refused by Free Only when no free models exist)
    if (request.manualModelIdOverride) {
      try {
        const decision = selectModelForTask(providers, policy, {
          ...request,
          manualModelIdOverride: null,
        });
        return {
          decision,
          healed: true,
          healedReason: `Selected model was temporarily unavailable — automatically switched to ${decision.selectedModel.displayName} (${decision.provider.name}).`,
          waitBeforeUseMs: 0,
          clearedProviderQuotaIds: [],
          clearedModelCooldownIds: [],
          autoEnabledModels: [],
        };
      } catch {
        // Continue to next recovery stage
      }
    }

    // Stage 3: All remaining models were only in per-model cooldowns -> clear soonest / short cooldowns
    if (request.excludeModelIds && request.excludeModelIds.size > 0) {
      try {
        const decision = selectModelForTask(providers, policy, {
          ...request,
          manualModelIdOverride: null,
          excludeModelIds: undefined,
        });
        const until = cooldownUntilByModelId.get(decision.selectedModel.id) ?? 0;
        const remainingMs = until > nowMs ? Math.min(20_000, until - nowMs) : 0;
        return {
          decision,
          healed: true,
          healedReason:
            remainingMs > 1_000
              ? `All models were cooling down — auto-recovering with ${decision.selectedModel.displayName} in ${Math.ceil(remainingMs / 1000)}s.`
              : `Cleared stale model cooldown and auto-recovered with ${decision.selectedModel.displayName}.`,
          waitBeforeUseMs: remainingMs,
          clearedProviderQuotaIds: [],
          clearedModelCooldownIds: [decision.selectedModel.id],
          autoEnabledModels: [],
        };
      } catch {
        // Continue to Stage 4
      }
    }

    // Stage 4: Half-open circuit breaker probe when ALL configured providers are in `exhaustedProviderIds`
    if (request.exhaustedProviderIds && request.exhaustedProviderIds.size > 0) {
      const sortedExhausted = Array.from(request.exhaustedProviderIds).sort((a, b) => {
        const untilA = exhaustedUntilByProviderId.get(a) ?? 0;
        const untilB = exhaustedUntilByProviderId.get(b) ?? 0;
        return untilA - untilB;
      });

      for (const probeProviderId of sortedExhausted) {
        const reducedExhausted = new Set(request.exhaustedProviderIds);
        reducedExhausted.delete(probeProviderId);
        try {
          const decision = selectModelForTask(providers, policy, {
            ...request,
            manualModelIdOverride: null,
            excludeModelIds: undefined,
            exhaustedProviderIds: reducedExhausted,
          });
          return {
            decision,
            healed: true,
            healedReason: `All providers were in rate-limit cooldown — automatically probing ${decision.provider.name} (${decision.selectedModel.displayName}) to resume.`,
            waitBeforeUseMs: 1_500,
            clearedProviderQuotaIds: [decision.provider.id],
            clearedModelCooldownIds: [decision.selectedModel.id],
            autoEnabledModels: [],
          };
        } catch {
          // Try next exhausted provider
        }
      }

      // If single-provider probe still failed (e.g. combined with manual override or tool capability), clear all exhausted probes
      try {
        const decision = selectModelForTask(providers, policy, {
          ...request,
          manualModelIdOverride: null,
          excludeModelIds: undefined,
          exhaustedProviderIds: undefined,
        });
        return {
          decision,
          healed: true,
          healedReason: `Reset stale provider cooldowns and automatically resumed on ${decision.selectedModel.displayName} (${decision.provider.name}).`,
          waitBeforeUseMs: 1_500,
          clearedProviderQuotaIds: Array.from(request.exhaustedProviderIds),
          clearedModelCooldownIds: [decision.selectedModel.id],
          autoEnabledModels: [],
        };
      } catch {
        // Continue to Stage 5
      }
    }

    // Stage 5: Relax `requireToolCalling` when configured providers have chat models whose tool-calling metadata wasn't marked
    if (request.requireToolCalling) {
      try {
        const decision = selectModelForTask(providers, policy, {
          ...request,
          requireToolCalling: false,
          manualModelIdOverride: null,
          excludeModelIds: undefined,
          exhaustedProviderIds: undefined,
        });
        return {
          decision,
          healed: true,
          healedReason: `Automatically selected ${decision.selectedModel.displayName} (${decision.provider.name}) after relaxing strict tool-capability metadata filter.`,
          waitBeforeUseMs: 0,
          clearedProviderQuotaIds: request.exhaustedProviderIds ? Array.from(request.exhaustedProviderIds) : [],
          clearedModelCooldownIds: [],
          autoEnabledModels: [],
        };
      } catch {
        // Continue to Stage 6
      }
    }

    // Stage 6: Auto-enable top chat-eligible model if an enabled configured provider had all models toggled off
    if (!freeOnlyActive) {
      const clonedProviders: ProviderWithStatus[] = providers.map((p) => ({
        ...p,
        models: p.models.map((m) => ({ ...m })),
      }));
      const reEnabled: ModelDefinition[] = [];
      for (const prov of clonedProviders) {
        if (!prov.enabled) continue;
        if (effectiveMode === 'local-only' && prov.locality !== 'local') continue;
        if (effectiveMode === 'cloud-only' && prov.locality !== 'cloud') continue;
        if (prov.locality === 'cloud' && !prov.credentialConfigured) continue;
        const hasEnabledChat = prov.models.some((m) => m.enabled && isChatEligibleModelId(m.modelId));
        if (!hasEnabledChat) {
          const bestDisabled = prov.models
            .filter((m) => isChatEligibleModelId(m.modelId))
            .sort((a, b) => (b.codingScore ?? 0) - (a.codingScore ?? 0))[0];
          if (bestDisabled) {
            bestDisabled.enabled = true;
            reEnabled.push(bestDisabled);
          }
        }
      }
      if (reEnabled.length > 0) {
        try {
          const decision = selectModelForTask(clonedProviders, policy, {
            ...request,
            requireToolCalling: false,
            manualModelIdOverride: null,
            excludeModelIds: undefined,
            exhaustedProviderIds: undefined,
          });
          return {
            decision,
            healed: true,
            healedReason: `Auto-enabled ${decision.selectedModel.displayName} on ${decision.provider.name} to recover automatically.`,
            waitBeforeUseMs: 0,
            clearedProviderQuotaIds: request.exhaustedProviderIds ? Array.from(request.exhaustedProviderIds) : [],
            clearedModelCooldownIds: [],
            autoEnabledModels: reEnabled,
          };
        } catch {
          // Fall through to original error
        }
      }
    }

    throw primaryErr;
  }
}
