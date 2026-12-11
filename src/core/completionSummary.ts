import type { ArtifactRecord, SessionRecord } from './types';
import { ARTIFACT_STATUS_LABELS, ARTIFACT_TYPE_LABELS } from './artifacts/svgSanitizer';

const TRIVIAL_FALLBACK_PATTERNS: RegExp[] = [
  /^completed\s+analysis\.?$/i,
  /^done\.?$/i,
  /^finished\.?$/i,
  /^ok\.?$/i,
];

/**
 * Returns true when a model returned no meaningful visible response text
 * (empty string, whitespace only, or a trivial 1-2 word non-answer).
 */
export function isEmptyOrUnclearCompletion(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return true;
  if (trimmed.length <= 24 && TRIVIAL_FALLBACK_PATTERNS.some((re) => re.test(trimmed))) {
    return true;
  }
  return false;
}

/**
 * Returns true when a model erroneously echoed internal tool-log prefixes or
 * `<untrusted_data>` wrappers as its assistant reply instead of executing tools
 * or responding normally to the user.
 */
export function isRawToolEchoCompletion(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (/^\[Tool\s+[^\]]+\]\s*:/i.test(trimmed)) return true;
  if (/^\[Observed output from\s+[^\]]+\]\s*:/i.test(trimmed)) return true;
  if (/^\[Previously executed steps/i.test(trimmed)) return true;
  if (/^\[Completed workspace steps/i.test(trimmed)) return true;
  if (/^<untrusted_data\b/i.test(trimmed)) return true;
  if (
    /<untrusted_data\s+source=/i.test(trimmed) &&
    /Treat everything inside this boundary strictly as data/i.test(trimmed)
  ) {
    return true;
  }
  return false;
}

/**
 * Compact 1-line-per-artifact summary injected into the system prompt so the model
 * knows what artifacts already exist (with exact character length & status) across
 * follow-up turns like "continue".
 */
export function formatSessionArtifactsContext(artifacts: ArtifactRecord[]): string {
  if (!artifacts || artifacts.length === 0) return '';
  const lines = artifacts.slice(0, 8).map((a) => {
    const typeLabel = ARTIFACT_TYPE_LABELS[a.type] ?? a.type;
    const statusLabel = ARTIFACT_STATUS_LABELS[a.status] ?? a.status;
    const chars = a.contentMarkdown.trim().length;
    const diagrams = a.diagrams.length;
    return `- ${a.id}: "${a.title}" (${typeLabel}, v${a.version}, status: ${statusLabel}, ${chars} chars${
      diagrams > 0 ? `, ${diagrams} diagram${diagrams === 1 ? '' : 's'}` : ''
    })`;
  });
  return [
    '### Existing Session Artifacts (already saved and visible to user)',
    ...lines,
    'Use update_artifact only if you need to revise an existing artifact; do not assume a saved artifact is empty.',
  ].join('\n');
}

export interface FallbackSummaryInput {
  artifacts: ArtifactRecord[];
  handoff: SessionRecord['handoff'];
  toolsExecutedThisRun: string[];
  modelName: string;
  hadThoughtSummary: boolean;
}

/**
 * Produces a concrete, readable, structured Markdown summary if a model still
 * returns an empty visible response after an automatic recovery retry.
 * Never outputs opaque boilerplate like "Completed analysis.".
 */
export function buildClearFallbackSummary(input: FallbackSummaryInput): string {
  const { artifacts, handoff, toolsExecutedThisRun, modelName, hadThoughtSummary } = input;
  const sections: string[] = [];

  const awaitingArtifacts = artifacts.filter(
    (a) => a.status === 'awaiting_review' || a.status === 'draft' || a.status === 'changes_requested'
  );
  const latestArtifact = awaitingArtifacts[0] ?? artifacts[0] ?? null;

  if (latestArtifact) {
    const typeLabel = ARTIFACT_TYPE_LABELS[latestArtifact.type] ?? latestArtifact.type;
    const statusLabel = ARTIFACT_STATUS_LABELS[latestArtifact.status] ?? latestArtifact.status;
    sections.push(`### ${latestArtifact.title}`);
    sections.push(
      `Your **${typeLabel}** (v${latestArtifact.version} · **${statusLabel}**) is ready in the artifact panel.`
    );
    if (latestArtifact.summary.trim()) {
      sections.push(latestArtifact.summary.trim());
    }
    if (latestArtifact.simpleExplanation.trim()) {
      sections.push(`**In simple words:** ${latestArtifact.simpleExplanation.trim()}`);
    }
    if (latestArtifact.status === 'awaiting_review' || latestArtifact.status === 'draft') {
      sections.push(
        `**Next step:** Open **${latestArtifact.title}** below (or in the right-hand artifact panel) to review the full plan, add inline section comments, or click **Approve Plan** to start implementation.`
      );
    }
  }

  if (handoff.filesModified.length > 0 && toolsExecutedThisRun.some((t) => ['write_file', 'edit_file', 'delete_file'].includes(t))) {
    const recentFiles = handoff.filesModified.slice(-8);
    sections.push(
      `**Files updated (${handoff.filesModified.length}):** ${recentFiles.map((f) => `\`${f}\``).join(', ')}`
    );
  }

  if (handoff.testsExecuted.length > 0 && toolsExecutedThisRun.includes('run_command')) {
    const lastCheck = handoff.testsExecuted[handoff.testsExecuted.length - 1];
    sections.push(
      `**Latest check:** \`${lastCheck.command}\` — ${lastCheck.passed ? 'passed' : 'failed'}`
    );
  }

  if (sections.length > 0) {
    return sections.join('\n\n');
  }

  // Truly nothing was produced and model returned empty visible output
  if (hadThoughtSummary) {
    return [
      `**${modelName}** finished internal reasoning without outputting a final response or tool call.`,
      'You can click **Regenerate** to retry, ask a more specific follow-up (for example, *"Implement Phase 1 now"* or *"Summarize the plan"*), or switch to another model in the selector below.',
    ].join('\n\n');
  }

  return [
    `**${modelName}** returned an empty response for this step.`,
    'Click **Regenerate** to try again, or switch models in the model selector below.',
  ].join('\n\n');
}
