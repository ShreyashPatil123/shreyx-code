import React, { useMemo, useState } from 'react';
import { CheckCircle2, ChevronDown, ChevronUp, Circle, Loader2, ListChecks, XCircle } from 'lucide-react';
import type { ArtifactRecord, PlanStep } from '../core/types';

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

interface ProjectProgressBarProps {
  planSteps: PlanStep[];
  artifacts: ArtifactRecord[];
  isRunning?: boolean;
}

/**
 * Persistent, compact Project Completion Progress Counter anchored directly above the workspace composer.
 * Shows exact completed vs. remaining task counts, percentage bar, active milestone, and an expandable task list.
 */
export const ProjectProgressBar: React.FC<ProjectProgressBarProps> = ({
  planSteps,
  artifacts,
  isRunning = false,
}) => {
  const [expanded, setExpanded] = useState(false);

  const progress = useMemo(
    () => computeProjectProgress(planSteps, artifacts),
    [planSteps, artifacts]
  );

  if (progress.totalCount === 0) return null;

  const isAllDone = progress.remainingCount === 0;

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
          {isAllDone ? (
            <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[var(--sx-success)]" aria-hidden="true" />
          ) : isRunning ? (
            <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--sx-accent)]" aria-hidden="true" />
          ) : (
            <ListChecks className="h-3.5 w-3.5 shrink-0 text-[var(--sx-text-muted)]" aria-hidden="true" />
          )}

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
        </div>

        <div className="flex shrink-0 items-center gap-2.5">
          <div className="flex items-center gap-2">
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
          {expanded ? (
            <ChevronDown className="h-3.5 w-3.5 text-[var(--sx-text-muted)]" aria-hidden="true" />
          ) : (
            <ChevronUp className="h-3.5 w-3.5 text-[var(--sx-text-muted)]" aria-hidden="true" />
          )}
        </div>
      </button>

      {expanded && (
        <div className="max-h-48 space-y-1 overflow-y-auto border-t border-[var(--sx-border-subtle)] bg-[var(--sx-canvas)]/60 px-3 py-2">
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
  );
};
