import type { ArtifactRecord, SessionRecord } from './types';

export interface AutonomousContinuationInput {
  mode: 'autonomous' | 'plan_only';
  conversationalFastPath: boolean;
  userPrompt: string;
  originalObjective: string;
  responseText: string;
  handoff: SessionRecord['handoff'];
  artifacts: ArtifactRecord[];
  toolsExecutedThisRun: string[];
  switchedModelThisRun: boolean;
  consecutiveNoToolContinuations: number;
  totalContinuationsThisRun: number;
}

export interface AutonomousContinuationDecision {
  shouldContinue: boolean;
  reason?: string;
  directive?: string;
}

const PLAN_APPROVAL_GATE_PATTERN =
  /\b(present\s+(?:the\s+)?plan\s+for\s+approval|wait\s+for\s+(?:my\s+)?approval|before\s+beginning\s+implementation|plan\s+first|do\s+not\s+implement\s+yet|get\s+approval\s+before)\b/i;

const MULTI_FILE_BUILD_OBJECTIVE_PATTERN =
  /\b(build\s+(?:a\s+)?(?:complete|full|production|entire|end-to-end)|create\s+(?:a\s+)?(?:complete|full|production|entire)|implement\s+(?:the\s+)?(?:full|complete|entire|all|platform|application|system|backend|frontend)|scaffold\s+(?:the\s+)?(?:project|app|platform|backend|frontend)|campus\s*os|full[- ]stack|continue\s+(?:building|implementing|with\s+the\s+rest)|finish\s+(?:building|implementing|the\s+rest))\b/i;

const PREMATURE_HANDBACK_PATTERNS: RegExp[] = [
  /feel\s+free\s+to\s+let\s+me\s+know\s+(?:which|what)\s+(?:part|step|feature|module|file|component)/i,
  /let\s+me\s+know\s+(?:which|what)\s+(?:part|step|feature|module|file|component|you['’]?d\s+like\s+next)/i,
  /(?:would\s+you\s+like|do\s+you\s+want)\s+me\s+to\s+(?:continue|proceed|move\s+on|implement\s+the\s+next|build\s+the\s+next)/i,
  /\b(?:shall|should)\s+I\s+(?:continue|proceed|move\s+on|go\s+ahead|start\s+on\s+the\s+next)/i,
  /\bwhich\s+(?:part|module|component|phase|step)\s+(?:would\s+you\s+like|should\s+I)\s+(?:next|start\s+with|tackle\s+next)/i,
  /\bnext\s+steps?\s*(?:we\s+can|to\s+implement|if\s+you['’]?d\s+like)/i,
];

const MICRO_STEP_NARRATION_PATTERN =
  /^(?:[✅✓]\s*)?(?:I(?:'ve| have)?\s+)?(?:created|added|wrote|updated|initialized|set\s+up)\s+`?[^\n`]{2,120}`?/i;

const WRITE_TOOLS = new Set(['write_file', 'edit_file', 'create_directory']);

/**
 * Decides whether an autonomous coding agent stopped prematurely after a partial
 * micro-step (e.g. writing 1 file after a mid-run model switch, or asking
 * "let me know which part you'd like next") and should automatically continue
 * building until the objective is actually completed and verified.
 */
export function evaluateAutonomousContinuation(
  input: AutonomousContinuationInput
): AutonomousContinuationDecision {
  const {
    mode,
    conversationalFastPath,
    userPrompt,
    originalObjective,
    responseText,
    handoff,
    artifacts,
    toolsExecutedThisRun,
    switchedModelThisRun,
    consecutiveNoToolContinuations,
    totalContinuationsThisRun,
  } = input;

  if (mode !== 'autonomous' || conversationalFastPath) {
    return { shouldContinue: false };
  }

  // Hard safety caps: never loop infinitely if model refuses to call tools
  if (consecutiveNoToolContinuations >= 1 || totalContinuationsThisRun >= 12) {
    return { shouldContinue: false };
  }

  const trimmed = responseText.trim();
  if (!trimmed) {
    return { shouldContinue: false };
  }

  // Respect explicit plan-approval gates when a plan artifact is awaiting user review
  const hasAwaitingPlanArtifact = artifacts.some(
    (a) =>
      (a.type === 'implementation_plan' || a.type === 'architecture_doc') &&
      (a.status === 'awaiting_review' || a.status === 'draft')
  );
  const promptRequestsPlanGate =
    PLAN_APPROVAL_GATE_PATTERN.test(userPrompt) || PLAN_APPROVAL_GATE_PATTERN.test(originalObjective);
  const userJustApprovedOrContinued =
    /\b(approved|proceed\s+to\s+implementation|continue|keep\s+going|start\s+implementing|go\s+ahead)\b/i.test(
      userPrompt
    );

  if (hasAwaitingPlanArtifact && promptRequestsPlanGate && !userJustApprovedOrContinued) {
    return { shouldContinue: false };
  }

  const pendingSteps = handoff.currentPlan.filter((s) => s.status === 'pending' || s.status === 'in_progress');
  const didWriteFilesThisRun = toolsExecutedThisRun.some((t) => WRITE_TOOLS.has(t));
  const didVerifyThisRun = toolsExecutedThisRun.includes('run_command');
  const objectiveText = `${originalObjective}\n${userPrompt}`;
  const isSubstantialBuild =
    MULTI_FILE_BUILD_OBJECTIVE_PATTERN.test(objectiveText) || pendingSteps.length > 0;

  const buildDirective = (why: string): string => {
    const planHint =
      pendingSteps.length > 0
        ? ` Remaining plan steps: ${pendingSteps
            .slice(0, 5)
            .map((s) => s.title)
            .join('; ')}.`
        : '';
    return [
      `[Autonomous Continuation — ${why}]:`,
      `You are running in Autonomous mode toward the user's full objective ("${originalObjective.slice(0, 220)}").`,
      'Do NOT stop after creating one or two files and do NOT ask the user "which part would you like next?".',
      'Keep implementing the remaining required modules end-to-end right now.',
      pendingSteps.length >= 2
        ? 'Since multiple independent plan steps/subsystems remain, prefer calling `delegate_subtasks` with 2-3 disjoint workers (e.g., backend vs. frontend/tests) to make parallel progress faster instead of working sequentially.'
        : null,
      'To work faster and stay within per-minute token limits, batch 3-6 independent write_file calls in a single turn whenever scaffolding related files.',
      'After implementing the core modules, run real build/test verification commands and only stop once the requested scope is complete and verified (or call ask_user_questions ONLY if genuinely blocked by an ambiguous requirement).',
      planHint,
    ]
      .filter(Boolean)
      .join(' ');
  };

  // Signal 1: Explicit hand-back phrasing ("Feel free to let me know which part you'd like next...")
  if (PREMATURE_HANDBACK_PATTERNS.some((re) => re.test(trimmed))) {
    return {
      shouldContinue: true,
      reason: 'Model asked to hand back mid-build',
      directive: buildDirective('Premature check-in detected'),
    };
  }

  // Signal 2: Unfinished steps remain in the explicit task plan
  if (pendingSteps.length > 0 && didWriteFilesThisRun) {
    return {
      shouldContinue: true,
      reason: `${pendingSteps.length} plan step${pendingSteps.length === 1 ? '' : 's'} remaining`,
      directive: buildDirective(`${pendingSteps.length} unfinished plan steps remain`),
    };
  }

  // Signal 3: Micro-step abandonment — wrote a file (or switched model mid-run) on a full build,
  // hasn't verified anything yet, and replied with a tiny 1-3 line status update for just that file
  const looksLikeSingleFileUpdate = trimmed.length <= 420 && MICRO_STEP_NARRATION_PATTERN.test(trimmed);
  if (
    isSubstantialBuild &&
    didWriteFilesThisRun &&
    !didVerifyThisRun &&
    (looksLikeSingleFileUpdate || (switchedModelThisRun && trimmed.length <= 520))
  ) {
    return {
      shouldContinue: true,
      reason: 'Single-file micro-step completed on multi-file build',
      directive: buildDirective('Only a partial file increment was completed so far'),
    };
  }

  return { shouldContinue: false };
}
