import React, { useState } from 'react';
import { CheckCircle2, Play, XCircle } from 'lucide-react';
import { api } from '../api/client';
import type { EvaluationRun } from '../core/types';

interface EvaluationsViewProps {
  evaluations: EvaluationRun[];
  onRefresh: () => Promise<void>;
  onNotify: (msg: string, tone?: 'info' | 'error' | 'success') => void;
}

export const EvaluationsView: React.FC<EvaluationsViewProps> = ({ evaluations, onRefresh, onNotify }) => {
  const [running, setRunning] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(evaluations[0]?.id ?? null);

  const activeEval = evaluations.find((e) => e.id === selectedId) ?? evaluations[0] ?? null;

  const handleRunSuite = async () => {
    setRunning(true);
    try {
      const { evaluation } = await api.runEvaluations();
      setSelectedId(evaluation.id);
      await onRefresh();
      onNotify(
        `Evaluation complete: ${evaluation.passedTasks}/${evaluation.totalTasks} tasks passed (${evaluation.passRate}%).`,
        evaluation.passedTasks === evaluation.totalTasks ? 'success' : 'info'
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Evaluation run failed.', 'error');
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="h-full overflow-y-auto px-6 py-7">
      <div className="mx-auto max-w-6xl space-y-8">
        <header className="flex flex-wrap items-end justify-between gap-4 border-b border-[var(--sx-border-subtle)] pb-5">
          <div className="max-w-2xl">
            <h1 className="text-xl font-semibold tracking-tight text-[var(--sx-text-primary)]">
              Evaluations &amp; Reliability Benchmarks
            </h1>
            <p className="mt-1 text-[13px] leading-relaxed text-[var(--sx-text-secondary)]">
              Reproducible deterministic benchmarks testing ShreyX orchestration independently of underlying LLMs:
              sandbox boundaries, local-only routing invariants, file edit/rollback integrity, context compaction, and
              loop-guard recovery.
            </p>
          </div>
          <button
            type="button"
            disabled={running}
            onClick={() => void handleRunSuite()}
            className="inline-flex items-center gap-1.5 rounded-[var(--sx-radius-sm)] bg-[var(--sx-accent)] px-4 py-2 text-xs font-semibold text-[var(--sx-accent-ink)] hover:bg-[var(--sx-accent-hover)] disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
          >
            <Play className="h-3.5 w-3.5" aria-hidden="true" />
            {running ? 'Running Suite...' : 'Run Core Evaluation Suite'}
          </button>
        </header>

        {evaluations.length === 0 ? (
          <div className="rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] p-8 text-center">
            <h2 className="text-sm font-semibold text-[var(--sx-text-primary)]">No Benchmark Runs Recorded Yet</h2>
            <p className="mx-auto mt-1.5 max-w-lg text-xs leading-relaxed text-[var(--sx-text-secondary)]">
              Run the Core Reliability &amp; Safety Suite to execute real isolated workspace tests and persist baseline
              metrics in SQLite for regression tracking.
            </p>
            <button
              type="button"
              disabled={running}
              onClick={() => void handleRunSuite()}
              className="mt-4 inline-flex items-center gap-1.5 rounded-[var(--sx-radius-sm)] bg-[var(--sx-accent)] px-4 py-2 text-xs font-semibold text-[var(--sx-accent-ink)] hover:bg-[var(--sx-accent-hover)]"
            >
              <Play className="h-3.5 w-3.5" aria-hidden="true" />
              Run First Evaluation
            </button>
          </div>
        ) : (
          <div className="space-y-6">
            {/* Historical Runs Ledger */}
            <div className="overflow-x-auto rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)]">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-[var(--sx-border-subtle)] bg-[var(--sx-raised)]/60 text-[var(--sx-text-muted)]">
                  <tr>
                    <th className="px-4 py-2.5 font-medium">Suite</th>
                    <th className="px-4 py-2.5 font-medium">Orchestration Config</th>
                    <th className="px-4 py-2.5 font-medium text-right">Pass Rate</th>
                    <th className="px-4 py-2.5 font-medium text-right">Passed</th>
                    <th className="px-4 py-2.5 font-medium text-right">Avg Latency</th>
                    <th className="px-4 py-2.5 font-medium text-right">Tool Failures</th>
                    <th className="px-4 py-2.5 font-medium text-right">Recorded</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--sx-border-subtle)]">
                  {evaluations.map((run) => {
                    const isSelected = activeEval?.id === run.id;
                    return (
                      <tr
                        key={run.id}
                        className={
                          isSelected
                            ? 'bg-[var(--sx-accent-surface)]/55'
                            : 'hover:bg-[var(--sx-hover)]/35 transition-colors'
                        }
                      >
                        <td className="px-4 py-3 font-medium text-[var(--sx-text-primary)]">
                          <button
                            type="button"
                            onClick={() => setSelectedId(run.id)}
                            className="text-left hover:text-[var(--sx-accent)]"
                          >
                            {run.suiteName}
                          </button>
                        </td>
                        <td className="px-4 py-3 font-mono text-[11px] text-[var(--sx-text-secondary)]">
                          {run.orchestrationConfig}
                        </td>
                        <td
                          className={`px-4 py-3 text-right font-mono font-semibold tabular-nums ${
                            run.passRate === 100 ? 'text-[var(--sx-success)]' : 'text-[var(--sx-warning)]'
                          }`}
                        >
                          {run.passRate.toFixed(1)}%
                        </td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums text-[var(--sx-text-primary)]">
                          {run.passedTasks}/{run.totalTasks}
                        </td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums text-[var(--sx-text-secondary)]">
                          {run.avgLatencyMs}ms
                        </td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums text-[var(--sx-text-secondary)]">
                          {run.toolFailureCount}
                        </td>
                        <td className="px-4 py-3 text-right font-mono text-[11px] tabular-nums text-[var(--sx-text-muted)]">
                          {new Date(run.createdAt).toLocaleString()}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Selected Evaluation Task Breakdown */}
            {activeEval && (
              <section className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-sm font-semibold text-[var(--sx-text-primary)]">
                    Task Breakdown — {activeEval.suiteName}
                  </h2>
                  <span className="font-mono text-xs text-[var(--sx-text-muted)] tabular-nums">
                    Run ID: {activeEval.id}
                  </span>
                </div>

                <div className="divide-y divide-[var(--sx-border-subtle)] overflow-hidden rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)]">
                  {activeEval.results.map((task) => (
                    <div key={task.taskId} className="flex flex-wrap items-start justify-between gap-4 px-4 py-3 text-xs">
                      <div className="min-w-0">
                        <div className="font-medium text-[var(--sx-text-primary)]">{task.name}</div>
                        <div className="mt-0.5 text-[var(--sx-text-secondary)]">{task.details}</div>
                        <div className="mt-1 font-mono text-[11px] text-[var(--sx-text-muted)]">
                          {task.category} · {task.taskId}
                        </div>
                      </div>
                      <div className="text-right font-mono tabular-nums shrink-0">
                        <div
                          className={`inline-flex items-center gap-1 font-semibold ${
                            task.passed ? 'text-[var(--sx-success)]' : 'text-[var(--sx-danger)]'
                          }`}
                        >
                          {task.passed ? (
                            <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                          ) : (
                            <XCircle className="h-3.5 w-3.5" aria-hidden="true" />
                          )}
                          {task.passed ? 'PASS' : 'FAIL'}
                        </div>
                        <div className="mt-0.5 text-[11px] text-[var(--sx-text-muted)]">{task.durationMs}ms</div>
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
