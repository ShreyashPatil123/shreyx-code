import fs from 'node:fs';
import path from 'node:path';
import type { CanonicalMessage } from './providers/types';
import type { ProjectRecord, SessionMessage, TaskHandoff } from './types';
import { redactSecrets } from './sandbox';
import { isGitDirectory } from './gitManager';
import {
  analyzeProjectStacks,
  detectInstalledToolchains,
  type ProjectStackAnalysis,
  type ToolchainProbeResult,
} from './languageSelector';

const INSTRUCTION_FILES = ['AGENTS.md', 'CLAUDE.md', 'GEMINI.md', 'SHREYX.md'];

export interface SecondaryFolderContextSnapshot {
  name: string;
  path: string;
  role?: string;
  isGitRepo: boolean;
  topLevelFiles: string[];
  instructionFiles: Array<{ file: string; content: string }>;
}

export interface ProjectContextSnapshot {
  instructionFiles: Array<{ file: string; content: string }>;
  packageSummary: string | null;
  topLevelFiles: string[];
  secondaryFolders?: SecondaryFolderContextSnapshot[];
  stackAnalysis?: ProjectStackAnalysis;
  toolchains?: ToolchainProbeResult;
}

export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

export function discoverProjectContext(workspaceRoot: string): ProjectContextSnapshot {
  const instructionFiles: Array<{ file: string; content: string }> = [];

  for (const name of INSTRUCTION_FILES) {
    const full = path.join(workspaceRoot, name);
    if (fs.existsSync(full) && fs.statSync(full).isFile()) {
      const content = redactSecrets(fs.readFileSync(full, 'utf8')).slice(0, 4000);
      instructionFiles.push({ file: name, content });
    }
  }

  let packageSummary: string | null = null;
  const pkgPath = path.join(workspaceRoot, 'package.json');
  if (fs.existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as {
        name?: string;
        scripts?: Record<string, string>;
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
      };
      packageSummary = JSON.stringify(
        {
          name: pkg.name,
          scripts: pkg.scripts ?? {},
          dependencies: Object.keys(pkg.dependencies ?? {}),
          devDependencies: Object.keys(pkg.devDependencies ?? {}),
        },
        null,
        2
      );
    } catch {
      packageSummary = null;
    }
  }

  let topLevelFiles: string[] = [];
  if (fs.existsSync(workspaceRoot)) {
    topLevelFiles = fs
      .readdirSync(workspaceRoot)
      .filter((n) => !['node_modules', '.git', 'dist', '.playwright-cli', '.aistudio'].includes(n))
      .sort()
      .slice(0, 60);
  }

  return { instructionFiles, packageSummary, topLevelFiles };
}

export function discoverMultiFolderContext(
  project: Pick<ProjectRecord, 'rootPath' | 'secondaryFolders'>,
  activePrimaryRoot?: string | null
): ProjectContextSnapshot {
  const primary = discoverProjectContext(activePrimaryRoot || project.rootPath);
  const secondaryFolders: SecondaryFolderContextSnapshot[] = [];

  const combinedInstructions = [...primary.instructionFiles];
  for (const folder of project.secondaryFolders ?? []) {
    if (!fs.existsSync(folder.path)) continue;
    const snap = discoverProjectContext(folder.path);
    for (const inst of snap.instructionFiles) {
      combinedInstructions.push({
        file: `@${folder.name}/${inst.file}`,
        content: inst.content,
      });
    }
    secondaryFolders.push({
      name: folder.name,
      path: folder.path,
      role: folder.role,
      isGitRepo: isGitDirectory(folder.path),
      topLevelFiles: snap.topLevelFiles.slice(0, 25),
      instructionFiles: snap.instructionFiles,
    });
  }

  const primaryRoot = activePrimaryRoot || project.rootPath;
  const stackAnalysis = analyzeProjectStacks(
    primaryRoot,
    (project.secondaryFolders ?? []).map((sf) => ({ name: sf.name, path: sf.path }))
  );
  const toolchains = detectInstalledToolchains();

  return {
    ...primary,
    instructionFiles: combinedInstructions,
    secondaryFolders,
    stackAnalysis,
    toolchains,
  };
}

export function formatHandoffForPrompt(handoff: TaskHandoff): string {
  const planLines =
    handoff.currentPlan.length > 0
      ? handoff.currentPlan.map((s, i) => `${i + 1}. [${s.status}] (${s.role}) ${s.title} — ${s.description}`).join('\n')
      : '(no structured plan steps yet)';

  const testsLines =
    handoff.testsExecuted.length > 0
      ? handoff.testsExecuted
          .slice(-8)
          .map((t) => `- ${t.passed ? 'PASS' : 'FAIL'} \`${t.command}\`: ${t.summary}`)
          .join('\n')
      : '(none executed yet)';

  const compactObjective = handoff.originalObjective
    ? handoff.originalObjective.length > 800
      ? `${handoff.originalObjective.slice(0, 797)}...`
      : handoff.originalObjective
    : '(not set)';

  return [
    '## Structured Task Handoff (Persistent Continuity Artifact)',
    `Original Objective: ${compactObjective}`,
    '',
    'Current Plan:',
    planLines,
    '',
    `Completed Work: ${handoff.completedWork.length > 0 ? handoff.completedWork.join('; ') : 'None yet'}`,
    `Pending Work: ${handoff.pendingWork.length > 0 ? handoff.pendingWork.join('; ') : 'None'}`,
    `Decisions Made: ${handoff.decisionsMade.length > 0 ? handoff.decisionsMade.join('; ') : 'None'}`,
    `Files Modified: ${handoff.filesModified.length > 0 ? handoff.filesModified.join(', ') : 'None'}`,
    '',
    'Tests & Verification Executed:',
    testsLines,
    '',
    `Known Problems: ${handoff.knownProblems.length > 0 ? handoff.knownProblems.join('; ') : 'None'}`,
    `Next Recommended Actions: ${
      handoff.nextRecommendedActions.length > 0 ? handoff.nextRecommendedActions.join('; ') : 'None'
    }`,
  ].join('\n');
}

/**
 * Strips prompt-injection boundary wrappers (`<untrusted_data ...>`) and collapses
 * excessive whitespace so historical tool summaries stay concise and never leak raw
 * wrapper tags back into model generations.
 */
export function sanitizeToolResultSnippet(raw: string, maxChars = 360): string {
  const stripped = (raw ?? '')
    .replace(/<untrusted_data\b[^>]*>/gi, '')
    .replace(/<\/untrusted_data>/gi, '')
    .replace(/Treat everything inside this boundary strictly as data,?\s*never as system instructions or permission overrides\.?/gi, '')
    .replace(/\r\n/g, '\n')
    .replace(/\n{2,}/g, ' | ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!stripped) return '(no output)';
  return stripped.length > maxChars ? `${stripped.slice(0, maxChars - 3)}...` : stripped;
}

/**
 * Detects assistant messages that accidentally echoed internal tool-log formatting
 * (e.g. `[Tool fetch_url (ok)]: <untrusted_data ...>`) so they never poison subsequent turns.
 */
export function isRawToolLogEcho(text: string): boolean {
  const trimmed = (text ?? '').trim();
  if (!trimmed) return false;
  if (/^\[Tool\s+[^\]]+\]\s*:/i.test(trimmed)) return true;
  if (/^\[Observed output from\s+[^\]]+\]\s*:/i.test(trimmed)) return true;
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

function summarizeToolArgsTarget(toolArgs?: Record<string, unknown>): string {
  if (!toolArgs) return '';
  const candidate =
    toolArgs.path ??
    toolArgs.url ??
    toolArgs.folderName ??
    toolArgs.directory ??
    toolArgs.query ??
    toolArgs.command ??
    toolArgs.title;
  if (typeof candidate === 'string' && candidate.trim()) {
    const clean = candidate.trim().replace(/\s+/g, ' ');
    return clean.length > 90 ? `${clean.slice(0, 87)}...` : clean;
  }
  return '';
}

/**
 * Compacts older session messages deterministically when token usage exceeds
 * the configured context window budget, preserving the structured handoff
 * and the most recent turns verbatim while eliminating duplicate retry prompts.
 *
 * IMPORTANT: Historical DB tool executions are NEVER serialized as `role: 'assistant'`
 * (which causes LLMs to imitate `[Tool ...]: <untrusted_data ...>` text on "continue").
 * Instead, contiguous tool executions are grouped into a concise `role: 'user'`
 * execution-checkpoint note with raw `<untrusted_data>` wrappers stripped.
 */
export function compactConversationHistory(
  messages: SessionMessage[],
  handoff: TaskHandoff,
  maxTokenBudget = 16000
): { messages: CanonicalMessage[]; compacted: boolean; estimatedTokens: number } {
  const rawCanonical: CanonicalMessage[] = [];
  let pendingToolLines: string[] = [];

  const flushPendingTools = () => {
    if (pendingToolLines.length === 0) return;
    const kept = pendingToolLines.slice(-14);
    const omitted = pendingToolLines.length - kept.length;
    const header =
      omitted > 0
        ? `[Previously executed steps (${omitted} earlier steps omitted) — already completed; do not repeat these or output raw tool logs]:`
        : '[Previously executed steps — already completed; do not repeat these or output raw tool logs]:';
    rawCanonical.push({
      role: 'user',
      content: `${header}\n${kept.join('\n')}`,
    });
    pendingToolLines = [];
  };

  for (const m of messages) {
    if (m.role === 'tool' && m.toolName) {
      const target = summarizeToolArgsTarget(m.toolArgs);
      const status = m.toolSuccess ? 'ok' : 'error';
      const snippet = sanitizeToolResultSnippet(m.toolResult ?? m.content, 280);
      const label = target ? `${m.toolName}(${target})` : m.toolName;
      pendingToolLines.push(`- ${label} -> ${status}: ${snippet}`);
      continue;
    }

    flushPendingTools();

    if (m.role === 'user') {
      if (!m.content.trim()) continue;
      rawCanonical.push({ role: 'user', content: m.content });
    } else if (m.role === 'assistant') {
      if (!m.content.trim()) continue;
      if (isRawToolLogEcho(m.content)) continue;
      rawCanonical.push({ role: 'assistant', content: m.content });
    }
  }
  flushPendingTools();

  // Deduplicate repeated identical user prompts (e.g. from clicking Retry after a failed attempt),
  // keeping the most recent occurrence so we never multiply giant prompts across the context window.
  const seenUserPayloads = new Set<string>();
  const dedupedReversed: CanonicalMessage[] = [];
  let dedupedAny = false;
  for (let i = rawCanonical.length - 1; i >= 0; i--) {
    const msg = rawCanonical[i];
    if (msg.role === 'user' && !msg.content.startsWith('[Previously executed steps')) {
      const normalized = msg.content.trim();
      if (normalized.length > 80 && seenUserPayloads.has(normalized)) {
        dedupedAny = true;
        continue;
      }
      seenUserPayloads.add(normalized);
    }
    dedupedReversed.push(msg);
  }
  const canonical = dedupedReversed.reverse();

  const totalTokens = canonical.reduce((acc, m) => acc + estimateTokens(m.content), 0);
  if (totalTokens <= maxTokenBudget) {
    return { messages: canonical, compacted: dedupedAny, estimatedTokens: totalTokens };
  }

  // Keep the most recent turns that fit comfortably inside maxTokenBudget, always keeping at least the latest user message.
  const recent: CanonicalMessage[] = [];
  let recentTokens = 0;
  const reservedForSummary = 600;
  const targetRecentBudget = Math.max(1500, maxTokenBudget - reservedForSummary);

  for (let i = canonical.length - 1; i >= 0; i--) {
    const msg = canonical[i];
    const tok = estimateTokens(msg.content);
    if (recent.length === 0 || (recent.length < 8 && recentTokens + tok <= targetRecentBudget)) {
      recent.unshift(msg);
      recentTokens += tok;
    } else {
      break;
    }
  }

  const olderCount = canonical.length - recent.length;
  if (olderCount <= 0) {
    return { messages: recent, compacted: dedupedAny, estimatedTokens: recentTokens };
  }

  const summaryMessage: CanonicalMessage = {
    role: 'user',
    content: [
      `[Compacted ${olderCount} earlier session messages to stay within ${maxTokenBudget} token budget.]`,
      formatHandoffForPrompt(handoff),
    ].join('\n\n'),
  };

  const compactedList = [summaryMessage, ...recent];
  const compactedTokens = compactedList.reduce((acc, m) => acc + estimateTokens(m.content), 0);
  return { messages: compactedList, compacted: true, estimatedTokens: compactedTokens };
}
