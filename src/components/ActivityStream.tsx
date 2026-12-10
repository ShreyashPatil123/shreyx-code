import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Bot,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  FileCode2,
  FileDiff,
  FolderTree,
  GitBranch,
  ListChecks,
  Loader2,
  RotateCcw,
  Search,
  ShieldAlert,
  Square,
  Terminal,
  Wrench,
  X,
} from 'lucide-react';
import type {
  ApprovalRequest,
  ArtifactRecord,
  ExecutionPhase,
  PlanStep,
  SessionMessage,
  SubagentRun,
} from '../core/types';
import { ArtifactCard } from './ArtifactCard';
import { DiagramRenderer } from './DiagramRenderer';
import type {
  FileActivityOperation,
  LiveFileActivityEvent,
  LiveProgressItem,
  LiveSessionSnapshot,
} from '../api/ecosystemClient';
import { FileTechIcon } from './ui/FileTechIcon';
import {
  describeAntigravityStep,
  formatAgentError,
  formatDurationSeconds,
  groupMessagesIntoTurns,
  parseInlineTokens,
  parseMarkdownBlocks,
  type AntigravityStepCategory,
} from '../utils/antigravityTimeline';

export type ConversationDensity = 'summary' | 'normal' | 'verbose';

interface ActivityStreamProps {
  messages: SessionMessage[];
  pendingApprovals: ApprovalRequest[];
  artifacts?: ArtifactRecord[];
  activeArtifactId?: string | null;
  planSteps: PlanStep[];
  subagents: SubagentRun[];
  isRunning: boolean;
  currentPhase: ExecutionPhase;
  iterationCount: number;
  maxIterations: number;
  density: ConversationDensity;
  liveProgress?: LiveProgressItem[];
  liveFileActivities?: LiveFileActivityEvent[];
  streamingAnswer?: LiveSessionSnapshot['streamingAnswer'];
  streamingThought?: LiveSessionSnapshot['streamingThought'];
  sseConnected?: boolean;
  onStopGeneration?: () => void;
  onRetryLastPrompt?: () => void;
  onResolveApproval: (approvalId: string, decision: 'approved' | 'denied') => void;
  onOpenFile?: (relPath: string) => void;
  onOpenReview?: () => void;
  onOpenArtifact?: (artifactId: string) => void;
  onInspectSubagent?: (subagentId: string) => void;
  streamEndRef: React.RefObject<HTMLDivElement | null>;
}

const LIVE_OP_LABELS: Record<FileActivityOperation, string> = {
  reading: 'Analyzing',
  analyzing: 'Analyzing',
  searching: 'Searching',
  editing: 'Editing',
  creating: 'Creating',
  deleting: 'Deleting',
  formatting: 'Formatting',
  testing: 'Running',
  reviewing: 'Reviewing',
};

const PHASE_LABELS: Partial<Record<ExecutionPhase, string>> = {
  understand: 'Understanding request',
  gather_context: 'Analyzing workspace',
  plan: 'Planning next steps',
  execute: 'Working',
  observe: 'Inspecting output',
  evaluate: 'Evaluating results',
  correct: 'Adjusting approach',
  verify: 'Verifying changes',
  awaiting_approval: 'Awaiting approval',
  awaiting_input: 'Waiting for your answer',
};

function getCategoryIcon(category: AntigravityStepCategory, toolName?: string) {
  if (toolName === 'list_files') return FolderTree;
  if (toolName?.startsWith('git_')) return GitBranch;
  switch (category) {
    case 'analyze':
      return FileCode2;
    case 'search':
      return Search;
    case 'edit':
      return FileDiff;
    case 'command':
      return Terminal;
    case 'plan':
      return ListChecks;
    default:
      return Wrench;
  }
}

function CopyableCodeBlock({ lang, code }: { lang: string; code: string }) {
  const [copied, setCopied] = useState(false);
  const lineCount = useMemo(() => (code ? code.split('\n').length : 0), [code]);

  const handleCopy = () => {
    void navigator.clipboard?.writeText(code);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1600);
  };

  return (
    <div className="my-3 overflow-hidden rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-code-bg)]">
      <div className="flex items-center justify-between border-b border-[var(--sx-border-subtle)] px-3.5 py-1.5 text-[11px] text-[var(--sx-text-muted)]">
        <span className="flex items-center gap-2 font-mono">
          <span>{lang || 'code'}</span>
          {lineCount > 1 && (
            <span className="text-[10.5px] opacity-70 tabular-nums">{lineCount} lines</span>
          )}
        </span>
        <button
          type="button"
          onClick={handleCopy}
          aria-label="Copy code block"
          className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 transition-colors hover:bg-[var(--sx-hover)] hover:text-[var(--sx-text-primary)]"
        >
          {copied ? (
            <Check className="h-3 w-3 text-[var(--sx-success)]" aria-hidden="true" />
          ) : (
            <Copy className="h-3 w-3" aria-hidden="true" />
          )}
          <span>{copied ? 'Copied' : 'Copy'}</span>
        </button>
      </div>
      <pre className="overflow-x-auto p-3.5 font-mono text-[12.5px] leading-[1.6] text-[var(--sx-text-secondary)]">
        {code}
      </pre>
    </div>
  );
}

function looksLikeWorkspaceFile(token: string): boolean {
  if (!token || token.includes(' ') || token.length > 140) return false;
  return /^(src|public|server|scripts|tests|app|lib|packages)\//.test(token) ||
    /^[a-zA-Z0-9_.-]+\.(ts|tsx|js|jsx|json|css|html|md|yml|yaml|sql|py|go|rs|toml)$/.test(token);
}

function InlineMarkdown({
  text,
  onOpenFile,
}: {
  text: string;
  onOpenFile?: (relPath: string) => void;
}) {
  const tokens = useMemo(() => parseInlineTokens(text), [text]);
  return (
    <>
      {tokens.map((tok, idx) => {
        switch (tok.type) {
          case 'code': {
            if (onOpenFile && looksLikeWorkspaceFile(tok.value)) {
              return (
                <button
                  key={idx}
                  type="button"
                  onClick={() => onOpenFile(tok.value)}
                  className="mx-0.5 inline-flex items-center rounded-[4px] border border-[var(--sx-border-subtle)] bg-[var(--sx-surface)] px-1.5 py-0.5 font-mono text-[12.5px] text-[var(--sx-text-primary)] transition-colors hover:border-[var(--sx-border-strong)] hover:bg-[var(--sx-hover)]"
                  title={`Open ${tok.value}`}
                >
                  {tok.value}
                </button>
              );
            }
            return (
              <code
                key={idx}
                className="mx-0.5 rounded-[4px] border border-[var(--sx-border-subtle)] bg-[var(--sx-surface)] px-1.5 py-0.5 font-mono text-[12.5px] text-[var(--sx-text-primary)]"
              >
                {tok.value}
              </code>
            );
          }
          case 'bold':
            return (
              <strong key={idx} className="font-semibold text-[var(--sx-text-primary)]">
                {tok.value}
              </strong>
            );
          case 'italic':
            return (
              <em key={idx} className="italic">
                {tok.value}
              </em>
            );
          case 'strike':
            return (
              <del key={idx} className="text-[var(--sx-text-muted)] line-through">
                {tok.value}
              </del>
            );
          case 'link':
            return (
              <a
                key={idx}
                href={tok.href}
                target="_blank"
                rel="noopener noreferrer"
                className="text-[var(--sx-info)] underline underline-offset-2 hover:opacity-85"
              >
                {tok.label}
              </a>
            );
          default:
            return <React.Fragment key={idx}>{tok.value}</React.Fragment>;
        }
      })}
    </>
  );
}

function AntigravityMarkdown({
  text,
  streaming = false,
  onOpenFile,
}: {
  text: string;
  streaming?: boolean;
  onOpenFile?: (relPath: string) => void;
}) {
  const blocks = useMemo(() => parseMarkdownBlocks(text), [text]);
  if (blocks.length === 0) return null;

  return (
    <div className="space-y-3 text-[14.5px] leading-[1.7] text-[var(--sx-text-primary)]">
      {blocks.map((block, idx) => {
        const isLast = idx === blocks.length - 1;
        const caret =
          streaming && isLast ? (
            <span
              aria-hidden="true"
              className="ml-1 inline-block h-[14px] w-[2px] translate-y-[2px] animate-pulse bg-[var(--sx-accent)]"
            />
          ) : null;

        switch (block.type) {
          case 'heading': {
            const cls =
              block.level === 1
                ? 'pt-1 text-[17px] font-semibold tracking-tight text-[var(--sx-text-primary)]'
                : block.level === 2
                  ? 'pt-1 text-[15.5px] font-semibold tracking-tight text-[var(--sx-text-primary)]'
                  : 'pt-0.5 text-[14px] font-semibold text-[var(--sx-text-primary)]';
            return (
              <h3 key={idx} className={cls}>
                <InlineMarkdown text={block.text} onOpenFile={onOpenFile} />
                {caret}
              </h3>
            );
          }
          case 'code': {
            const lowerLang = (block.lang || '').toLowerCase();
            if (!streaming && (lowerLang === 'mermaid' || lowerLang === 'svg')) {
              return <DiagramRenderer key={idx} kind={lowerLang} source={block.code} />;
            }
            return <CopyableCodeBlock key={idx} lang={block.lang} code={block.code} />;
          }
          case 'hr':
            return <hr key={idx} className="my-3 border-[var(--sx-border-subtle)]" />;
          case 'blockquote':
            return (
              <blockquote
                key={idx}
                className="rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)]/70 px-3.5 py-2.5 text-[13.5px] leading-[1.6] text-[var(--sx-text-secondary)]"
              >
                <InlineMarkdown text={block.text} onOpenFile={onOpenFile} />
              </blockquote>
            );
          case 'list':
            if (block.ordered) {
              return (
                <ol key={idx} className="list-decimal space-y-1.5 pl-5 text-[14px] leading-[1.65]">
                  {block.items.map((item, itemIdx) => (
                    <li key={itemIdx} className="pl-1">
                      <InlineMarkdown text={item.text} onOpenFile={onOpenFile} />
                      {isLast && itemIdx === block.items.length - 1 && caret}
                    </li>
                  ))}
                </ol>
              );
            }
            return (
              <ul key={idx} className="space-y-1.5 pl-1 text-[14px] leading-[1.65]">
                {block.items.map((item, itemIdx) => (
                  <li key={itemIdx} className="flex items-start gap-2.5">
                    {item.checked !== undefined ? (
                      item.checked ? (
                        <CheckCircle2
                          className="mt-1 h-3.5 w-3.5 shrink-0 text-[var(--sx-success)]"
                          aria-hidden="true"
                        />
                      ) : (
                        <span
                          aria-hidden="true"
                          className="mt-[7px] h-3 w-3 shrink-0 rounded-[3px] border border-[var(--sx-border-strong)]"
                        />
                      )
                    ) : (
                      <span
                        aria-hidden="true"
                        className="mt-[10px] h-1 w-1 shrink-0 rounded-full bg-[var(--sx-text-muted)]"
                      />
                    )}
                    <span className="min-w-0 flex-1">
                      <InlineMarkdown text={item.text} onOpenFile={onOpenFile} />
                      {isLast && itemIdx === block.items.length - 1 && caret}
                    </span>
                  </li>
                ))}
              </ul>
            );
          case 'table':
            return (
              <div
                key={idx}
                className="my-2 overflow-x-auto rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)]"
              >
                <table className="w-full border-collapse text-left text-[12.5px]">
                  <thead>
                    <tr className="border-b border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] text-[var(--sx-text-secondary)]">
                      {block.headers.map((h, hi) => (
                        <th key={hi} className="px-3 py-2 font-medium">
                          <InlineMarkdown text={h} onOpenFile={onOpenFile} />
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--sx-border-subtle)]/70">
                    {block.rows.map((row, ri) => (
                      <tr key={ri} className="hover:bg-[var(--sx-hover)]/40">
                        {row.map((cell, ci) => (
                          <td key={ci} className="px-3 py-2 text-[var(--sx-text-primary)] tabular-nums">
                            <InlineMarkdown text={cell} onOpenFile={onOpenFile} />
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          case 'paragraph':
          default:
            return (
              <p key={idx} className="whitespace-pre-wrap break-words">
                <InlineMarkdown text={block.text} onOpenFile={onOpenFile} />
                {caret}
              </p>
            );
        }
      })}
    </div>
  );
}

/**
 * Antigravity-style collapsible reasoning disclosure:
 * - While thinking: shows live elapsed seconds & streaming real Gemini thought summary
 * - Once complete: collapses cleanly to "Thought for Xs"
 */
function ThoughtDisclosure({
  summary,
  durationMs,
  active = false,
  startedAt,
  modelUsed,
  onStop,
}: {
  summary: string;
  durationMs?: number | null;
  active?: boolean;
  startedAt?: string | null;
  modelUsed?: string | null;
  onStop?: () => void;
}) {
  const [expanded, setExpanded] = useState(active);
  const [elapsedMs, setElapsedMs] = useState<number>(durationMs ?? 0);

  useEffect(() => {
    if (active) {
      setExpanded(true);
    } else if (summary) {
      setExpanded(false);
    }
  }, [active]);

  useEffect(() => {
    if (!active) {
      if (durationMs !== undefined && durationMs !== null) setElapsedMs(durationMs);
      return;
    }
    const base = startedAt ? new Date(startedAt).getTime() : Date.now();
    const tick = () => setElapsedMs(Math.max(100, Date.now() - base));
    tick();
    const timer = window.setInterval(tick, 100);
    return () => window.clearInterval(timer);
  }, [active, startedAt, durationMs]);

  const formattedTime = formatDurationSeconds(active ? elapsedMs : durationMs);

  return (
    <div className="my-1">
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded((v) => !v)}
          className="group inline-flex items-center gap-1.5 rounded-[var(--sx-radius-xs)] py-1 text-[12.5px] text-[var(--sx-text-muted)] transition-colors hover:text-[var(--sx-text-primary)]"
        >
          {active ? (
            <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--sx-text-secondary)]" aria-hidden="true" />
          ) : expanded ? (
            <ChevronDown className="h-3.5 w-3.5 shrink-0 transition-transform" aria-hidden="true" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 shrink-0 transition-transform" aria-hidden="true" />
          )}
          <span className="font-medium text-[var(--sx-text-secondary)] group-hover:text-[var(--sx-text-primary)]">
            {active ? 'Thinking' : formattedTime ? `Thought for ${formattedTime}` : 'Thought process'}
          </span>
          {active && formattedTime && (
            <span className="font-mono text-[11px] text-[var(--sx-text-muted)] tabular-nums">{formattedTime}</span>
          )}
          {active && modelUsed && (
            <>
              <span aria-hidden="true" className="text-[var(--sx-border-strong)]">
                ·
              </span>
              <span className="font-mono text-[11px] text-[var(--sx-text-muted)]">{modelUsed}</span>
            </>
          )}
        </button>

        {active && onStop && (
          <button
            type="button"
            onClick={onStop}
            className="inline-flex items-center gap-1 rounded-[var(--sx-radius-xs)] border border-[var(--sx-border-strong)] px-2 py-0.5 text-[11px] text-[var(--sx-text-secondary)] transition-colors hover:border-[var(--sx-danger)]/50 hover:text-[var(--sx-danger)] whitespace-nowrap"
          >
            <Square className="h-2.5 w-2.5 fill-current" aria-hidden="true" />
            Stop
          </button>
        )}
      </div>

      {expanded && summary.trim().length > 0 && (
        <div className="mt-1.5 ml-1.5 border-l border-[var(--sx-border-subtle)] pl-3.5 text-[12.5px] leading-[1.6] text-[var(--sx-text-muted)]">
          <p className="whitespace-pre-wrap break-words">{summary.trim()}</p>
        </div>
      )}
    </div>
  );
}

/**
 * Antigravity-style compact execution step row (Analyzed / Searched / Edited / Ran).
 * Includes real +added / -removed counters and expandable inline diff preview for edits.
 */
function AntigravityStepRow({
  msg,
  isOpen,
  onToggle,
  onOpenFile,
  onOpenReview,
}: {
  msg: SessionMessage;
  isOpen: boolean;
  onToggle: () => void;
  onOpenFile?: (relPath: string) => void;
  onOpenReview?: () => void;
}) {
  const step = useMemo(() => describeAntigravityStep(msg), [msg]);
  const StepIcon = getCategoryIcon(step.category, msg.toolName);
  const succeeded = msg.toolSuccess !== false;

  return (
    <div className="rounded-[var(--sx-radius-sm)] transition-colors hover:bg-[var(--sx-panel)]/50">
      <div className="flex items-center justify-between gap-2 px-2 py-1.5 text-[12.5px]">
        <button
          type="button"
          aria-expanded={isOpen}
          onClick={onToggle}
          className="flex min-w-0 flex-1 items-center gap-2 text-left"
        >
          {isOpen ? (
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--sx-text-muted)]" aria-hidden="true" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--sx-text-muted)]" aria-hidden="true" />
          )}

          {step.clickableFile ? (
            <FileTechIcon fileName={step.clickableFile} className="h-4 w-5 shrink-0" />
          ) : (
            <StepIcon className="h-3.5 w-3.5 shrink-0 text-[var(--sx-text-muted)]" aria-hidden="true" />
          )}

          <span className="shrink-0 text-[var(--sx-text-secondary)]">{step.verb}</span>

          {step.target && (
            <span className="truncate font-mono text-[12px] text-[var(--sx-text-primary)]" title={step.target}>
              {step.target}
            </span>
          )}

          {step.detail && (
            <span className="shrink-0 font-mono text-[11px] text-[var(--sx-text-muted)]">{step.detail}</span>
          )}

          {step.diffStats && (step.diffStats.added > 0 || step.diffStats.removed > 0) && (
            <span className="inline-flex shrink-0 items-center gap-1.5 font-mono text-[11px] tabular-nums">
              {step.diffStats.added > 0 && (
                <span className="text-[var(--sx-success)]">+{step.diffStats.added}</span>
              )}
              {step.diffStats.removed > 0 && (
                <span className="text-[var(--sx-danger)]">-{step.diffStats.removed}</span>
              )}
            </span>
          )}
        </button>

        <div className="flex shrink-0 items-center gap-2.5 font-mono text-[11px] tabular-nums">
          {step.clickableFile && onOpenFile && (
            <button
              type="button"
              onClick={() => onOpenFile(step.clickableFile!)}
              className="text-[var(--sx-text-muted)] transition-colors hover:text-[var(--sx-text-primary)] hover:underline"
            >
              Open
            </button>
          )}
          {step.category === 'edit' && succeeded && onOpenReview && (
            <button
              type="button"
              onClick={onOpenReview}
              className="text-[var(--sx-text-muted)] transition-colors hover:text-[var(--sx-text-primary)] hover:underline"
            >
              Diff
            </button>
          )}
          {!succeeded && <span className="text-[var(--sx-danger)]">failed</span>}
          {msg.durationMs !== undefined && (
            <span className="text-[var(--sx-text-muted)]">{msg.durationMs}ms</span>
          )}
        </div>
      </div>

      {isOpen && (
        <div className="mb-1.5 ml-6 mr-2 overflow-hidden rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-code-bg)] text-xs">
          {step.diffStats && step.diffStats.previewLines.length > 0 && (
            <div className="border-b border-[var(--sx-border-subtle)] py-1.5 font-mono text-[11.5px] leading-5">
              {step.diffStats.previewLines.map((line, idx) => (
                <div
                  key={idx}
                  className={
                    line.kind === 'add'
                      ? 'bg-[var(--sx-success)]/10 px-3 text-[var(--sx-success)]'
                      : line.kind === 'del'
                        ? 'bg-[var(--sx-danger)]/10 px-3 text-[var(--sx-danger)]'
                        : 'px-3 text-[var(--sx-text-muted)]'
                  }
                >
                  <span className="mr-2 inline-block w-3 select-none opacity-70">
                    {line.kind === 'add' ? '+' : line.kind === 'del' ? '-' : ' '}
                  </span>
                  <span className="whitespace-pre-wrap break-all">{line.text}</span>
                </div>
              ))}
            </div>
          )}

          {msg.toolArgs &&
            Object.keys(msg.toolArgs).length > 0 &&
            !(step.diffStats && step.diffStats.previewLines.length > 0) && (
              <div className="border-b border-[var(--sx-border-subtle)] px-3 py-2">
                <div className="mb-1 text-[10.5px] text-[var(--sx-text-muted)]">Arguments</div>
                <pre className="overflow-x-auto font-mono text-[11.5px] leading-5 text-[var(--sx-text-secondary)]">
                  {JSON.stringify(msg.toolArgs, null, 2)}
                </pre>
              </div>
            )}

          <div className="px-3 py-2">
            <div className="mb-1 text-[10.5px] text-[var(--sx-text-muted)]">Output</div>
            <pre className="max-h-56 overflow-auto whitespace-pre-wrap font-mono text-[11.5px] leading-5 text-[var(--sx-text-primary)]">
              {msg.toolResult || msg.content}
            </pre>
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * Clean, calm error notice that strips unreadable raw JSON payloads into a concise summary
 * with optional expandable technical details and a direct Retry button.
 */
function ErrorNotice({
  content,
  isError,
  onRetry,
}: {
  content: string;
  isError: boolean;
  onRetry?: () => void;
}) {
  const [showRaw, setShowRaw] = useState(false);
  const formatted = useMemo(() => formatAgentError(content), [content]);

  if (!isError) {
    return (
      <div className="flex items-start gap-2.5 rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] px-3.5 py-2.5 text-xs text-[var(--sx-text-secondary)]">
        <Activity className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--sx-text-muted)]" aria-hidden="true" />
        <div className="min-w-0 flex-1 whitespace-pre-wrap break-words leading-relaxed">{content}</div>
      </div>
    );
  }

  return (
    <div
      role="alert"
      className="rounded-[var(--sx-radius-md)] border border-[var(--sx-danger)]/35 bg-[var(--sx-danger-surface)] px-4 py-3 text-xs"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-2.5">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--sx-danger)]" aria-hidden="true" />
          <div className="min-w-0">
            <div className="font-semibold text-[var(--sx-text-primary)]">{formatted.title}</div>
            <p className="mt-0.5 break-words leading-relaxed text-[var(--sx-text-secondary)]">
              {formatted.summary}
            </p>
          </div>
        </div>

        {onRetry && (
          <button
            type="button"
            onClick={onRetry}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-strong)] bg-[var(--sx-panel)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--sx-text-primary)] transition-colors hover:bg-[var(--sx-hover)] whitespace-nowrap"
          >
            <RotateCcw className="h-3 w-3" aria-hidden="true" />
            Retry
          </button>
        )}
      </div>

      {formatted.rawDetails && (
        <div className="mt-2 pl-6">
          <button
            type="button"
            aria-expanded={showRaw}
            onClick={() => setShowRaw((v) => !v)}
            className="inline-flex items-center gap-1 text-[11px] text-[var(--sx-text-muted)] hover:text-[var(--sx-text-primary)]"
          >
            {showRaw ? (
              <ChevronDown className="h-3 w-3" aria-hidden="true" />
            ) : (
              <ChevronRight className="h-3 w-3" aria-hidden="true" />
            )}
            <span>{showRaw ? 'Hide technical details' : 'Technical details'}</span>
          </button>
          {showRaw && (
            <pre className="mt-1.5 max-h-48 overflow-auto whitespace-pre-wrap break-all rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-code-bg)] p-2.5 font-mono text-[11px] leading-5 text-[var(--sx-text-muted)]">
              {formatted.rawDetails}
            </pre>
          )}
        </div>
      )}
    </div>
  );
}

const ARTIFACT_TOOL_NAMES = new Set([
  'create_artifact',
  'update_artifact',
  'create_walkthrough',
  'save_research_artifact',
]);

function extractArtifactIdFromMessage(msg: SessionMessage): string | null {
  if (msg.role !== 'tool' || !msg.toolName || !ARTIFACT_TOOL_NAMES.has(msg.toolName)) return null;
  const raw = msg.toolResult || msg.content;
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as { artifactId?: unknown; artifact?: { id?: unknown } };
    if (typeof parsed.artifactId === 'string' && parsed.artifactId) return parsed.artifactId;
    if (typeof parsed.artifact?.id === 'string' && parsed.artifact.id) return parsed.artifact.id;
  } catch {
    const m = /"artifactId"\s*:\s*"([^"]+)"/.exec(raw);
    if (m?.[1]) return m[1];
  }
  return null;
}

export const ActivityStream: React.FC<ActivityStreamProps> = ({
  messages,
  pendingApprovals,
  artifacts = [],
  activeArtifactId = null,
  planSteps,
  subagents,
  isRunning,
  currentPhase,
  iterationCount,
  maxIterations,
  density,
  liveProgress = [],
  liveFileActivities = [],
  streamingAnswer,
  streamingThought,
  onStopGeneration,
  onRetryLastPrompt,
  onResolveApproval,
  onOpenFile,
  onOpenReview,
  onOpenArtifact,
  onInspectSubagent,
  streamEndRef,
}) => {
  const [expandedTools, setExpandedTools] = useState<Record<string, boolean>>({});
  const [activityLogOpen, setActivityLogOpen] = useState(false);
  const [copiedMsgId, setCopiedMsgId] = useState<string | null>(null);

  const artifactsById = useMemo(() => new Map(artifacts.map((a) => [a.id, a])), [artifacts]);
  const inlineArtifactIds = useMemo(() => {
    const ids = new Set<string>();
    for (const msg of messages) {
      const aid = extractArtifactIdFromMessage(msg);
      if (aid && artifactsById.has(aid)) ids.add(aid);
    }
    return ids;
  }, [messages, artifactsById]);
  const unattachedArtifacts = useMemo(
    () => artifacts.filter((a) => !inlineArtifactIds.has(a.id)),
    [artifacts, inlineArtifactIds]
  );

  const turns = useMemo(() => groupMessagesIntoTurns(messages), [messages]);
  const hasUserPrompt = useMemo(() => messages.some((m) => m.role === 'user'), [messages]);

  // Also surface any awaiting-review artifact created in an earlier scrolled-off turn
  // so follow-up turns like "continue" keep the active proposal immediately clickable.
  const latestTurnArtifactIds = useMemo(() => {
    const ids = new Set<string>();
    const lastTurn = turns[turns.length - 1];
    if (!lastTurn) return ids;
    for (const msg of lastTurn.items) {
      const aid = extractArtifactIdFromMessage(msg);
      if (aid && artifactsById.has(aid)) ids.add(aid);
    }
    return ids;
  }, [turns, artifactsById]);

  const bottomArtifacts = useMemo(() => {
    const list: ArtifactRecord[] = [...unattachedArtifacts];
    const seen = new Set(list.map((a) => a.id));
    if (turns.length > 1) {
      for (const a of artifacts) {
        if (seen.has(a.id) || latestTurnArtifactIds.has(a.id)) continue;
        if (a.status === 'awaiting_review' || a.status === 'draft' || a.status === 'changes_requested') {
          list.push(a);
          seen.add(a.id);
        }
      }
    }
    return list;
  }, [unattachedArtifacts, artifacts, latestTurnArtifactIds, turns.length]);

  // Show only currently in-progress live file/tool activities so completed items don't duplicate persisted rows
  const activeFileOperations = useMemo(() => {
    const map = new Map<string, LiveFileActivityEvent>();
    for (const act of liveFileActivities) {
      map.set(act.id, act);
    }
    return Array.from(map.values()).filter((a) => a.status === 'in_progress');
  }, [liveFileActivities]);

  const showLiveThinking = Boolean(
    isRunning &&
      (streamingThought?.active ||
        (!streamingAnswer?.active && activeFileOperations.length === 0))
  );

  const showLiveStreamingAnswer = Boolean(
    streamingAnswer &&
      ((isRunning && streamingAnswer.active) ||
        (streamingAnswer.aborted && streamingAnswer.text.trim().length > 0))
  );

  const latestProgressSummary = liveProgress[liveProgress.length - 1]?.summary;

  const handleCopyMessage = (id: string, text: string) => {
    void navigator.clipboard?.writeText(text);
    setCopiedMsgId(id);
    window.setTimeout(() => setCopiedMsgId((cur) => (cur === id ? null : cur)), 1600);
  };

  return (
    <div className="flex-1 overflow-y-auto px-4 py-6 sm:px-7">
      <div className="mx-auto max-w-[760px] space-y-6">
        {/* Antigravity Task Progress Checklist (when plan exists) */}
        {planSteps.length > 0 && (
          <div className="rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] px-4 py-3">
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="inline-flex items-center gap-2 font-medium text-[var(--sx-text-primary)]">
                <ListChecks className="h-3.5 w-3.5 text-[var(--sx-text-muted)]" aria-hidden="true" />
                Task Progress
              </span>
              <span className="font-mono text-[11px] text-[var(--sx-text-muted)] tabular-nums">
                {planSteps.filter((s) => s.status === 'completed').length}/{planSteps.length} completed
              </span>
            </div>
            <ol className="mt-2.5 space-y-1.5">
              {planSteps.map((step) => (
                <li key={step.id} className="flex items-start gap-2 text-xs">
                  {step.status === 'completed' ? (
                    <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--sx-success)]" aria-hidden="true" />
                  ) : step.status === 'in_progress' ? (
                    <Loader2 className="mt-0.5 h-3.5 w-3.5 shrink-0 animate-spin text-[var(--sx-info)]" aria-hidden="true" />
                  ) : (
                    <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--sx-border-strong)]" />
                  )}
                  <span
                    className={
                      step.status === 'completed'
                        ? 'text-[var(--sx-text-muted)] line-through'
                        : 'text-[var(--sx-text-secondary)]'
                    }
                  >
                    {step.title}
                  </span>
                </li>
              ))}
            </ol>
          </div>
        )}

        {/* Active Subagent Strip */}
        {subagents.length > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            {subagents.slice(0, 4).map((sub) => (
              <button
                key={sub.id}
                type="button"
                onClick={() => onInspectSubagent?.(sub.id)}
                className="inline-flex items-center gap-2 rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] px-2.5 py-1.5 text-xs text-[var(--sx-text-secondary)] transition-colors hover:border-[var(--sx-border-strong)] hover:text-[var(--sx-text-primary)]"
              >
                {sub.status === 'running' ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--sx-info)]" aria-hidden="true" />
                ) : (
                  <Bot className="h-3.5 w-3.5 text-[var(--sx-text-muted)]" aria-hidden="true" />
                )}
                <span className="font-medium capitalize text-[var(--sx-text-primary)]">
                  {sub.role.replace('_', ' ')}
                </span>
                <span className="font-mono text-[10.5px] text-[var(--sx-text-muted)]">{sub.status}</span>
              </button>
            ))}
          </div>
        )}

        {/* Empty Thread Prompt Hint */}
        {turns.length === 0 && !isRunning ? (
          <div className="py-14 text-center">
            <p className="text-sm font-medium text-[var(--sx-text-primary)]">Session ready</p>
            <p className="mt-1.5 text-xs text-[var(--sx-text-muted)]">
              Describe a task below, type <span className="font-mono text-[var(--sx-text-secondary)]">@</span> to
              reference files, or type <span className="font-mono text-[var(--sx-text-secondary)]">/</span> for
              workspace actions.
            </p>
          </div>
        ) : (
          <div className="space-y-6">
            {turns.map((turn, turnIdx) => {
              const isLastTurn = turnIdx === turns.length - 1;

              // In summary density, cluster consecutive read-only analysis/search steps cleanly
              const groupedItems: Array<
                | { kind: 'msg'; msg: SessionMessage }
                | { kind: 'read_cluster'; id: string; tools: SessionMessage[] }
              > = [];

              if (density === 'summary') {
                let cluster: SessionMessage[] = [];
                const flushCluster = () => {
                  if (cluster.length > 0) {
                    groupedItems.push({ kind: 'read_cluster', id: cluster[0].id, tools: cluster });
                    cluster = [];
                  }
                };
                for (const m of turn.items) {
                  const isReadOnlyTool =
                    m.role === 'tool' &&
                    m.toolSuccess !== false &&
                    ['read_file', 'list_files', 'search_code', 'git_status', 'git_log', 'git_diff'].includes(
                      m.toolName ?? ''
                    );
                  if (isReadOnlyTool) {
                    cluster.push(m);
                  } else {
                    flushCluster();
                    groupedItems.push({ kind: 'msg', msg: m });
                  }
                }
                flushCluster();
              } else {
                for (const m of turn.items) {
                  groupedItems.push({ kind: 'msg', msg: m });
                }
              }

              return (
                <section key={turn.id} className="space-y-3">
                  {/* User Prompt */}
                  {turn.userMessage && (
                    <div className="flex justify-end">
                      <div className="max-w-[85%] rounded-[var(--sx-radius-lg)] border border-[var(--sx-border-subtle)] bg-[var(--sx-raised)] px-4 py-3">
                        <div className="whitespace-pre-wrap break-words text-[14px] leading-relaxed text-[var(--sx-text-primary)]">
                          {turn.userMessage.content}
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Agent Chronological Execution & Response */}
                  {groupedItems.length > 0 && (
                    <div className="space-y-2.5">
                      {groupedItems.map((entry) => {
                        if (entry.kind === 'read_cluster') {
                          const open = Boolean(expandedTools[entry.id]);
                          const readCount = entry.tools.filter((t) => t.toolName !== 'search_code').length;
                          const searchCount = entry.tools.filter((t) => t.toolName === 'search_code').length;
                          const labelParts: string[] = [];
                          if (readCount > 0) {
                            labelParts.push(`Analyzed ${readCount} item${readCount === 1 ? '' : 's'}`);
                          }
                          if (searchCount > 0) {
                            labelParts.push(`Searched ${searchCount} quer${searchCount === 1 ? 'y' : 'ies'}`);
                          }
                          return (
                            <div key={entry.id}>
                              <button
                                type="button"
                                aria-expanded={open}
                                onClick={() => setExpandedTools((prev) => ({ ...prev, [entry.id]: !prev[entry.id] }))}
                                className="inline-flex items-center gap-1.5 rounded-[var(--sx-radius-xs)] px-2 py-1 text-[12.5px] text-[var(--sx-text-muted)] transition-colors hover:bg-[var(--sx-panel)] hover:text-[var(--sx-text-primary)]"
                              >
                                {open ? (
                                  <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                                ) : (
                                  <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
                                )}
                                <span>{labelParts.join(' · ')}</span>
                              </button>
                              {open && (
                                <div className="mt-1 ml-3 space-y-0.5 border-l border-[var(--sx-border-subtle)] pl-2.5">
                                  {entry.tools.map((t) => (
                                    <AntigravityStepRow
                                      key={t.id}
                                      msg={t}
                                      isOpen={Boolean(expandedTools[t.id])}
                                      onToggle={() =>
                                        setExpandedTools((prev) => ({ ...prev, [t.id]: !prev[t.id] }))
                                      }
                                      onOpenFile={onOpenFile}
                                      onOpenReview={onOpenReview}
                                    />
                                  ))}
                                </div>
                              )}
                            </div>
                          );
                        }

                        const msg = entry.msg;
                        const timestamp = new Date(msg.createdAt).toLocaleTimeString([], {
                          hour: '2-digit',
                          minute: '2-digit',
                        });

                        // Tool Execution Step
                        if (msg.role === 'tool') {
                          const isOpen = density === 'verbose' || Boolean(expandedTools[msg.id]);
                          const artifactId = extractArtifactIdFromMessage(msg);
                          const linkedArtifact = artifactId ? artifactsById.get(artifactId) : undefined;
                          return (
                            <React.Fragment key={msg.id}>
                              <AntigravityStepRow
                                msg={msg}
                                isOpen={isOpen}
                                onToggle={() =>
                                  setExpandedTools((prev) => ({ ...prev, [msg.id]: !prev[msg.id] }))
                                }
                                onOpenFile={onOpenFile}
                                onOpenReview={onOpenReview}
                              />
                              {linkedArtifact && onOpenArtifact && (
                                <div className="py-1">
                                  <ArtifactCard
                                    artifact={linkedArtifact}
                                    isActive={activeArtifactId === linkedArtifact.id}
                                    onOpen={onOpenArtifact}
                                  />
                                </div>
                              )}
                            </React.Fragment>
                          );
                        }

                        // System / Error Notice
                        if (msg.role === 'system') {
                          return (
                            <ErrorNotice
                              key={msg.id}
                              content={msg.content}
                              isError={msg.phase === 'failed'}
                              onRetry={isLastTurn && !isRunning ? onRetryLastPrompt : undefined}
                            />
                          );
                        }

                        // Assistant Thought + Editorial Response
                        return (
                          <article key={msg.id} className="space-y-2 py-0.5">
                            {msg.thoughtSummary && (
                              <ThoughtDisclosure
                                summary={msg.thoughtSummary}
                                durationMs={msg.thoughtDurationMs}
                                modelUsed={msg.modelUsed}
                              />
                            )}
                            {msg.content.trim().length > 0 && (
                              <>
                                <AntigravityMarkdown text={msg.content} onOpenFile={onOpenFile} />
                                <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[11px] text-[var(--sx-text-muted)]">
                                  <div className="flex flex-wrap items-center gap-2 font-mono tabular-nums">
                                    {msg.modelUsed && <span>{msg.modelUsed}</span>}
                                    {msg.durationMs !== undefined && (
                                      <>
                                        <span aria-hidden="true">·</span>
                                        <span>{formatDurationSeconds(msg.durationMs)}</span>
                                      </>
                                    )}
                                    <span aria-hidden="true">·</span>
                                    <span>{timestamp}</span>
                                  </div>

                                  <div className="flex items-center gap-1">
                                    <button
                                      type="button"
                                      onClick={() => handleCopyMessage(msg.id, msg.content)}
                                      aria-label="Copy response"
                                      className="inline-flex items-center gap-1 rounded-[var(--sx-radius-xs)] px-1.5 py-0.5 text-[11px] text-[var(--sx-text-muted)] transition-colors hover:bg-[var(--sx-hover)] hover:text-[var(--sx-text-primary)]"
                                    >
                                      {copiedMsgId === msg.id ? (
                                        <>
                                          <Check className="h-3 w-3 text-[var(--sx-success)]" aria-hidden="true" />
                                          <span>Copied</span>
                                        </>
                                      ) : (
                                        <>
                                          <Copy className="h-3 w-3" aria-hidden="true" />
                                          <span>Copy</span>
                                        </>
                                      )}
                                    </button>
                                  </div>
                                </div>
                              </>
                            )}
                          </article>
                        );
                      })}
                    </div>
                  )}
                </section>
              );
            })}

            {/* Live Antigravity Execution Tail (Active Turn Only — Zero Duplicate Boxes) */}
            {(isRunning || showLiveStreamingAnswer) && (
              <div className="space-y-2.5 pt-1" aria-live="polite">
                {/* 1. Live Thinking / Phase Header */}
                {showLiveThinking && (
                  <ThoughtDisclosure
                    summary={streamingThought?.text || ''}
                    durationMs={streamingThought?.durationMs}
                    active
                    startedAt={streamingThought?.startedAt}
                    modelUsed={streamingThought?.modelUsed || PHASE_LABELS[currentPhase]}
                    onStop={onStopGeneration}
                  />
                )}

                {/* 2. Live In-Progress File / Tool Operations */}
                {isRunning && activeFileOperations.length > 0 && (
                  <div className="space-y-1">
                    {activeFileOperations.map((act) => (
                      <div
                        key={act.id}
                        className="flex items-center justify-between gap-3 rounded-[var(--sx-radius-sm)] px-2 py-1.5 text-[12.5px]"
                      >
                        <div className="flex min-w-0 items-center gap-2">
                          <Loader2
                            className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--sx-text-secondary)]"
                            aria-hidden="true"
                          />
                          <FileTechIcon fileName={act.fileName} language={act.language} className="h-4 w-5 shrink-0" />
                          <span className="shrink-0 text-[var(--sx-text-secondary)]">
                            {LIVE_OP_LABELS[act.operation] ?? 'Working on'}
                          </span>
                          <span className="truncate font-mono text-[12px] text-[var(--sx-text-primary)]">
                            {act.relativePath}
                          </span>
                        </div>
                        {onStopGeneration && !showLiveThinking && (
                          <button
                            type="button"
                            onClick={onStopGeneration}
                            className="inline-flex items-center gap-1 rounded-[var(--sx-radius-xs)] border border-[var(--sx-border-strong)] px-2 py-0.5 text-[11px] text-[var(--sx-text-secondary)] hover:border-[var(--sx-danger)]/50 hover:text-[var(--sx-danger)] whitespace-nowrap"
                          >
                            <Square className="h-2.5 w-2.5 fill-current" aria-hidden="true" />
                            Stop
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                )}

                {/* 3. Live Streaming Answer (Open Antigravity Editorial Prose, No Heavy Box) */}
                {showLiveStreamingAnswer && streamingAnswer && (
                  <article aria-label="Live streaming response" className="space-y-2 py-0.5">
                    {streamingAnswer.text.trim().length > 0 && (
                      <AntigravityMarkdown
                        text={streamingAnswer.text}
                        streaming={streamingAnswer.active}
                        onOpenFile={onOpenFile}
                      />
                    )}
                    <div className="flex items-center justify-between gap-2 pt-0.5 font-mono text-[11px] text-[var(--sx-text-muted)]">
                      <span className="inline-flex items-center gap-1.5">
                        {streamingAnswer.active ? (
                          <>
                            <Loader2 className="h-3 w-3 animate-spin text-[var(--sx-text-secondary)]" aria-hidden="true" />
                            <span>{streamingAnswer.modelUsed || 'Generating'}</span>
                          </>
                        ) : (
                          <span className="text-[var(--sx-warning)]">Stopped — partial output preserved</span>
                        )}
                      </span>
                      {streamingAnswer.active && onStopGeneration && (
                        <button
                          type="button"
                          onClick={onStopGeneration}
                          className="inline-flex items-center gap-1 rounded-[var(--sx-radius-xs)] border border-[var(--sx-border-strong)] px-2 py-0.5 text-[11px] text-[var(--sx-text-secondary)] hover:border-[var(--sx-danger)]/50 hover:text-[var(--sx-danger)] whitespace-nowrap"
                        >
                          <Square className="h-2.5 w-2.5 fill-current" aria-hidden="true" />
                          Stop
                        </button>
                      )}
                    </div>
                  </article>
                )}

                {/* 4. Subtle Collapsible Execution Log (Collapsed by Default) */}
                {isRunning && liveProgress.length > 0 && (
                  <div className="pt-1">
                    <button
                      type="button"
                      aria-expanded={activityLogOpen}
                      onClick={() => setActivityLogOpen((v) => !v)}
                      className="inline-flex items-center gap-1.5 text-[11px] text-[var(--sx-text-muted)] transition-colors hover:text-[var(--sx-text-primary)]"
                    >
                      {activityLogOpen ? (
                        <ChevronDown className="h-3 w-3" aria-hidden="true" />
                      ) : (
                        <ChevronRight className="h-3 w-3" aria-hidden="true" />
                      )}
                      <span className="truncate">{latestProgressSummary || PHASE_LABELS[currentPhase] || 'Working'}</span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono tabular-nums">
                        {maxIterations > 0
                          ? `step ${Math.max(1, iterationCount)}/${maxIterations}`
                          : `step ${Math.max(1, iterationCount)}`}
                      </span>
                    </button>
                    {activityLogOpen && (
                      <ol className="mt-1.5 ml-1.5 space-y-1 border-l border-[var(--sx-border-subtle)] pl-3 text-[11px] text-[var(--sx-text-muted)]">
                        {liveProgress.slice(-12).map((item) => (
                          <li key={item.id} className="flex items-baseline justify-between gap-3">
                            <span className="truncate">
                              <span className="text-[var(--sx-text-secondary)]">{item.summary}</span>
                              {item.detail ? ` — ${item.detail}` : ''}
                            </span>
                            <span className="shrink-0 font-mono text-[10px] tabular-nums">
                              {new Date(item.timestamp).toLocaleTimeString([], {
                                hour: '2-digit',
                                minute: '2-digit',
                                second: '2-digit',
                              })}
                            </span>
                          </li>
                        ))}
                      </ol>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* Unattached or awaiting-review artifacts from earlier turns kept easy to open */}
            {bottomArtifacts.length > 0 && onOpenArtifact && (
              <div className="space-y-2 pt-1">
                {bottomArtifacts.map((artifact) => (
                  <ArtifactCard
                    key={artifact.id}
                    artifact={artifact}
                    isActive={activeArtifactId === artifact.id}
                    onOpen={onOpenArtifact}
                  />
                ))}
              </div>
            )}

            {/* Quiet Retry Footer (only when latest turn isn't already showing an inline ErrorNotice Retry button) */}
            {!isRunning &&
              hasUserPrompt &&
              onRetryLastPrompt &&
              messages[messages.length - 1]?.role !== 'system' && (
                <div className="flex items-center justify-end pt-1">
                  <button
                    type="button"
                    onClick={onRetryLastPrompt}
                    className="inline-flex items-center gap-1.5 rounded-[var(--sx-radius-xs)] px-2 py-1 text-[11.5px] text-[var(--sx-text-muted)] transition-colors hover:bg-[var(--sx-hover)] hover:text-[var(--sx-text-primary)] whitespace-nowrap"
                  >
                    <RotateCcw className="h-3 w-3" aria-hidden="true" />
                    Regenerate
                  </button>
                </div>
              )}
          </div>
        )}
        <div ref={streamEndRef} />
      </div>
    </div>
  );
};
