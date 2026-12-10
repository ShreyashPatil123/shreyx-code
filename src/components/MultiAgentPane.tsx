import React, { useState } from 'react';
import {
  Bot,
  CheckCircle2,
  Loader2,
  Lock,
  Plus,
  Square,
  XCircle,
} from 'lucide-react';
import type { AgentRole, SubagentRun } from '../core/types';
import { Button } from './ui/Controls';

interface MultiAgentPaneProps {
  subagents: SubagentRun[];
  selectedSubagentId: string | null;
  onSelectSubagent: (id: string | null) => void;
  onSpawnSubagent: (role: AgentRole, task: string) => Promise<void>;
  onCancelSubagent: (id: string) => Promise<void>;
}

const DELEGATABLE_ROLES: Array<{ id: AgentRole; label: string }> = [
  { id: 'developer', label: 'Developer' },
  { id: 'debugger', label: 'Debugger' },
  { id: 'tester', label: 'Tester' },
  { id: 'code_reviewer', label: 'Code Reviewer' },
  { id: 'security_reviewer', label: 'Security Reviewer' },
  { id: 'architect', label: 'Architect' },
  { id: 'researcher', label: 'Researcher' },
  { id: 'ui_reviewer', label: 'UI Reviewer' },
];

export const MultiAgentPane: React.FC<MultiAgentPaneProps> = ({
  subagents,
  selectedSubagentId,
  onSelectSubagent,
  onSpawnSubagent,
  onCancelSubagent,
}) => {
  const [showSpawn, setShowSpawn] = useState(false);
  const [role, setRole] = useState<AgentRole>('code_reviewer');
  const [task, setTask] = useState('');
  const [spawning, setSpawning] = useState(false);

  const selected = subagents.find((s) => s.id === selectedSubagentId) ?? subagents[0] ?? null;

  const runningCount = subagents.filter((s) => s.status === 'running' || s.status === 'queued').length;
  const completedCount = subagents.filter((s) => s.status === 'completed').length;

  const handleSpawn = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!task.trim() || spawning) return;
    setSpawning(true);
    try {
      await onSpawnSubagent(role, task.trim());
      setTask('');
      setShowSpawn(false);
    } finally {
      setSpawning(false);
    }
  };

  return (
    <div className="flex h-full flex-col bg-[var(--sx-panel)]">
      {/* Header */}
      <div className="flex items-center justify-between gap-2 border-b border-[var(--sx-border-subtle)] px-3 py-2">
        <div className="flex items-center gap-2">
          <Bot className="h-3.5 w-3.5 text-[var(--sx-text-muted)]" aria-hidden="true" />
          <span className="text-[12px] font-medium text-[var(--sx-text-primary)]">Parallel agents</span>
          <span className="font-mono text-[11px] text-[var(--sx-text-muted)] tabular-nums">
            {runningCount} active · {completedCount} done
          </span>
        </div>
        <Button variant="secondary" size="sm" onClick={() => setShowSpawn((v) => !v)}>
          <Plus className="h-3 w-3" aria-hidden="true" />
          <span>Delegate</span>
        </Button>
      </div>

      {/* Inline Specialist Spawner */}
      {showSpawn && (
        <form
          onSubmit={handleSpawn}
          className="space-y-2 border-b border-[var(--sx-border-subtle)] bg-[var(--sx-surface)] p-3"
        >
          <div className="flex items-center gap-2">
            <label htmlFor="subagent-role" className="text-[11px] text-[var(--sx-text-muted)]">
              Role
            </label>
            <select
              id="subagent-role"
              value={role}
              onChange={(e) => setRole(e.target.value as AgentRole)}
              className="h-7 flex-1 rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-canvas)] px-2 text-[12px] text-[var(--sx-text-primary)] focus:outline-none"
            >
              {DELEGATABLE_ROLES.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.label}
                </option>
              ))}
            </select>
          </div>
          <textarea
            rows={2}
            value={task}
            onChange={(e) => setTask(e.target.value)}
            placeholder="Assign a scoped parallel engineering task..."
            className="w-full resize-none rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-canvas)] px-2.5 py-1.5 text-[12px] text-[var(--sx-text-primary)] placeholder:text-[var(--sx-text-muted)] focus:border-[var(--sx-border-strong)] focus:outline-none"
          />
          <div className="flex justify-end gap-1.5">
            <Button variant="tertiary" size="sm" onClick={() => setShowSpawn(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" size="sm" disabled={!task.trim() || spawning}>
              {spawning ? 'Launching...' : 'Launch specialist'}
            </Button>
          </div>
        </form>
      )}

      {/* Agent List + Detail Inspector */}
      {subagents.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center px-6 text-center">
          <Bot className="h-6 w-6 text-[var(--sx-text-muted)]" aria-hidden="true" />
          <p className="mt-2 text-[13px] text-[var(--sx-text-secondary)]">No specialist runs yet</p>
          <p className="mt-1 text-[11.5px] text-[var(--sx-text-muted)]">
            Delegate parallel code review, debugging, testing, or security audits without interrupting the primary session.
          </p>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <div className="max-h-52 shrink-0 divide-y divide-[var(--sx-border-subtle)] overflow-y-auto border-b border-[var(--sx-border-subtle)]">
            {subagents.map((agent) => {
              const isSelected = selected?.id === agent.id;
              return (
                <button
                  key={agent.id}
                  type="button"
                  onClick={() => onSelectSubagent(agent.id)}
                  className={`flex w-full items-start justify-between gap-2 px-3 py-2.5 text-left transition-colors ${
                    isSelected ? 'bg-[var(--sx-hover)]' : 'hover:bg-[var(--sx-hover)]/50'
                  }`}
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      {agent.status === 'running' || agent.status === 'queued' ? (
                        <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--sx-accent)]" aria-hidden="true" />
                      ) : agent.status === 'completed' ? (
                        <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[var(--sx-success)]" aria-hidden="true" />
                      ) : (
                        <XCircle className="h-3.5 w-3.5 shrink-0 text-[var(--sx-danger)]" aria-hidden="true" />
                      )}
                      <span className="text-[12px] font-medium capitalize text-[var(--sx-text-primary)]">
                        {agent.role.replace('_', ' ')}
                      </span>
                      <span className="font-mono text-[10.5px] text-[var(--sx-text-muted)]">{agent.status}</span>
                    </div>
                    <p className="mt-0.5 truncate text-[11.5px] text-[var(--sx-text-secondary)]">{agent.task}</p>
                  </div>
                  {(agent.status === 'running' || agent.status === 'queued') && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        void onCancelSubagent(agent.id);
                      }}
                      title="Cancel specialist"
                      className="shrink-0 rounded p-1 text-[var(--sx-text-muted)] hover:bg-[var(--sx-surface)] hover:text-[var(--sx-danger)]"
                    >
                      <Square className="h-3 w-3 fill-current" aria-hidden="true" />
                    </button>
                  )}
                </button>
              );
            })}
          </div>

          {selected && (
            <div className="min-h-0 flex-1 overflow-y-auto p-3.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[13px] font-medium capitalize text-[var(--sx-text-primary)]">
                  {selected.role.replace('_', ' ')}
                </span>
                <span className="font-mono text-[11px] text-[var(--sx-text-muted)]">{selected.modelId}</span>
              </div>

              <p className="mt-1.5 text-[12px] text-[var(--sx-text-secondary)]">{selected.task}</p>

              <div className="mt-3 flex flex-wrap gap-3 border-y border-[var(--sx-border-subtle)] py-2 font-mono text-[11px] text-[var(--sx-text-muted)] tabular-nums">
                <span>in {(selected.inputTokens ?? 0).toLocaleString()}</span>
                <span>out {(selected.outputTokens ?? 0).toLocaleString()}</span>
                <span>depth {selected.depth}</span>
              </div>

              {selected.lockedFiles.length > 0 && (
                <div className="mt-3">
                  <div className="mb-1 flex items-center gap-1 text-[11px] text-[var(--sx-text-muted)]">
                    <Lock className="h-3 w-3" aria-hidden="true" />
                    Scoped files
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {selected.lockedFiles.map((f) => (
                      <span
                        key={f}
                        className="rounded border border-[var(--sx-border-subtle)] bg-[var(--sx-surface)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--sx-text-secondary)]"
                      >
                        {f}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              <div className="mt-3">
                <div className="mb-1 text-[11px] text-[var(--sx-text-muted)]">Specialist report</div>
                <div className="whitespace-pre-wrap rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-canvas)] p-2.5 text-[12px] leading-[1.6] text-[var(--sx-text-secondary)]">
                  {selected.outputSummary || 'Specialist is working through scoped workspace tools...'}
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
