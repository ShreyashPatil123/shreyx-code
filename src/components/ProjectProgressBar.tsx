import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Circle,
  Loader2,
  ListChecks,
  Lock,
  PanelRight,
  RotateCcw,
  Square,
  XCircle,
} from 'lucide-react';
import type { ArtifactRecord, PlanStep, SubagentRun } from '../core/types';
import { formatAgentErrorText, formatDurationSeconds } from '../utils/antigravityTimeline';

export interface ComputedProjectProgress {
  steps: Array<{
    id: string;
    title: string;
    status: 'completed' | 'in_progress' | 'pending' | 'failed';
  }>;
  completedCount: number;
  inProgressCount: number;
  remainingCount: number;
  totalCount: number;
  percent: number;
  currentStepTitle: string | null;
  source: 'plan' | 'artifact' | 'none';
}

/**
 * Computes real-time project completion progress from the session's structured plan steps,
 * or falls back cleanly to checklist / phase items inside the latest plan/task artifact.
 */
export function computeProjectProgress(
  planSteps: PlanStep[],
  artifacts: ArtifactRecord[]
): ComputedProjectProgress {
  if (planSteps.length > 0) {
    const normalized = planSteps.map((s) => ({
      id: s.id,
      title: s.title,
      status:
        s.status === 'completed'
          ? ('completed' as const)
          : s.status === 'in_progress'
            ? ('in_progress' as const)
            : s.status === 'failed'
              ? ('failed' as const)
              : ('pending' as const),
    }));
    const completedCount = normalized.filter((s) => s.status === 'completed').length;
    const inProgressCount = normalized.filter((s) => s.status === 'in_progress').length;
    const totalCount = normalized.length;
    const remainingCount = Math.max(0, totalCount - completedCount);
    const percent = totalCount > 0 ? Math.round((completedCount / totalCount) * 100) : 0;
    const active = normalized.find((s) => s.status === 'in_progress') ?? normalized.find((s) => s.status === 'pending');

    return {
      steps: normalized,
      completedCount,
      inProgressCount,
      remainingCount,
      totalCount,
      percent,
      currentStepTitle: active?.title ?? null,
      source: 'plan',
    };
  }

  // Fallback: inspect latest implementation_plan / task_list / architecture_doc artifact checklists
  const planArtifact = [...artifacts]
    .reverse()
    .find((a) => ['implementation_plan', 'task_list', 'architecture_doc'].includes(a.type));
  if (planArtifact?.contentMarkdown) {
    const checklist: ComputedProjectProgress['steps'] = [];
    const lines = planArtifact.contentMarkdown.split('\n');
    for (let i = 0; i < lines.length; i += 1) {
      const m = /^\s*[-*]\s+\[([ xX])\]\s+(.+)$/.exec(lines[i]);
      if (m) {
        const done = m[1].toLowerCase() === 'x';
        const title = m[2].replace(/\*\*/g, '').trim();
        if (title) {
          checklist.push({
            id: `art_chk_${i}`,
            title: title.length > 90 ? `${title.slice(0, 87)}...` : title,
            status: done ? 'completed' : 'pending',
          });
        }
      }
    }

    if (checklist.length >= 2) {
      const completedCount = checklist.filter((s) => s.status === 'completed').length;
      const totalCount = checklist.length;
      const remainingCount = Math.max(0, totalCount - completedCount);
      const percent = Math.round((completedCount / totalCount) * 100);
      const active = checklist.find((s) => s.status === 'pending');
      return {
        steps: checklist,
        completedCount,
        inProgressCount: 0,
        remainingCount,
        totalCount,
        percent,
        currentStepTitle: active?.title ?? null,
        source: 'artifact',
      };
    }
  }

  return {
    steps: [],
    completedCount: 0,
    inProgressCount: 0,
    remainingCount: 0,
    totalCount: 0,
    percent: 0,
    currentStepTitle: null,
    source: 'none',
  };
}

export interface ActiveDockAgents {
  running: SubagentRun[];
  all: SubagentRun[];
}

/**
 * Selects running subagents (plus siblings belonging to the same active batch) for
 * the composer-docked Tasks running / Agents inspector.
 */
export function getActiveDockAgents(subagents: SubagentRun[]): ActiveDockAgents {
  const running = subagents.filter((s) => s.status === 'running' || s.status === 'queued');
  if (running.length === 0) {
    return { running: [], all: [] };
  }
  const activeBatchIds = new Set(running.map((s) => s.batchId).filter(Boolean));
  const runningIds = new Set(running.map((s) => s.id));
  const siblings = subagents.filter(
    (s) => !runningIds.has(s.id) && Boolean(s.batchId && activeBatchIds.has(s.batchId))
  );
  return {
    running,
    all: [...running, ...siblings],
  };
}

/**
 * Condenses an active subagent's live step or task description into a clean concise activity phrase.
 */
export function describeSubagentCurrentTask(sub: SubagentRun): string {
  const rawStep = (sub.liveStep ?? '').replace(/\s+/g, ' ').trim();
  const genericStep =
    !rawStep ||
    /^starting specialist worker/i.test(rawStep) ||
    /^working\.{0,3}$/i.test(rawStep);
  const cleanedStep = rawStep.replace(/^Step \d+(?:\/\d+)?:\s*/i, '').trim();
  const base = !genericStep && cleanedStep ? cleanedStep : sub.task.replace(/\s+/g, ' ').trim();
  if (!base) return sub.role.replace('_', ' ');
  return base.length > 56 ? `${base.slice(0, 53)}...` : base;
}

/**
 * Builds the collapsed inline summary showing what each running agent task is doing.
 */
export function formatRunningTasksSummary(running: SubagentRun[]): string {
  if (running.length === 0) return '';
  return running
    .slice(0, 3)
    .map((sub) => {
      const name = (sub.title || sub.role.replace('_', ' ')).trim();
      const what = describeSubagentCurrentTask(sub);
      return `${name}: ${what}`;
    })
    .join(' · ');
}

interface ProjectProgressBarProps {
  planSteps: PlanStep[];
  artifacts: ArtifactRecord[];
  subagents?: SubagentRun[];
  isRunning?: boolean;
  onInspectSubagent?: (subagentId: string) => void;
  onCancelSubagent?: (subagentId: string) => Promise<void> | void;
  onRetrySubagent?: (subagentId: string) => Promise<void> | void;
  onOpenAgentsSidePane?: () => void;
}

/**
 * Persistent, compact Project Completion Progress Counter anchored directly above the workspace composer.
 * Shows live multi-agent "Tasks running" + what they are doing when collapsed, expands on click to show all
 * running "Agents" (with 1-click right-side inspection & retry), and preserves completion counts + step checklist.
 */
export const ProjectProgressBar: React.FC<ProjectProgressBarProps> = ({
  planSteps,
  artifacts,
  subagents = [],
  isRunning = false,
  onInspectSubagent,
  onCancelSubagent,
  onRetrySubagent,
  onOpenAgentsSidePane,
}) => {
  const [expanded, setExpanded] = useState(false);

  const progress = useMemo(
    () => computeProjectProgress(planSteps, artifacts),
    [planSteps, artifacts]
  );

  const dockAgents = useMemo(() => getActiveDockAgents(subagents), [subagents]);
  const hasRunningAgents = dockAgents.running.length > 0;
  const runningSummary = useMemo(
    () => formatRunningTasksSummary(dockAgents.running),
    [dockAgents.running]
  );

  if (progress.totalCount === 0 && !hasRunningAgents) return null;

  const isAllDone = progress.totalCount > 0 && progress.remainingCount === 0;

  return (
    <div
      data-testid="project-progress-counter"
      className="mb-2 overflow-hidden rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)]"
    >
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        aria-expanded={expanded}
        className="flex w-full items-center justify-between gap-3 px-3 py-1.5 text-left transition-colors hover:bg-[var(--sx-hover)]/60"
      >
        <div className="flex min-w-0 flex-1 items-center gap-2.5">
          {hasRunningAgents || isRunning ? (
            <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--sx-accent)]" aria-hidden="true" />
          ) : isAllDone ? (
            <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[var(--sx-success)]" aria-hidden="true" />
          ) : (
            <ListChecks className="h-3.5 w-3.5 shrink-0 text-[var(--sx-text-muted)]" aria-hidden="true" />
          )}

          {hasRunningAgents ? (
            <div className="flex min-w-0 flex-1 items-center gap-2 text-[12px]">
              <span className="shrink-0 font-medium text-[var(--sx-text-primary)] tabular-nums">
                {dockAgents.running.length} {dockAgents.running.length === 1 ? 'task running' : 'tasks running'}
              </span>
              {runningSummary && (
                <>
                  <span className="shrink-0 text-[var(--sx-text-muted)]">·</span>
                  <span className="min-w-0 flex-1 truncate text-[11.5px] text-[var(--sx-text-secondary)]">
                    {runningSummary}
                  </span>
                </>
              )}
            </div>
          ) : (
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-0.5 text-[12px]">
              <span className="font-medium text-[var(--sx-text-primary)] tabular-nums">
                {progress.completedCount}/{progress.totalCount} done
              </span>
              <span className="text-[var(--sx-text-muted)]">·</span>
              <span className="text-[11.5px] text-[var(--sx-text-secondary)] tabular-nums">
                {isAllDone
                  ? 'All tasks complete'
                  : `${progress.remainingCount} ${progress.remainingCount === 1 ? 'task' : 'tasks'} left`}
              </span>
              {progress.currentStepTitle && !isAllDone && (
                <>
                  <span className="hidden text-[var(--sx-text-muted)] sm:inline">·</span>
                  <span className="hidden min-w-0 truncate text-[11.5px] text-[var(--sx-text-muted)] sm:inline">
                    {progress.currentStepTitle}
                  </span>
                </>
              )}
            </div>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-2.5">
          {progress.totalCount > 0 && (
            <div className="flex items-center gap-2">
              {hasRunningAgents && (
                <span className="hidden font-mono text-[11px] text-[var(--sx-text-muted)] tabular-nums sm:inline">
                  {progress.completedCount}/{progress.totalCount} done
                </span>
              )}
              <div className="h-1.5 w-20 overflow-hidden rounded-full bg-[var(--sx-surface)]">
                <div
                  className={`h-full rounded-full transition-all duration-300 ${
                    isAllDone ? 'bg-[var(--sx-success)]' : 'bg-[var(--sx-accent)]'
                  }`}
                  style={{ width: `${progress.percent}%` }}
                />
              </div>
              <span className="w-8 text-right font-mono text-[11px] font-medium text-[var(--sx-text-secondary)] tabular-nums">
                {progress.percent}%
              </span>
            </div>
          )}
          {expanded ? (
            <ChevronDown className="h-3.5 w-3.5 text-[var(--sx-text-muted)]" aria-hidden="true" />
          ) : (
            <ChevronUp className="h-3.5 w-3.5 text-[var(--sx-text-muted)]" aria-hidden="true" />
          )}
        </div>
      </button>

      {expanded && (
        <div className="max-h-64 overflow-y-auto border-t border-[var(--sx-border-subtle)] bg-[var(--sx-canvas)]/60">
          {dockAgents.all.length > 0 && (
            <div data-testid="dock-running-agents" className="space-y-1.5 px-3 py-2">
              <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--sx-text-muted)]">
                <span className="inline-flex items-center gap-1.5 font-medium text-[var(--sx-text-primary)]">
                  <Bot className="h-3 w-3 text-[var(--sx-text-muted)]" aria-hidden="true" />
                  <span>Agents</span>
                  <span className="font-mono font-normal text-[var(--sx-text-muted)] tabular-nums">
                    · {dockAgents.running.length} running
                  </span>
                </span>
                {onOpenAgentsSidePane && (
                  <button
                    type="button"
                    onClick={() => {
                      setExpanded(false);
                      onOpenAgentsSidePane();
                    }}
                    className="inline-flex items-center gap-1 rounded border border-[var(--sx-border-subtle)] bg-[var(--sx-surface)] px-1.5 py-0.5 text-[10.5px] text-[var(--sx-text-secondary)] transition-colors hover:border-[var(--sx-border-strong)] hover:text-[var(--sx-text-primary)]"
                  >
                    <PanelRight className="h-2.5 w-2.5" aria-hidden="true" />
                    <span>Open side panel</span>
                  </button>
                )}
              </div>

              <div className="space-y-1.5">
                {dockAgents.all.map((sub) => {
                  const isAgentRunning = sub.status === 'running' || sub.status === 'queued';
                  const scopeLabel = sub.lockedFiles.slice(0, 2).join(', ');
                  return (
                    <div
                      key={sub.id}
                      className="flex items-start justify-between gap-2 rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-surface)] px-2.5 py-1.5 transition-colors hover:border-[var(--sx-border-strong)]"
                    >
                      <button
                        type="button"
                        onClick={() => onInspectSubagent?.(sub.id)}
                        className="flex min-w-0 flex-1 items-start gap-2 text-left"
                      >
                        {isAgentRunning ? (
                          <Loader2
                            className="mt-0.5 h-3.5 w-3.5 shrink-0 animate-spin text-[var(--sx-accent)]"
                            aria-hidden="true"
                          />
                        ) : sub.status === 'completed' ? (
                          <CheckCircle2
                            className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--sx-success)]"
                            aria-hidden="true"
                          />
                        ) : (
                          <AlertTriangle
                            className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--sx-danger)]"
                            aria-hidden="true"
                          />
                        )}
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5 text-[12px]">
                            <span className="truncate font-medium text-[var(--sx-text-primary)]">
                              {sub.title || sub.role.replace('_', ' ')}
                            </span>
                            <span className="rounded border border-[var(--sx-border-subtle)] bg-[var(--sx-canvas)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--sx-text-muted)]">
                              {sub.role.replace('_', ' ')}
                            </span>
                            {scopeLabel && (
                              <span className="inline-flex items-center gap-1 rounded border border-[var(--sx-border-subtle)] bg-[var(--sx-canvas)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--sx-text-muted)]">
                                <Lock className="h-2.5 w-2.5" aria-hidden="true" />
                                {scopeLabel}
                              </span>
                            )}
                          </div>
                          <div className="mt-0.5 truncate font-mono text-[11px] text-[var(--sx-text-secondary)]">
                            {isAgentRunning
                              ? sub.liveStep || sub.task
                              : sub.status === 'failed'
                                ? formatAgentErrorText(sub.outputSummary || sub.task)
                                : sub.outputSummary
                                  ? sub.outputSummary.replace(/\s+/g, ' ').slice(0, 120)
                                  : sub.task}
                          </div>
                        </div>
                      </button>

                      <div className="flex shrink-0 items-center gap-2 font-mono text-[10.5px] text-[var(--sx-text-muted)] tabular-nums">
                        {sub.stepCount !== undefined && (
                          <span>
                            {sub.stepCount}/{sub.maxSteps ?? 20}
                          </span>
                        )}
                        {sub.durationMs !== undefined && sub.durationMs > 0 && (
                          <span>{formatDurationSeconds(sub.durationMs)}</span>
                        )}
                        <span className="hidden max-w-[140px] truncate md:inline">{sub.modelId}</span>
                        {isAgentRunning && onCancelSubagent && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              void onCancelSubagent(sub.id);
                            }}
                            title="Stop agent"
                            className="inline-flex items-center gap-1 rounded border border-[var(--sx-border-strong)] px-1.5 py-0.5 text-[10px] text-[var(--sx-text-secondary)] hover:border-[var(--sx-danger)]/50 hover:text-[var(--sx-danger)]"
                          >
                            <Square className="h-2 w-2 fill-current" aria-hidden="true" />
                            Stop
                          </button>
                        )}
                        {sub.status === 'failed' && onRetrySubagent && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              void onRetrySubagent(sub.id);
                            }}
                            title="Retry agent"
                            className="inline-flex items-center gap-1 rounded border border-[var(--sx-border-strong)] px-1.5 py-0.5 text-[10px] text-[var(--sx-text-primary)] hover:bg-[var(--sx-hover)]"
                          >
                            <RotateCcw className="h-2 w-2" aria-hidden="true" />
                            Retry
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {progress.steps.length > 0 && (
            <div
              className={`space-y-1 px-3 py-2 ${
                dockAgents.all.length > 0 ? 'border-t border-[var(--sx-border-subtle)]' : ''
              }`}
            >
              {dockAgents.all.length > 0 && (
                <div className="mb-1 flex items-center justify-between text-[11px] text-[var(--sx-text-muted)]">
                  <span className="font-medium text-[var(--sx-text-primary)]">Tasks</span>
                  <span className="font-mono tabular-nums">
                    {progress.completedCount}/{progress.totalCount} done
                  </span>
                </div>
              )}
              {progress.steps.map((step, idx) => (
                <div key={step.id} className="flex items-start gap-2 text-[12px]">
                  {step.status === 'completed' ? (
                    <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--sx-success)]" aria-hidden="true" />
                  ) : step.status === 'in_progress' ? (
                    <Loader2 className="mt-0.5 h-3.5 w-3.5 shrink-0 animate-spin text-[var(--sx-accent)]" aria-hidden="true" />
                  ) : step.status === 'failed' ? (
                    <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--sx-danger)]" aria-hidden="true" />
                  ) : (
                    <Circle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--sx-text-muted)]" aria-hidden="true" />
                  )}
                  <span
                    className={`min-w-0 flex-1 leading-snug ${
                      step.status === 'completed'
                        ? 'text-[var(--sx-text-muted)] line-through'
                        : step.status === 'in_progress'
                          ? 'font-medium text-[var(--sx-text-primary)]'
                          : 'text-[var(--sx-text-secondary)]'
                    }`}
                  >
                    <span className="mr-1.5 font-mono text-[11px] text-[var(--sx-text-muted)]">{idx + 1}.</span>
                    {step.title}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
