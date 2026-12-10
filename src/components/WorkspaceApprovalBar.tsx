import React, { useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Lock,
  ShieldAlert,
  Terminal,
  X,
} from 'lucide-react';
import type { ApprovalRequest, ApprovalScopeMode } from '../core/types';
import { computeNarrowPermissionScope } from '../core/permissionScope';

interface WorkspaceApprovalBarProps {
  pendingApprovals: ApprovalRequest[];
  recentSettledApproval?: ApprovalRequest | null;
  onDismissSettled?: () => void;
  onResolveApproval: (
    approvalId: string,
    decision: 'approved' | 'denied',
    options?: { scopeMode?: ApprovalScopeMode }
  ) => Promise<void> | void;
}

const CATEGORY_LABELS: Record<string, string> = {
  destructive_filesystem: 'File deletion or overwrite',
  destructive_git: 'Git history mutation',
  remote_git_or_publish: 'Remote push or publish',
  package_mutation: 'Package installation',
  network_transfer: 'Network request',
  database_or_infra: 'Database or infrastructure',
  inline_code_eval: 'Script evaluation',
  process_control: 'Process control',
  unknown_binary: 'External command',
};

const RISK_LABELS: Record<ApprovalRequest['riskLevel'], string> = {
  medium: 'Medium risk',
  high: 'High risk',
  critical: 'Critical risk',
};

const SETTLED_LABELS: Record<Exclude<ApprovalRequest['status'], 'pending'>, string> = {
  approved: 'Approved',
  denied: 'Denied',
  expired: 'Expired',
  cancelled: 'Cancelled',
  failed: 'Failed',
};

/**
 * Calm, Graphite-native permission prompt anchored directly above the composer.
 * Blends with ShreyX's surface palette instead of flashing yellow/amber borders on routine prompts.
 * Escalates visually only for genuinely critical or irreversible operations.
 */
export const WorkspaceApprovalBar: React.FC<WorkspaceApprovalBarProps> = ({
  pendingApprovals,
  recentSettledApproval = null,
  onDismissSettled,
  onResolveApproval,
}) => {
  const [resolvingMode, setResolvingMode] = useState<'denied' | 'once' | 'always_scoped' | null>(null);
  const [detailsExpanded, setDetailsExpanded] = useState(false);

  if (pendingApprovals.length === 0) {
    if (!recentSettledApproval || recentSettledApproval.status === 'pending') return null;
    const settledLabel = SETTLED_LABELS[recentSettledApproval.status];
    return (
      <div
        role="status"
        aria-live="polite"
        data-testid="workspace-approval-settled"
        className="mb-2 flex items-center justify-between gap-3 rounded-[var(--sx-radius-lg)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] px-3.5 py-2 text-[12px] text-[var(--sx-text-secondary)]"
      >
        <div className="flex min-w-0 items-center gap-2">
          <Lock className="h-3.5 w-3.5 shrink-0 text-[var(--sx-text-muted)]" aria-hidden="true" />
          <span className="font-medium text-[var(--sx-text-primary)]">{settledLabel}</span>
          <span aria-hidden="true" className="text-[var(--sx-text-muted)]">·</span>
          <span className="truncate font-mono text-[11.5px] text-[var(--sx-text-secondary)]">
            {recentSettledApproval.summary}
          </span>
        </div>
        {onDismissSettled && (
          <button
            type="button"
            onClick={onDismissSettled}
            aria-label="Dismiss permission status"
            className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-[var(--sx-radius-xs)] text-[var(--sx-text-muted)] transition-colors hover:bg-[var(--sx-hover)] hover:text-[var(--sx-text-primary)]"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        )}
      </div>
    );
  }

  const current = pendingApprovals[0];
  const details = (current.details ?? {}) as {
    command?: string;
    reason?: string;
    category?: string;
    path?: string;
    cwd?: string;
    toolName?: string;
    url?: string;
    scopeKey?: string;
    scopeLabel?: string;
    allowAlwaysEligible?: boolean;
    reversible?: boolean;
  };

  const derived = computeNarrowPermissionScope(current.actionType, current.details ?? {}, current.riskLevel);
  const isCritical = current.riskLevel === 'critical';
  const commandText =
    typeof details.command === 'string' && details.command.trim() ? details.command.trim() : null;
  const reasonText =
    typeof details.reason === 'string' && details.reason.trim() ? details.reason.trim() : null;
  const cwdText =
    typeof details.cwd === 'string' && details.cwd.trim() ? details.cwd.trim() : null;

  const categoryLabel =
    (details.category && CATEGORY_LABELS[details.category]) ||
    (current.actionType === 'file_delete'
      ? 'File deletion'
      : current.actionType === 'git_write'
        ? 'Git operation'
        : current.actionType === 'external_network'
          ? 'External network'
          : current.actionType === 'secret_access'
            ? 'Secret access'
            : 'Command execution');

  const allowAlwaysEligible =
    typeof details.allowAlwaysEligible === 'boolean'
      ? details.allowAlwaysEligible && derived.allowAlwaysEligible
      : derived.allowAlwaysEligible;
  const scopeLabel =
    typeof details.scopeLabel === 'string' && details.scopeLabel.trim()
      ? details.scopeLabel.trim()
      : derived.scopeLabel;
  const scopeKey =
    typeof details.scopeKey === 'string' && details.scopeKey.trim()
      ? details.scopeKey.trim()
      : derived.scopeKey;
  const reversible = typeof details.reversible === 'boolean' ? details.reversible : derived.reversible;

  const isBusy = resolvingMode !== null;

  const handleDecision = async (
    decision: 'approved' | 'denied',
    scopeMode: ApprovalScopeMode = 'once'
  ) => {
    if (isBusy) return;
    setResolvingMode(decision === 'denied' ? 'denied' : scopeMode);
    try {
      await onResolveApproval(current.id, decision, decision === 'approved' ? { scopeMode } : undefined);
    } finally {
      setResolvingMode(null);
      setDetailsExpanded(false);
    }
  };

  return (
    <section
      role="region"
      aria-label={isCritical ? 'Critical permission required' : 'Permission required'}
      aria-live="assertive"
      data-testid="workspace-approval-bar"
      className={`mb-2.5 overflow-hidden rounded-[var(--sx-radius-xl)] border bg-[var(--sx-panel)] transition-colors ${
        isCritical ? 'border-[var(--sx-danger)]/45' : 'border-[var(--sx-border-strong)]'
      }`}
      style={{ boxShadow: 'var(--sx-shadow-raised)' }}
    >
      {/* Clean native header — subtle typography hierarchy, no yellow/amber slab */}
      <div
        className={`flex flex-wrap items-center justify-between gap-2 border-b px-3.5 py-2 text-[12px] ${
          isCritical
            ? 'border-[var(--sx-danger)]/20 bg-[var(--sx-danger-surface)]'
            : 'border-[var(--sx-border-subtle)] bg-[var(--sx-composer)]'
        }`}
      >
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
          <span
            className={`inline-flex items-center gap-1.5 font-semibold ${
              isCritical ? 'text-[var(--sx-danger)]' : 'text-[var(--sx-text-primary)]'
            }`}
          >
            {isCritical ? (
              <ShieldAlert className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            ) : (
              <Lock className="h-3.5 w-3.5 shrink-0 text-[var(--sx-text-secondary)]" aria-hidden="true" />
            )}
            <span>{categoryLabel}</span>
          </span>
          <span aria-hidden="true" className="text-[var(--sx-text-muted)]">·</span>
          <span
            className={
              isCritical
                ? 'font-medium text-[var(--sx-danger)]'
                : current.riskLevel === 'high'
                  ? 'font-medium text-[var(--sx-warning)]'
                  : 'text-[var(--sx-text-secondary)]'
            }
          >
            {RISK_LABELS[current.riskLevel]}
          </span>
          <span aria-hidden="true" className="text-[var(--sx-text-muted)]">·</span>
          <span className="text-[var(--sx-text-muted)]">
            {reversible ? 'Reversible' : 'Not reversible'}
          </span>
        </div>

        <div className="flex items-center gap-2">
          {pendingApprovals.length > 1 && (
            <span className="font-mono text-[11px] text-[var(--sx-text-muted)] tabular-nums">
              1 of {pendingApprovals.length}
            </span>
          )}
          <button
            type="button"
            onClick={() => setDetailsExpanded((v) => !v)}
            aria-expanded={detailsExpanded}
            className="inline-flex items-center gap-1 whitespace-nowrap rounded-[var(--sx-radius-xs)] px-1.5 py-0.5 text-[11.5px] font-medium text-[var(--sx-text-muted)] transition-colors hover:bg-[var(--sx-hover)] hover:text-[var(--sx-text-primary)]"
          >
            {detailsExpanded ? (
              <ChevronDown className="h-3 w-3 shrink-0" aria-hidden="true" />
            ) : (
              <ChevronRight className="h-3 w-3 shrink-0" aria-hidden="true" />
            )}
            <span>Details</span>
          </button>
        </div>
      </div>

      {/* Essential target + reason + compact action row */}
      <div className="flex flex-col gap-2.5 px-3.5 py-2.5 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0 flex-1 space-y-1">
          {commandText ? (
            <div className="flex items-center gap-2 overflow-x-auto rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-code-bg)] px-2.5 py-1.5 font-mono text-[12px] text-[var(--sx-text-primary)]">
              <Terminal className="h-3.5 w-3.5 shrink-0 text-[var(--sx-text-muted)]" aria-hidden="true" />
              <span className="select-all whitespace-nowrap">$ {commandText}</span>
            </div>
          ) : (
            <div className="truncate text-[12.5px] font-medium text-[var(--sx-text-primary)]">
              {current.summary}
            </div>
          )}

          {reasonText && (
            <p className="text-[12px] leading-snug text-[var(--sx-text-secondary)]">
              {reasonText}
            </p>
          )}
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-1.5 sm:flex-nowrap">
          <button
            type="button"
            disabled={isBusy}
            onClick={() => void handleDecision('denied')}
            data-testid="approval-deny-btn"
            className="inline-flex h-7.5 items-center gap-1 whitespace-nowrap shrink-0 rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-strong)] bg-[var(--sx-raised)] px-2.5 text-[12px] font-medium text-[var(--sx-text-primary)] transition-colors hover:bg-[var(--sx-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--sx-border-strong)] disabled:opacity-50"
          >
            <X className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>{resolvingMode === 'denied' ? 'Denying...' : 'Deny'}</span>
          </button>

          {allowAlwaysEligible && (
            <button
              type="button"
              disabled={isBusy}
              onClick={() => void handleDecision('approved', 'always_scoped')}
              title={scopeLabel}
              data-testid="approval-always-btn"
              className="inline-flex h-7.5 items-center gap-1 whitespace-nowrap shrink-0 rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-strong)] bg-[var(--sx-panel)] px-2.5 text-[12px] font-medium text-[var(--sx-text-secondary)] transition-colors hover:bg-[var(--sx-hover)] hover:text-[var(--sx-text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--sx-border-strong)] disabled:opacity-50"
            >
              <span>{resolvingMode === 'always_scoped' ? 'Saving...' : 'Always allow'}</span>
            </button>
          )}

          <button
            type="button"
            disabled={isBusy}
            onClick={() => void handleDecision('approved', 'once')}
            data-testid="approval-once-btn"
            className={`inline-flex h-7.5 items-center gap-1 whitespace-nowrap shrink-0 rounded-[var(--sx-radius-sm)] px-3 text-[12px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 disabled:opacity-50 ${
              isCritical
                ? 'bg-[var(--sx-danger)] text-white hover:opacity-90 focus-visible:ring-[var(--sx-danger)]'
                : 'bg-[var(--sx-accent)] text-[var(--sx-accent-ink)] hover:bg-[var(--sx-accent-hover)] focus-visible:ring-[var(--sx-accent)]'
            }`}
          >
            <Check className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>{resolvingMode === 'once' ? 'Running...' : 'Allow once'}</span>
          </button>
        </div>
      </div>

      {/* Expandable technical details */}
      {detailsExpanded && (
        <div
          data-testid="approval-details-panel"
          className="border-t border-[var(--sx-border-subtle)] bg-[var(--sx-canvas)]/70 px-3.5 py-2.5 text-[11.5px] text-[var(--sx-text-secondary)]"
        >
          <dl className="grid grid-cols-1 gap-x-4 gap-y-1.5 sm:grid-cols-2">
            <div>
              <dt className="text-[11px] font-medium text-[var(--sx-text-muted)]">Action</dt>
              <dd className="font-mono text-[var(--sx-text-primary)]">{current.actionType}</dd>
            </div>
            <div>
              <dt className="text-[11px] font-medium text-[var(--sx-text-muted)]">Target</dt>
              <dd className="truncate font-mono text-[var(--sx-text-primary)]" title={derived.target}>
                {derived.target}
              </dd>
            </div>
            {cwdText && (
              <div className="sm:col-span-2">
                <dt className="text-[11px] font-medium text-[var(--sx-text-muted)]">Working directory</dt>
                <dd className="truncate font-mono text-[var(--sx-text-primary)]" title={cwdText}>
                  {cwdText}
                </dd>
              </div>
            )}
            {derived.parsedArgs.length > 0 && (
              <div className="sm:col-span-2">
                <dt className="text-[11px] font-medium text-[var(--sx-text-muted)]">Arguments</dt>
                <dd className="font-mono text-[var(--sx-text-primary)]">
                  {derived.parsedArgs.join(' ')}
                </dd>
              </div>
            )}
            <div className="sm:col-span-2">
              <dt className="text-[11px] font-medium text-[var(--sx-text-muted)]">Persistent scope</dt>
              <dd className="text-[var(--sx-text-secondary)]">
                {allowAlwaysEligible ? (
                  <>
                    <span>{scopeLabel}</span>{' '}
                    <span className="font-mono text-[11px] text-[var(--sx-text-muted)]">({scopeKey})</span>
                  </>
                ) : (
                  <span>Disabled for destructive or sensitive actions — requires explicit approval each time.</span>
                )}
              </dd>
            </div>
          </dl>
        </div>
      )}
    </section>
  );
};
