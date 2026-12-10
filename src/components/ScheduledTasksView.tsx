import React, { useState } from 'react';
import { CalendarClock, MoreHorizontal, Pause, Play, Plus, Trash2, X } from 'lucide-react';
import { api } from '../api/client';
import type {
  AgentRole,
  ExecutionEnvironment,
  ProjectRecord,
  ScheduledTaskRecord,
} from '../core/types';
import { ActionMenu, Button } from './ui/Controls';

interface ScheduledTasksViewProps {
  projects: ProjectRecord[];
  activeProjectId: string;
  schedules: ScheduledTaskRecord[];
  onRefresh: () => Promise<void>;
  onOpenSession: (sessionId: string) => void;
  onNotify: (msg: string, tone?: 'info' | 'error' | 'success') => void;
}

const CADENCE_LABELS: Record<ScheduledTaskRecord['cadence'], string> = {
  hourly: 'Every hour',
  daily: 'Daily · 09:00',
  weekly: 'Weekly · Mon 09:00',
  once: 'One-time',
};

export const ScheduledTasksView: React.FC<ScheduledTasksViewProps> = ({
  projects,
  activeProjectId,
  schedules,
  onRefresh,
  onOpenSession,
  onNotify,
}) => {
  const [showCreate, setShowCreate] = useState(false);
  const [name, setName] = useState('');
  const [projectId, setProjectId] = useState(activeProjectId);
  const [cadence, setCadence] = useState<ScheduledTaskRecord['cadence']>('daily');
  const [environment, setEnvironment] = useState<ExecutionEnvironment>('local');
  const [role, setRole] = useState<AgentRole>('orchestrator');
  const [prompt, setPrompt] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [runningId, setRunningId] = useState<string | null>(null);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !prompt.trim() || submitting) return;
    setSubmitting(true);
    try {
      await api.createSchedule({
        projectId: projectId || activeProjectId,
        name: name.trim(),
        prompt: prompt.trim(),
        cadence,
        cronLabel: CADENCE_LABELS[cadence],
        environment,
        role,
      });
      setName('');
      setPrompt('');
      setShowCreate(false);
      await onRefresh();
      onNotify('Scheduled task saved.', 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to create scheduled task.', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleToggle = async (item: ScheduledTaskRecord) => {
    try {
      await api.updateSchedule(item.id, { enabled: !item.enabled });
      await onRefresh();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to update schedule.', 'error');
    }
  };

  const handleDelete = async (item: ScheduledTaskRecord) => {
    try {
      await api.deleteSchedule(item.id);
      await onRefresh();
      onNotify(`Removed "${item.name}".`, 'info');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to remove schedule.', 'error');
    }
  };

  const handleRunNow = async (item: ScheduledTaskRecord) => {
    setRunningId(item.id);
    try {
      const res = await api.runScheduleNow(item.id);
      await onRefresh();
      onNotify(`Started "${item.name}" in a new session.`, 'success');
      onOpenSession(res.session.id);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to run scheduled task.', 'error');
    } finally {
      setRunningId(null);
    }
  };

  const projectNameById = (id: string) => projects.find((p) => p.id === id)?.name ?? 'workspace';

  return (
    <div className="h-full overflow-y-auto px-5 py-6 sm:px-8">
      <div className="mx-auto max-w-4xl space-y-6">
        <header className="flex flex-wrap items-center justify-between gap-4 border-b border-[var(--sx-border-subtle)] pb-4">
          <div>
            <h1 className="text-[18px] font-semibold tracking-tight text-[var(--sx-text-primary)]">
              Scheduled Tasks
            </h1>
            <p className="mt-0.5 text-[12.5px] text-[var(--sx-text-secondary)]">
              Configure repeatable engineering workflows and trigger any task on demand.
            </p>
          </div>
          <Button
            variant="primary"
            size="sm"
            onClick={() => {
              setProjectId(activeProjectId);
              setShowCreate(true);
            }}
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            New schedule
          </Button>
        </header>

        {schedules.length === 0 ? (
          <div className="rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] px-6 py-10 text-center">
            <CalendarClock className="mx-auto h-6 w-6 text-[var(--sx-text-muted)]" aria-hidden="true" />
            <p className="mt-2.5 text-[13.5px] font-medium text-[var(--sx-text-primary)]">No scheduled tasks yet</p>
            <p className="mx-auto mt-1 max-w-md text-[12.5px] text-[var(--sx-text-muted)]">
              Create recurring workspace checks—like nightly security scans, test sweeps, or diff audits—and trigger them on demand.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-[var(--sx-border-subtle)] rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)]">
            {schedules.map((item) => (
              <div
                key={item.id}
                className="flex flex-col gap-3 px-4 py-3.5 sm:flex-row sm:items-start sm:justify-between"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={`h-2 w-2 shrink-0 rounded-full ${
                        item.enabled ? 'bg-[var(--sx-success)]' : 'bg-[var(--sx-text-muted)]'
                      }`}
                    />
                    <span className="text-[13.5px] font-medium text-[var(--sx-text-primary)]">{item.name}</span>
                    <span className="font-mono text-[11px] text-[var(--sx-text-muted)]">
                      {projectNameById(item.projectId)} · {item.cronLabel || item.cadence} · {item.environment}
                    </span>
                  </div>
                  <p className="mt-1 text-[12px] leading-relaxed text-[var(--sx-text-secondary)]">{item.prompt}</p>
                  {item.lastRunAt && (
                    <div className="mt-1.5 flex items-center gap-2 text-[11px] text-[var(--sx-text-muted)]">
                      <span>Last run {new Date(item.lastRunAt).toLocaleString()}</span>
                      {item.lastSessionId && (
                        <button
                          type="button"
                          onClick={() => onOpenSession(item.lastSessionId!)}
                          className="text-[var(--sx-text-secondary)] underline hover:text-[var(--sx-text-primary)]"
                        >
                          Open session
                        </button>
                      )}
                    </div>
                  )}
                </div>

                <div className="flex shrink-0 items-center gap-2">
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={runningId === item.id}
                    onClick={() => void handleRunNow(item)}
                  >
                    <Play className="h-3 w-3" aria-hidden="true" />
                    {runningId === item.id ? 'Starting...' : 'Run now'}
                  </Button>
                  <ActionMenu
                    align="right"
                    triggerLabel={`Actions for ${item.name}`}
                    triggerClassName="inline-flex h-7 w-7 items-center justify-center rounded-[var(--sx-radius-sm)] text-[var(--sx-text-muted)] hover:bg-[var(--sx-hover)] hover:text-[var(--sx-text-primary)]"
                    trigger={<MoreHorizontal className="h-3.5 w-3.5" aria-hidden="true" />}
                    sections={[
                      {
                        id: 'sched-actions',
                        items: [
                          {
                            id: 'toggle',
                            label: item.enabled ? 'Pause schedule' : 'Enable schedule',
                            icon: item.enabled ? Pause : Play,
                            onSelect: () => void handleToggle(item),
                          },
                          {
                            id: 'delete',
                            label: 'Delete schedule',
                            icon: Trash2,
                            danger: true,
                            onSelect: () => void handleDelete(item),
                          },
                        ],
                      },
                    ]}
                  />
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Create Schedule Modal */}
        {showCreate && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs">
            <form
              onSubmit={handleCreate}
              className="w-full max-w-lg space-y-4 rounded-[var(--sx-radius-lg)] border border-[var(--sx-border-strong)] bg-[var(--sx-panel)] p-5 shadow-2xl"
            >
              <div className="flex items-center justify-between">
                <h3 className="text-[14.5px] font-semibold text-[var(--sx-text-primary)]">New Scheduled Task</h3>
                <Button variant="icon" size="sm" aria-label="Close" onClick={() => setShowCreate(false)}>
                  <X className="h-4 w-4" aria-hidden="true" />
                </Button>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="block space-y-1 text-[11.5px]">
                  <span className="text-[var(--sx-text-secondary)]">Task name</span>
                  <input
                    type="text"
                    required
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="Nightly test & typecheck audit"
                    className="h-8 w-full rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-canvas)] px-2.5 text-[12.5px] text-[var(--sx-text-primary)]"
                  />
                </label>

                <label className="block space-y-1 text-[11.5px]">
                  <span className="text-[var(--sx-text-secondary)]">Project</span>
                  <select
                    value={projectId}
                    onChange={(e) => setProjectId(e.target.value)}
                    className="h-8 w-full rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-canvas)] px-2.5 text-[12.5px] text-[var(--sx-text-primary)]"
                  >
                    {projects.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="block space-y-1 text-[11.5px]">
                  <span className="text-[var(--sx-text-secondary)]">Cadence</span>
                  <select
                    value={cadence}
                    onChange={(e) => setCadence(e.target.value as ScheduledTaskRecord['cadence'])}
                    className="h-8 w-full rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-canvas)] px-2.5 text-[12.5px] text-[var(--sx-text-primary)]"
                  >
                    <option value="hourly">Hourly</option>
                    <option value="daily">Daily</option>
                    <option value="weekly">Weekly</option>
                    <option value="once">One-time</option>
                  </select>
                </label>

                <div className="grid grid-cols-2 gap-2">
                  <label className="block space-y-1 text-[11.5px]">
                    <span className="text-[var(--sx-text-secondary)]">Environment</span>
                    <select
                      value={environment}
                      onChange={(e) => setEnvironment(e.target.value as ExecutionEnvironment)}
                      className="h-8 w-full rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-canvas)] px-2 text-[12px] text-[var(--sx-text-primary)]"
                    >
                      <option value="local">Local</option>
                      <option value="worktree">Worktree</option>
                      <option value="cloud">Cloud</option>
                      <option value="ssh">SSH</option>
                    </select>
                  </label>

                  <label className="block space-y-1 text-[11.5px]">
                    <span className="text-[var(--sx-text-secondary)]">Role</span>
                    <select
                      value={role}
                      onChange={(e) => setRole(e.target.value as AgentRole)}
                      className="h-8 w-full rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-canvas)] px-2 text-[12px] text-[var(--sx-text-primary)]"
                    >
                      <option value="orchestrator">Orchestrator</option>
                      <option value="tester">Tester</option>
                      <option value="code_reviewer">Code Reviewer</option>
                      <option value="security_reviewer">Security Reviewer</option>
                      <option value="developer">Developer</option>
                    </select>
                  </label>
                </div>
              </div>

              <label className="block space-y-1 text-[11.5px]">
                <span className="text-[var(--sx-text-secondary)]">Instructions</span>
                <textarea
                  rows={3}
                  required
                  value={prompt}
                  onChange={(e) => setPrompt(e.target.value)}
                  placeholder="Run npm run lint and unit tests, summarize regressions, and propose focused fixes..."
                  className="w-full resize-none rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-canvas)] px-3 py-2 text-[12.5px] text-[var(--sx-text-primary)]"
                />
              </label>

              <div className="flex justify-end gap-2">
                <Button variant="tertiary" size="sm" onClick={() => setShowCreate(false)}>
                  Cancel
                </Button>
                <Button type="submit" variant="primary" size="sm" disabled={submitting || !name.trim() || !prompt.trim()}>
                  {submitting ? 'Saving...' : 'Create schedule'}
                </Button>
              </div>
            </form>
          </div>
        )}
      </div>
    </div>
  );
};
