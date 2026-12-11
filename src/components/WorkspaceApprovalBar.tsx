import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Copy,
  Loader2,
  Lock,
  ShieldAlert,
  Terminal,
  X,
  XCircle,
} from 'lucide-react';
import type { ApprovalRequest, ApprovalScopeMode } from '../core/types';
import { computeNarrowPermissionScope } from '../core/permissionScope';
import type { LiveCommandProgressEvent } from '../api/ecosystemClient';

interface WorkspaceApprovalBarProps {
  pendingApprovals: ApprovalRequest[];
  recentSettledApproval?: ApprovalRequest | null;
  activeCommand?: LiveCommandProgressEvent | null;
  onDismissSettled?: () => void;
  onDismissCommand?: () => void;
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
  package_mutation: 'Package modification',
  network_transfer: 'External network request',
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

function formatElapsed(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return mins > 0 ? `${mins}m ${String(secs).padStart(2, '0')}s` : `${secs}s`;
}

/**
 * Displays live streaming command execution progress (installs, builds, tests, approved commands,
 * waiting-on-output states, elapsed timer, and live redacted stdout/stderr tail).
 */
const LiveCommandProgressCard: React.FC<{
  commandState: LiveCommandProgressEvent;
  onDismiss?: () => void;
}> = ({ commandState, onDismiss }) => {
  const [outputExpanded, setOutputExpanded] = useState(true);
  const [tickNow, setTickNow] = useState(() => Date.now());
  const outputRef = useRef<HTMLPreElement | null>(null);

  const isActive = commandState.status === 'running' || commandState.status === 'waiting';

  useEffect(() => {
    if (!isActive) return;
    const timer = window.setInterval(() => setTickNow(Date.now()), 500);
    return () => window.clearInterval(timer);
  }, [isActive]);

  useEffect(() => {
    if (outputRef.current) {
      outputRef.current.scrollTop = outputRef.current.scrollHeight;
    }
  }, [commandState.outputTail, outputExpanded]);

  const liveElapsedMs = useMemo(() => {
    if (!isActive) return commandState.elapsedMs;
    const started = Date.parse(commandState.startedAt);
    if (!Number.isFinite(started)) return commandState.elapsedMs;
    return Math.max(commandState.elapsedMs, tickNow - started);
  }, [isActive, commandState.elapsedMs, commandState.startedAt, tickNow]);

  const outputLines = useMemo(() => {
    if (!commandState.outputTail) return [];
    return commandState.outputTail
      .replace(/\r/g, '\n')
      .split('\n')
      .filter((line, idx, arr) => line.length > 0 || idx < arr.length - 1)
      .slice(-18);
  }, [commandState.outputTail]);

  const isWaiting = commandState.status === 'waiting';
  const isCompleted = commandState.status === 'completed';
  const isFailed = commandState.status === 'failed';

  return (
    <section
      role="status"
      aria-live="polite"
      data-testid="live-command-progress"
      className={`mb-2.5 overflow-hidden rounded-[var(--sx-radius-lg)] border bg-[var(--sx-panel)] transition-colors ${
        isFailed
          ? 'border-[var(--sx-danger)]/40'
          : isCompleted
            ? 'border-[var(--sx-success)]/35'
            : 'border-[var(--sx-border-strong)]'
      }`}
      style={{ boxShadow: 'var(--sx-shadow-raised)' }}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--sx-border-subtle)] bg-[var(--sx-composer)] px-3.5 py-2 text-[12px]">
        <div className="flex min-w-0 items-center gap-2">
          {isActive ? (
            <Loader2
              className={`h-3.5 w-3.5 shrink-0 animate-spin ${
                isWaiting ? 'text-[var(--sx-warning)]' : 'text-[var(--sx-text-primary)]'
              }`}
              aria-hidden="true"
            />
          ) : isCompleted ? (
            <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[var(--sx-success)]" aria-hidden="true" />
          ) : (
            <XCircle className="h-3.5 w-3.5 shrink-0 text-[var(--sx-danger)]" aria-hidden="true" />
          )}
          <span className="font-medium text-[var(--sx-text-primary)]">{commandState.phaseLabel}</span>
          {isWaiting && (
            <span className="inline-flex items-center gap-1 rounded-[var(--sx-radius-xs)] border border-[var(--sx-warning)]/30 bg-[var(--sx-warning)]/10 px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--sx-warning)]">
              <Clock className="h-2.5 w-2.5" aria-hidden="true" />
              Waiting
            </span>
          )}
          {!isActive && commandState.exitCode !== undefined && commandState.exitCode !== null && (
            <span className="font-mono text-[11px] text-[var(--sx-text-muted)]">
              exit {commandState.exitCode}
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
          <span className="font-mono text-[11px] text-[var(--sx-text-muted)] tabular-nums">
            {formatElapsed(liveElapsedMs)}
          </span>
          <button
            type="button"
            onClick={() => setOutputExpanded((v) => !v)}
            className="inline-flex items-center gap-1 rounded-[var(--sx-radius-xs)] px-1.5 py-0.5 text-[11px] text-[var(--sx-text-muted)] transition-colors hover:bg-[var(--sx-hover)] hover:text-[var(--sx-text-primary)]"
          >
            {outputExpanded ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
            <span>Output</span>
          </button>
          {!isActive && onDismiss && (
            <button
              type="button"
              onClick={onDismiss}
              aria-label="Dismiss command progress"
              className="inline-flex h-5 w-5 items-center justify-center rounded-[var(--sx-radius-xs)] text-[var(--sx-text-muted)] hover:bg-[var(--sx-hover)] hover:text-[var(--sx-text-primary)]"
            >
              <X className="h-3 w-3" aria-hidden="true" />
            </button>
          )}
        </div>
      </div>

      {/* Indeterminate / status progress hairline */}
      {isActive && (
        <div className="h-[2px] w-full overflow-hidden bg-[var(--sx-border-subtle)]">
          <div
            className={`h-full w-1/3 animate-pulse rounded-full ${
              isWaiting ? 'bg-[var(--sx-warning)]' : 'bg-[var(--sx-accent)]'
            }`}
            style={{ width: isWaiting ? '65%' : '45%', transition: 'width 400ms ease' }}
          />
        </div>
      )}

      <div className="space-y-1.5 px-3.5 py-2">
        <div className="flex items-start gap-2 font-mono text-[11.5px] text-[var(--sx-text-secondary)]">
          <Terminal className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--sx-text-muted)]" aria-hidden="true" />
          <span className="break-all leading-relaxed text-[var(--sx-text-primary)]">$ {commandState.command}</span>
        </div>

        {outputExpanded && (
          <pre
            ref={outputRef}
            className="max-h-36 overflow-y-auto whitespace-pre-wrap break-words rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-code-bg)] px-2.5 py-2 font-mono text-[11px] leading-[1.45] text-[var(--sx-text-secondary)]"
          >
            {outputLines.length > 0
              ? outputLines.join('\n')
              : isActive
                ? 'Starting process and waiting for terminal output...'
                : '(no output)'}
          </pre>
        )}
      </div>
    </section>
  );
};

/**
 * Calm, Graphite-native permission prompt + live command progress dock anchored directly above the composer.
 * Displays the complete multi-line command cleanly without horizontal clipping, separates metadata and action
 * controls cleanly, and transitions straight into live command progress once approved.
 */
export const WorkspaceApprovalBar: React.FC<WorkspaceApprovalBarProps> = ({
  pendingApprovals,
  recentSettledApproval = null,
  activeCommand = null,
  onDismissSettled,
  onDismissCommand,
  onResolveApproval,
}) => {
  const [resolvingMode, setResolvingMode] = useState<'denied' | 'once' | 'always_scoped' | null>(null);
  const [detailsExpanded, setDetailsExpanded] = useState(false);
  const [copied, setCopied] = useState(false);

  // If a command is actively running (including an approved command!), always show its live progress card
  const showLiveCommandCard = Boolean(
    activeCommand && (activeCommand.status === 'running' || activeCommand.status === 'waiting')
  );

  if (pendingApprovals.length === 0) {
    if (activeCommand) {
      return <LiveCommandProgressCard commandState={activeCommand} onDismiss={onDismissCommand} />;
    }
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

  // While the user just clicked Approve and the command is actively executing via SSE, show live progress immediately!
  if (showLiveCommandCard && activeCommand && resolvingMode && resolvingMode !== 'denied') {
    return <LiveCommandProgressCard commandState={activeCommand} onDismiss={onDismissCommand} />;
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

  const handleCopyCommand = () => {
    if (!commandText || typeof navigator === 'undefined' || !navigator.clipboard) return;
    void navigator.clipboard.writeText(commandText);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1400);
  };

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
        isCritical ? 'border-[var(--sx-danger)]/50' : 'border-[var(--sx-border-strong)]'
      }`}
      style={{ boxShadow: 'var(--sx-shadow-raised)' }}
    >
      {/* Header strip: clear action title, subtle risk indicator, queue counter, details toggle */}
      <div
        className={`flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5 text-[12px] ${
          isCritical
            ? 'border-[var(--sx-danger)]/20 bg-[var(--sx-danger-surface)]'
            : 'border-[var(--sx-border-subtle)] bg-[var(--sx-composer)]'
        }`}
      >
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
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
          <span
            className={`inline-flex items-center rounded-[var(--sx-radius-xs)] px-1.5 py-0.5 text-[11px] font-medium ${
              isCritical
                ? 'bg-[var(--sx-danger)]/15 text-[var(--sx-danger)]'
                : current.riskLevel === 'high'
                  ? 'bg-[var(--sx-warning)]/12 text-[var(--sx-warning)]'
                  : 'bg-[var(--sx-surface)] text-[var(--sx-text-secondary)]'
            }`}
          >
            {RISK_LABELS[current.riskLevel]}
          </span>
          <span className="text-[11.5px] text-[var(--sx-text-muted)]">
            {reversible ? 'Reversible' : 'Irreversible'}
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
            className="inline-flex items-center gap-1 whitespace-nowrap rounded-[var(--sx-radius-xs)] px-2 py-0.5 text-[11.5px] font-medium text-[var(--sx-text-muted)] transition-colors hover:bg-[var(--sx-hover)] hover:text-[var(--sx-text-primary)]"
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

      {/* Body: full wrapped multi-line command block (never awkwardly clipped!) + plain-English reason */}
      <div className="space-y-2.5 px-4 py-3">
        {commandText ? (
          <div className="group relative flex items-start gap-2.5 rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-code-bg)] px-3 py-2.5 font-mono text-[12px] text-[var(--sx-text-primary)]">
            <Terminal className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--sx-text-muted)]" aria-hidden="true" />
            <code className="min-w-0 flex-1 select-all whitespace-pre-wrap break-all leading-relaxed">
              $ {commandText}
            </code>
            <button
              type="button"
              onClick={handleCopyCommand}
              title={copied ? 'Copied' : 'Copy command'}
              aria-label="Copy command"
              className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-[var(--sx-radius-xs)] text-[var(--sx-text-muted)] transition-colors hover:bg-[var(--sx-hover)] hover:text-[var(--sx-text-primary)]"
            >
              {copied ? <Check className="h-3.5 w-3.5 text-[var(--sx-success)]" /> : <Copy className="h-3.5 w-3.5" />}
            </button>
          </div>
        ) : (
          <div className="text-[13px] font-medium text-[var(--sx-text-primary)]">
            {current.summary}
          </div>
        )}

        {reasonText && (
          <p className="text-[12px] leading-relaxed text-[var(--sx-text-secondary)]">
            {reasonText}
          </p>
        )}
      </div>

      {/* Dedicated clean footer action row — never collides with command text */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--sx-border-subtle)] bg-[var(--sx-surface)]/40 px-4 py-2.5">
        <span className="min-w-0 truncate text-[11.5px] text-[var(--sx-text-muted)]" title={scopeLabel}>
          {isBusy && resolvingMode !== 'denied'
            ? 'Starting command — streaming output shortly...'
            : allowAlwaysEligible
              ? scopeLabel
              : 'Requires explicit confirmation each time'}
        </span>

        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={isBusy}
            onClick={() => void handleDecision('denied')}
            data-testid="approval-deny-btn"
            className="inline-flex h-8 items-center gap-1.5 whitespace-nowrap rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-strong)] bg-[var(--sx-raised)] px-3 text-[12px] font-medium text-[var(--sx-text-primary)] transition-colors hover:bg-[var(--sx-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--sx-border-strong)] disabled:opacity-50"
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
              className="inline-flex h-8 items-center gap-1.5 whitespace-nowrap rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-strong)] bg-[var(--sx-panel)] px-3 text-[12px] font-medium text-[var(--sx-text-secondary)] transition-colors hover:bg-[var(--sx-hover)] hover:text-[var(--sx-text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--sx-border-strong)] disabled:opacity-50"
            >
              {resolvingMode === 'always_scoped' && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
              <span>{resolvingMode === 'always_scoped' ? 'Running...' : 'Always allow'}</span>
            </button>
          )}

          <button
            type="button"
            disabled={isBusy}
            onClick={() => void handleDecision('approved', 'once')}
            data-testid="approval-once-btn"
            className={`inline-flex h-8 items-center gap-1.5 whitespace-nowrap rounded-[var(--sx-radius-sm)] px-3.5 text-[12px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 disabled:opacity-50 ${
              isCritical
                ? 'bg-[var(--sx-danger)] text-white hover:opacity-90 focus-visible:ring-[var(--sx-danger)]'
                : 'bg-[var(--sx-accent)] text-[var(--sx-accent-ink)] hover:bg-[var(--sx-accent-hover)] focus-visible:ring-[var(--sx-accent)]'
            }`}
          >
            {resolvingMode === 'once' ? (
              <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" aria-hidden="true" />
            ) : (
              <Check className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            )}
            <span>{resolvingMode === 'once' ? 'Starting...' : 'Approve & Run'}</span>
          </button>
        </div>
      </div>

      {/* Expandable technical details */}
      {detailsExpanded && (
        <div
          data-testid="approval-details-panel"
          className="border-t border-[var(--sx-border-subtle)] bg-[var(--sx-canvas)]/70 px-4 py-2.5 text-[11.5px] text-[var(--sx-text-secondary)]"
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
                <dd className="break-all font-mono text-[var(--sx-text-primary)]">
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
