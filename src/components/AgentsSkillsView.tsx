import React from 'react';
import { Bot, FileText, ShieldCheck } from 'lucide-react';
import { api, type HealthResponse } from '../api/client';
import type { AgentRole, ProviderWithStatus, RoutingPolicy, SubagentRun } from '../core/types';

interface AgentsSkillsViewProps {
  providers: ProviderWithStatus[];
  routingPolicy: RoutingPolicy;
  health: HealthResponse | null;
  subagents: SubagentRun[];
  onRefresh: () => Promise<void>;
  onNotify: (msg: string, tone?: 'info' | 'error' | 'success') => void;
}

const ROLE_PROFILES: Array<{
  role: AgentRole;
  title: string;
  purpose: string;
  tools: string[];
}> = [
  {
    role: 'orchestrator',
    title: 'Orchestrator',
    purpose: 'Coordinates multi-step tasks, maintains execution plans, and delegates to specialists.',
    tools: ['list_files', 'read_file', 'search_code', 'edit_file', 'write_file', 'run_command', 'git_*', 'update_plan'],
  },
  {
    role: 'planner',
    title: 'Planner',
    purpose: 'Inspects repository structure and drafts ordered, verifiable implementation plans.',
    tools: ['list_files', 'read_file', 'search_code', 'git_status', 'update_plan'],
  },
  {
    role: 'architect',
    title: 'Architect',
    purpose: 'Evaluates module boundaries, API contracts, and trade-offs across the codebase.',
    tools: ['list_files', 'read_file', 'search_code', 'git_log'],
  },
  {
    role: 'developer',
    title: 'Developer',
    purpose: 'Implements scoped features and refactors with minimal blast radius.',
    tools: ['list_files', 'read_file', 'search_code', 'edit_file', 'write_file', 'run_command'],
  },
  {
    role: 'debugger',
    title: 'Debugger',
    purpose: 'Reproduces failures, isolates root causes, and verifies minimal fixes.',
    tools: ['read_file', 'search_code', 'edit_file', 'run_command', 'git_diff'],
  },
  {
    role: 'tester',
    title: 'Tester',
    purpose: 'Writes and runs unit/integration checks to verify actual behavior.',
    tools: ['read_file', 'search_code', 'edit_file', 'write_file', 'run_command'],
  },
  {
    role: 'code_reviewer',
    title: 'Code Reviewer',
    purpose: 'Audits diffs for regressions, missing edge cases, and readability.',
    tools: ['read_file', 'search_code', 'git_diff', 'git_status'],
  },
  {
    role: 'security_reviewer',
    title: 'Security Reviewer',
    purpose: 'Inspects trust boundaries, command safety, injection risks, and secret handling.',
    tools: ['read_file', 'search_code', 'git_diff'],
  },
];

export const AgentsSkillsView: React.FC<AgentsSkillsViewProps> = ({
  providers,
  routingPolicy,
  health,
  subagents,
  onRefresh,
  onNotify,
}) => {
  const allModels = providers.flatMap((p) =>
    p.models.map((m) => ({
      id: m.id,
      label: `${m.displayName} (${p.name})`,
    }))
  );

  const handleAssignModel = async (role: AgentRole, modelId: string) => {
    const nextOverrides = { ...routingPolicy.roleOverrides };
    if (!modelId) {
      delete nextOverrides[role];
    } else {
      nextOverrides[role] = modelId;
    }
    try {
      await api.updateRoutingPolicy({ roleOverrides: nextOverrides });
      await onRefresh();
      onNotify(`Updated model assignment for ${role.replace('_', ' ')}.`, 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to update role assignment.', 'error');
    }
  };

  const instructionFiles = health?.repoContext?.instructionFiles ?? [];

  return (
    <div className="h-full overflow-y-auto px-6 py-7">
      <div className="mx-auto max-w-4xl space-y-8">
        <header className="border-b border-[var(--sx-border-subtle)] pb-5">
          <h1 className="text-[20px] font-semibold tracking-tight text-[var(--sx-text-primary)]">
            Agents &amp; skills
          </h1>
          <p className="mt-1 text-[13px] leading-relaxed text-[var(--sx-text-secondary)]">
            Specialist roles operate with least-privilege tool boundaries and optional per-role model overrides, grounded in repository instruction files.
          </p>
        </header>

        {/* Specialist Roles & Per-Role Model Assignments */}
        <section className="space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-[13px] font-medium text-[var(--sx-text-primary)]">Specialist roles</h2>
            <span className="font-mono text-[11px] text-[var(--sx-text-muted)]">
              {ROLE_PROFILES.length} roles · {subagents.length} runs in active session
            </span>
          </div>

          <div className="divide-y divide-[var(--sx-border-subtle)] rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)]">
            {ROLE_PROFILES.map((profile) => {
              const assignedModel = routingPolicy.roleOverrides[profile.role] ?? '';
              return (
                <div
                  key={profile.role}
                  className="flex flex-col gap-3 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <Bot className="h-3.5 w-3.5 shrink-0 text-[var(--sx-text-muted)]" aria-hidden="true" />
                      <span className="text-[13px] font-medium text-[var(--sx-text-primary)]">{profile.title}</span>
                    </div>
                    <p className="mt-0.5 text-[12px] text-[var(--sx-text-secondary)]">{profile.purpose}</p>
                    <div className="mt-1.5 flex flex-wrap gap-1.5 font-mono text-[10.5px] text-[var(--sx-text-muted)]">
                      {profile.tools.map((t) => (
                        <span key={t}>{t}</span>
                      ))}
                    </div>
                  </div>

                  <div className="w-full shrink-0 sm:w-56">
                    <label className="sr-only" htmlFor={`role-model-${profile.role}`}>
                      Model override for {profile.title}
                    </label>
                    <select
                      id={`role-model-${profile.role}`}
                      value={assignedModel}
                      onChange={(e) => void handleAssignModel(profile.role, e.target.value)}
                      className="w-full rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-surface)] px-2.5 py-1.5 text-[12px] text-[var(--sx-text-primary)] focus:border-[var(--sx-border-strong)] focus:outline-none"
                    >
                      <option value="">Auto ({routingPolicy.mode})</option>
                      {allModels.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.label}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              );
            })}
          </div>
        </section>

        {/* Repository Skills & Instruction Files */}
        <section className="space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-[13px] font-medium text-[var(--sx-text-primary)]">
              Workspace instruction files &amp; skills
            </h2>
            <span className="font-mono text-[11px] text-[var(--sx-text-muted)]">
              AGENTS.md · CLAUDE.md · GEMINI.md · SHREYX.md
            </span>
          </div>

          {instructionFiles.length === 0 ? (
            <div className="rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] p-4 text-[12.5px] text-[var(--sx-text-muted)]">
              No repository instruction files detected in the active workspace root. Add an <span className="font-mono text-[var(--sx-text-secondary)]">AGENTS.md</span> file to supply project conventions and reusable instructions automatically.
            </div>
          ) : (
            <div className="space-y-2.5">
              {instructionFiles.map((file) => (
                <div
                  key={file.file}
                  className="rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] p-4"
                >
                  <div className="flex items-center gap-2 font-mono text-[12px] font-medium text-[var(--sx-text-primary)]">
                    <FileText className="h-3.5 w-3.5 text-[var(--sx-text-muted)]" aria-hidden="true" />
                    {file.file}
                  </div>
                  <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap font-mono text-[11.5px] leading-relaxed text-[var(--sx-text-secondary)]">
                    {file.content}
                  </pre>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* Protocol Bridges */}
        {health?.ecosystem && (
          <section className="rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] p-4">
            <div className="flex items-center gap-2 text-[13px] font-medium text-[var(--sx-text-primary)]">
              <ShieldCheck className="h-4 w-4 text-[var(--sx-text-muted)]" aria-hidden="true" />
              Extensibility &amp; protocol support
            </div>
            <div className="mt-3 grid grid-cols-1 gap-3 text-[12px] sm:grid-cols-3">
              <div>
                <div className="text-[var(--sx-text-muted)]">MCP</div>
                <div className="mt-0.5 text-[var(--sx-text-secondary)]">{health.ecosystem.mcpSupport}</div>
              </div>
              <div>
                <div className="text-[var(--sx-text-muted)]">ACP</div>
                <div className="mt-0.5 text-[var(--sx-text-secondary)]">{health.ecosystem.acpSupport}</div>
              </div>
              <div>
                <div className="text-[var(--sx-text-muted)]">IDE / CLI Bridge</div>
                <div className="mt-0.5 text-[var(--sx-text-secondary)]">{health.ecosystem.bridgeAdapter}</div>
              </div>
            </div>
          </section>
        )}
      </div>
    </div>
  );
};
