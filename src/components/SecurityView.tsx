import React, { useEffect, useMemo, useState } from 'react';
import { Check, Shield, Trash2, X } from 'lucide-react';
import { api } from '../api/client';
import type {
  ApprovalRequest,
  AuditEvent,
  ProjectRecord,
  SandboxDisclosure,
  ScopedPermissionRecord,
} from '../core/types';

interface SecurityViewProps {
  project: ProjectRecord;
  sandbox: SandboxDisclosure | null;
  approvals: ApprovalRequest[];
  auditEvents: AuditEvent[];
  onRefresh: () => Promise<void>;
  onNotify: (msg: string, tone?: 'info' | 'error' | 'success') => void;
}

export const SecurityView: React.FC<SecurityViewProps> = ({
  project,
  sandbox,
  approvals,
  auditEvents,
  onRefresh,
  onNotify,
}) => {
  const [auditQuery, setAuditQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [scopedPermissions, setScopedPermissions] = useState<ScopedPermissionRecord[]>([]);

  const loadScopedPermissions = async () => {
    try {
      const res = await api.listScopedPermissions(project.id);
      setScopedPermissions(res.permissions);
    } catch {
      // ignore transient error
    }
  };

  useEffect(() => {
    void loadScopedPermissions();
  }, [project.id, approvals.length]);

  const handleRevokeScopedPermission = async (id: string) => {
    try {
      await api.revokeScopedPermission(id);
      setScopedPermissions((prev) => prev.filter((p) => p.id !== id));
      onNotify('Scoped permission rule revoked.', 'info');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to revoke permission rule.', 'error');
    }
  };

  const filteredAudit = useMemo(() => {
    const q = auditQuery.trim().toLowerCase();
    return auditEvents.filter((evt) => {
      if (categoryFilter !== 'all' && evt.category !== categoryFilter) return false;
      if (!q) return true;
      return (
        evt.action.toLowerCase().includes(q) ||
        evt.category.toLowerCase().includes(q) ||
        evt.outcome.toLowerCase().includes(q)
      );
    });
  }, [auditEvents, auditQuery, categoryFilter]);

  const handleTogglePolicy = async (field: 'allowNetwork' | 'autoApproveSafeCommands', nextValue: boolean) => {
    try {
      await api.updateProjectPolicy(project.id, { [field]: nextValue });
      await onRefresh();
      onNotify('Project security policy updated.', 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to update policy.', 'error');
    }
  };

  const handleResolve = async (id: string, decision: 'approved' | 'denied') => {
    try {
      const res = await api.resolveApproval(id, decision);
      onNotify(res.message, decision === 'approved' ? 'success' : 'info');
      await onRefresh();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Approval resolution failed.', 'error');
    }
  };

  return (
    <div className="h-full overflow-y-auto px-6 py-7">
      <div className="mx-auto max-w-6xl space-y-8">
        {/* Honest Isolation Disclosure */}
        <section className="space-y-4">
          <div className="border-b border-[var(--sx-border-subtle)] pb-5">
            <h1 className="text-xl font-semibold tracking-tight text-[var(--sx-text-primary)]">
              Security, Sandbox &amp; Authorization
            </h1>
            <p className="mt-1 text-[13px] leading-relaxed text-[var(--sx-text-secondary)]">
              Execution boundaries are verified directly against the host runtime rather than assumed.
            </p>
          </div>

          {sandbox && (
            <div className="rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-2 font-semibold text-[var(--sx-text-primary)]">
                  <Shield className="h-4 w-4 text-[var(--sx-accent)]" aria-hidden="true" />
                  <span>Isolation Level: {sandbox.isolationLevel}</span>
                </div>
                <span className="font-mono text-[11px] text-[var(--sx-text-muted)]">{sandbox.platform}</span>
              </div>
              <p className="text-[13px] leading-relaxed text-[var(--sx-text-secondary)]">{sandbox.description}</p>
              <div className="grid grid-cols-1 gap-5 border-t border-[var(--sx-border-subtle)]/70 pt-4 md:grid-cols-2 text-xs">
                <div>
                  <h2 className="mb-2 font-semibold text-[var(--sx-text-primary)]">Enforced Guarantees</h2>
                  <ul className="list-disc space-y-1.5 pl-4 text-[var(--sx-text-secondary)]">
                    {sandbox.guarantees.map((g) => (
                      <li key={g}>{g}</li>
                    ))}
                  </ul>
                </div>
                <div>
                  <h2 className="mb-2 font-semibold text-[var(--sx-text-primary)]">Disclosed Limitations</h2>
                  <ul className="list-disc space-y-1.5 pl-4 text-[var(--sx-text-secondary)]">
                    {sandbox.limitations.map((l) => (
                      <li key={l}>{l}</li>
                    ))}
                  </ul>
                </div>
              </div>
            </div>
          )}
        </section>

        {/* Per-Project Permission Policy */}
        <section className="space-y-3">
          <h2 className="text-sm font-semibold text-[var(--sx-text-primary)]">
            Workspace Permission Policy — {project.name}
          </h2>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 text-xs">
            <div className="flex items-start justify-between gap-4 rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] p-4">
              <div>
                <div className="font-medium text-[var(--sx-text-primary)]">Auto-run Non-Harmful Workspace Commands</div>
                <p className="mt-1 leading-relaxed text-[var(--sx-text-secondary)]">
                  Runs non-harmful inspection, build, typecheck, test, lint, format, and local Git commands immediately.
                  Only harmful or external-impact commands pause for on-screen permission; catastrophic and privileged
                  commands are always blocked.
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={project.autoApproveSafeCommands}
                onClick={() => void handleTogglePolicy('autoApproveSafeCommands', !project.autoApproveSafeCommands)}
                className={`rounded-[var(--sx-radius-sm)] border px-3 py-1.5 font-semibold whitespace-nowrap shrink-0 transition-colors ${
                  project.autoApproveSafeCommands
                    ? 'border-[var(--sx-accent)] bg-[var(--sx-accent)] text-[var(--sx-accent-ink)]'
                    : 'border-[var(--sx-border-subtle)] bg-[var(--sx-raised)] text-[var(--sx-text-secondary)] hover:border-[var(--sx-border-strong)]'
                }`}
              >
                {project.autoApproveSafeCommands ? 'Enabled' : 'Require Approval'}
              </button>
            </div>

            <div className="flex items-start justify-between gap-4 rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] p-4">
              <div>
                <div className="font-medium text-[var(--sx-text-primary)]">Workspace Network Egress Policy</div>
                <p className="mt-1 leading-relaxed text-[var(--sx-text-secondary)]">
                  Controls whether agents may invoke external HTTP tools beyond configured model provider endpoints.
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={project.allowNetwork}
                onClick={() => void handleTogglePolicy('allowNetwork', !project.allowNetwork)}
                className={`rounded-[var(--sx-radius-sm)] border px-3 py-1.5 font-semibold whitespace-nowrap shrink-0 transition-colors ${
                  project.allowNetwork
                    ? 'border-[var(--sx-accent)] bg-[var(--sx-accent)] text-[var(--sx-accent-ink)]'
                    : 'border-[var(--sx-border-subtle)] bg-[var(--sx-raised)] text-[var(--sx-text-secondary)] hover:border-[var(--sx-border-strong)]'
                }`}
              >
                {project.allowNetwork ? 'Allowed' : 'Restricted'}
              </button>
            </div>
          </div>
        </section>

        {/* Command Safety Tiers (Auto-run vs Permission-gated vs Universally Blocked) */}
        {sandbox?.commandPolicyReference && sandbox.commandPolicyReference.length > 0 && (
          <section className="space-y-3">
            <div>
              <h2 className="text-sm font-semibold text-[var(--sx-text-primary)]">
                Terminal Command Safety Matrix
              </h2>
              <p className="mt-0.5 text-xs text-[var(--sx-text-secondary)]">
                Aligned with industry coding-agent safeguards: non-harmful commands run seamlessly, harmful actions wait for on-screen permission, and catastrophic commands are always refused.
              </p>
            </div>
            <div className="grid grid-cols-1 gap-3 lg:grid-cols-3 text-xs">
              {sandbox.commandPolicyReference.map((group) => (
                <div
                  key={group.tier}
                  className="flex flex-col gap-2.5 rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] p-4"
                >
                  <div
                    className={`font-semibold ${
                      group.tier === 'allow'
                        ? 'text-[var(--sx-success)]'
                        : group.tier === 'require_approval'
                          ? 'text-[var(--sx-warning)]'
                          : 'text-[var(--sx-danger)]'
                    }`}
                  >
                    {group.title}
                  </div>
                  <p className="leading-relaxed text-[var(--sx-text-secondary)]">{group.summary}</p>
                  <ul className="space-y-1 border-t border-[var(--sx-border-subtle)]/70 pt-2.5 font-mono text-[11px] text-[var(--sx-text-muted)]">
                    {group.examples.map((ex) => (
                      <li key={ex} className="leading-relaxed">
                        {ex}
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* Saved Project-Scoped "Always Allow" Permissions */}
        <section className="space-y-3">
          <div>
            <h2 className="text-sm font-semibold text-[var(--sx-text-primary)]">
              Saved Project Permissions ({scopedPermissions.length})
            </h2>
            <p className="mt-0.5 text-xs text-[var(--sx-text-secondary)]">
              Narrow rules created via &ldquo;Always allow&rdquo; apply only to this project and never grant wildcard or destructive access.
            </p>
          </div>
          {scopedPermissions.length === 0 ? (
            <div className="rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] p-4 text-xs text-[var(--sx-text-muted)]">
              No persistent &ldquo;Always allow&rdquo; rules saved for {project.name}.
            </div>
          ) : (
            <div className="divide-y divide-[var(--sx-border-subtle)] overflow-hidden rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)]">
              {scopedPermissions.map((rule) => (
                <div
                  key={rule.id}
                  className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-xs"
                >
                  <div className="min-w-0">
                    <div className="font-medium text-[var(--sx-text-primary)]">{rule.label}</div>
                    <div className="mt-0.5 font-mono text-[11px] text-[var(--sx-text-muted)] tabular-nums">
                      {rule.actionType} · scope: {rule.scopeKey} · saved {new Date(rule.createdAt).toLocaleString()}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleRevokeScopedPermission(rule.id)}
                    aria-label={`Revoke ${rule.label}`}
                    className="inline-flex items-center gap-1 whitespace-nowrap shrink-0 rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-raised)] px-2.5 py-1 text-[11.5px] text-[var(--sx-text-secondary)] transition-colors hover:border-[var(--sx-border-strong)] hover:text-[var(--sx-danger)]"
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Revoke</span>
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* Approval Queue */}
        <section className="space-y-3">
          <h2 className="text-sm font-semibold text-[var(--sx-text-primary)]">
            Authorization Queue ({approvals.length})
          </h2>
          {approvals.length === 0 ? (
            <div className="rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] p-5 text-xs text-[var(--sx-text-muted)]">
              No pending or historical approval requests recorded yet. Running a harmful command (such as{' '}
              <span className="font-mono text-[var(--sx-text-primary)]">rm -rf</span>,{' '}
              <span className="font-mono text-[var(--sx-text-primary)]">npm install</span>, or{' '}
              <span className="font-mono text-[var(--sx-text-primary)]">git push --force</span>) pauses and shows an
              on-screen permission prompt directly inside your active project workspace.
            </div>
          ) : (
            <div className="divide-y divide-[var(--sx-border-subtle)] overflow-hidden rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)]">
              {approvals.map((apr) => (
                <div key={apr.id} className="flex flex-wrap items-center justify-between gap-4 px-4 py-3 text-xs">
                  <div className="min-w-0">
                    <div className="font-medium text-[var(--sx-text-primary)]">{apr.summary}</div>
                    <div className="mt-0.5 font-mono text-[11px] text-[var(--sx-text-muted)] tabular-nums">
                      {apr.actionType} · Risk: {apr.riskLevel} · Status: {apr.status} ·{' '}
                      {new Date(apr.createdAt).toLocaleString()}
                    </div>
                  </div>
                  {apr.status === 'pending' ? (
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => void handleResolve(apr.id, 'approved')}
                        className="inline-flex items-center gap-1 rounded-[var(--sx-radius-sm)] bg-[var(--sx-accent)] px-3 py-1.5 font-semibold text-[var(--sx-accent-ink)] hover:bg-[var(--sx-accent-hover)]"
                      >
                        <Check className="h-3.5 w-3.5" aria-hidden="true" />
                        Approve
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleResolve(apr.id, 'denied')}
                        className="inline-flex items-center gap-1 rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-raised)] px-3 py-1.5 font-medium text-[var(--sx-text-primary)] hover:bg-[var(--sx-hover)]"
                      >
                        <X className="h-3.5 w-3.5" aria-hidden="true" />
                        Deny
                      </button>
                    </div>
                  ) : (
                    <span className="font-mono text-[11px] font-medium capitalize text-[var(--sx-text-muted)]">
                      {apr.status}
                    </span>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>

        {/* Execution Audit Log */}
        <section className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-sm font-semibold text-[var(--sx-text-primary)]">Execution Audit Log</h2>
            <div className="flex items-center gap-2 text-xs">
              <label htmlFor="audit-search" className="sr-only">
                Filter audit events
              </label>
              <input
                id="audit-search"
                type="search"
                value={auditQuery}
                onChange={(e) => setAuditQuery(e.target.value)}
                placeholder="Filter actions..."
                className="rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-raised)] px-2.5 py-1.5 text-xs text-[var(--sx-text-primary)] placeholder:text-[var(--sx-text-muted)] focus:border-[var(--sx-accent)] focus:outline-none"
              />
              <label htmlFor="audit-category" className="sr-only">
                Filter audit category
              </label>
              <select
                id="audit-category"
                value={categoryFilter}
                onChange={(e) => setCategoryFilter(e.target.value)}
                className="rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-raised)] px-2.5 py-1.5 text-xs text-[var(--sx-text-primary)] focus:border-[var(--sx-accent)] focus:outline-none"
              >
                <option value="all">All Categories</option>
                <option value="tool">Tool</option>
                <option value="approval">Approval</option>
                <option value="provider">Provider</option>
                <option value="git">Git</option>
                <option value="sandbox">Sandbox</option>
                <option value="evaluation">Evaluation</option>
              </select>
            </div>
          </div>

          <div className="overflow-x-auto rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)]">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[var(--sx-border-subtle)] bg-[var(--sx-raised)]/60 text-[var(--sx-text-muted)]">
                <tr>
                  <th className="px-4 py-2.5 font-medium">Timestamp</th>
                  <th className="px-4 py-2.5 font-medium">Category</th>
                  <th className="px-4 py-2.5 font-medium">Action</th>
                  <th className="px-4 py-2.5 font-medium">Outcome</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--sx-border-subtle)]">
                {filteredAudit.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="px-4 py-6 text-center text-[var(--sx-text-muted)]">
                      No audit events match the current filter.
                    </td>
                  </tr>
                ) : (
                  filteredAudit.map((evt) => (
                    <tr key={evt.id} className="hover:bg-[var(--sx-hover)]/30 transition-colors">
                      <td className="px-4 py-2.5 font-mono text-[11px] text-[var(--sx-text-muted)] tabular-nums whitespace-nowrap">
                        {new Date(evt.createdAt).toLocaleString()}
                      </td>
                      <td className="px-4 py-2.5 capitalize text-[var(--sx-text-secondary)]">{evt.category}</td>
                      <td className="px-4 py-2.5 font-mono text-[11px] text-[var(--sx-text-primary)]">{evt.action}</td>
                      <td
                        className={`px-4 py-2.5 font-medium capitalize ${
                          evt.outcome === 'allowed' || evt.outcome === 'success' || evt.outcome === 'approved'
                            ? 'text-[var(--sx-success)]'
                            : evt.outcome === 'blocked' || evt.outcome === 'denied' || evt.outcome === 'error'
                              ? 'text-[var(--sx-danger)]'
                              : 'text-[var(--sx-text-secondary)]'
                        }`}
                      >
                        {evt.outcome}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </div>
  );
};
