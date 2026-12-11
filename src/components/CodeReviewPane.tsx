import React, { useEffect, useMemo, useState } from 'react';
import {
  Bot,
  Check,
  Columns2,
  FileCode2,
  FileDiff,
  GitBranch,
  GitCommitHorizontal,
  GitCompareArrows,
  History,
  Loader2,
  MessageSquarePlus,
  Minus,
  MoreHorizontal,
  Plus,
  RefreshCw,
  RotateCcw,
  Rows3,
  Send,
  X,
} from 'lucide-react';
import {
  api,
  type GitBranchCompareClientResult,
  type WorkspaceGitResponse,
} from '../api/client';
import { parseUnifiedDiff, type ParsedFileDiff } from '../utils/diffParser';
import { ActionMenu, Button, SegmentedTabs } from './ui/Controls';

interface InlineReviewComment {
  id: string;
  filePath: string;
  lineNo: number | null;
  text: string;
}

type ReviewSection = 'changes' | 'branches' | 'checkpoints';

interface CodeReviewPaneProps {
  projectId: string;
  sessionId?: string;
  gitState: WorkspaceGitResponse | null;
  backups: Array<{ relativePath: string; timestamp: string }>;
  onRefreshGit: () => void;
  onCreateCheckpoint: () => void;
  onRollbackFile: (relPath: string) => void;
  onOpenFileInEditor: (relPath: string) => void;
  onSendReviewComments: (formattedFeedback: string) => void;
  onNotify?: (msg: string, tone?: 'info' | 'error' | 'success') => void;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatShortTime(iso: string): string {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso;
  return dt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export const CodeReviewPane: React.FC<CodeReviewPaneProps> = ({
  projectId,
  sessionId,
  gitState,
  backups,
  onRefreshGit,
  onCreateCheckpoint,
  onRollbackFile,
  onOpenFileInEditor,
  onSendReviewComments,
  onNotify,
}) => {
  const [section, setSection] = useState<ReviewSection>('changes');
  const [diffLayout, setDiffLayout] = useState<'inline' | 'split'>('inline');
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [comments, setComments] = useState<InlineReviewComment[]>([]);
  const [draftTarget, setDraftTarget] = useState<{ filePath: string; lineNo: number | null } | null>(null);
  const [draftText, setDraftText] = useState('');
  const [submittingFeedback, setSubmittingFeedback] = useState(false);

  // Local commit state
  const [commitMessage, setCommitMessage] = useState('');
  const [stageAllOnCommit, setStageAllOnCommit] = useState(true);
  const [showIdentityFields, setShowIdentityFields] = useState(false);
  const [authorName, setAuthorName] = useState('');
  const [authorEmail, setAuthorEmail] = useState('');
  const [saveRepoLocalIdentity, setSaveRepoLocalIdentity] = useState(true);
  const [busyAction, setBusyAction] = useState<string | null>(null);

  // Branches & comparison state
  const [newBranchName, setNewBranchName] = useState('');
  const [compareBase, setCompareBase] = useState('');
  const [compareTarget, setCompareTarget] = useState('');
  const [comparison, setComparison] = useState<GitBranchCompareClientResult | null>(null);

  // Checkpoint label state
  const [checkpointLabel, setCheckpointLabel] = useState('');

  // Performance: windowed lists + search filter + on-demand per-file diff cache
  const [fileFilter, setFileFilter] = useState('');
  const [visibleFileLimit, setVisibleFileLimit] = useState(100);
  const [visibleLineLimit, setVisibleLineLimit] = useState(400);
  const [lazyDiffCache, setLazyDiffCache] = useState<Record<string, ParsedFileDiff>>({});
  const [loadingFileDiff, setLoadingFileDiff] = useState<string | null>(null);

  useEffect(() => {
    setLazyDiffCache({});
  }, [gitState]);

  const parsed = useMemo(() => parseUnifiedDiff(gitState?.diff ?? ''), [gitState?.diff]);

  const allChangedFiles = useMemo(() => {
    const stagedSet = new Set(gitState?.status.staged ?? []);
    const untrackedSet = new Set(gitState?.status.untracked ?? []);
    const map = new Map<
      string,
      {
        path: string;
        status: 'staged' | 'modified' | 'untracked';
        isStaged: boolean;
        isUntracked: boolean;
        additions: number;
        deletions: number;
        parsedFile?: ParsedFileDiff;
      }
    >();

    for (const f of parsed.files) {
      const isStaged = stagedSet.has(f.path);
      const isUntracked = untrackedSet.has(f.path);
      map.set(f.path, {
        path: f.path,
        status: isStaged ? 'staged' : isUntracked ? 'untracked' : 'modified',
        isStaged,
        isUntracked,
        additions: f.additions,
        deletions: f.deletions,
        parsedFile: f,
      });
    }

    for (const p of gitState?.status.staged ?? []) {
      const existing = map.get(p) ?? lazyDiffCache[p] ? { ...map.get(p), parsedFile: map.get(p)?.parsedFile ?? lazyDiffCache[p] } : undefined;
      map.set(p, {
        path: p,
        status: 'staged',
        isStaged: true,
        isUntracked: false,
        additions: existing?.parsedFile?.additions ?? existing?.additions ?? 0,
        deletions: existing?.parsedFile?.deletions ?? existing?.deletions ?? 0,
        parsedFile: existing?.parsedFile,
      });
    }

    for (const p of gitState?.status.modified ?? []) {
      if (!map.has(p)) {
        const cached = lazyDiffCache[p];
        map.set(p, {
          path: p,
          status: stagedSet.has(p) ? 'staged' : 'modified',
          isStaged: stagedSet.has(p),
          isUntracked: false,
          additions: cached?.additions ?? 0,
          deletions: cached?.deletions ?? 0,
          parsedFile: cached,
        });
      }
    }

    for (const p of gitState?.status.untracked ?? []) {
      if (!map.has(p)) {
        const cached = lazyDiffCache[p];
        map.set(p, {
          path: p,
          status: 'untracked',
          isStaged: false,
          isUntracked: true,
          additions: cached?.additions ?? 0,
          deletions: cached?.deletions ?? 0,
          parsedFile: cached,
        });
      }
    }

    return Array.from(map.values());
  }, [gitState, parsed.files, lazyDiffCache]);

  const filteredChangedFiles = useMemo(() => {
    const q = fileFilter.trim().toLowerCase();
    if (!q) return allChangedFiles;
    return allChangedFiles.filter((f) => f.path.toLowerCase().includes(q));
  }, [allChangedFiles, fileFilter]);

  const visibleChangedFiles = useMemo(
    () => filteredChangedFiles.slice(0, visibleFileLimit),
    [filteredChangedFiles, visibleFileLimit]
  );

  const commentCountsByPath = useMemo(() => {
    const counts = new Map<string, number>();
    for (const c of comments) {
      counts.set(c.filePath, (counts.get(c.filePath) ?? 0) + 1);
    }
    return counts;
  }, [comments]);

  const activeFile = useMemo(() => {
    if (selectedPath) {
      const match = allChangedFiles.find((f) => f.path === selectedPath);
      if (match) return match;
    }
    return allChangedFiles[0] ?? null;
  }, [allChangedFiles, selectedPath]);

  useEffect(() => {
    setVisibleLineLimit(400);
    if (!activeFile || activeFile.parsedFile || lazyDiffCache[activeFile.path]) return;
    if (activeFile.path.endsWith('/')) return;
    let cancelled = false;
    setLoadingFileDiff(activeFile.path);
    void api
      .getWorkspaceFileDiff(projectId, activeFile.path, sessionId)
      .then((res) => {
        if (cancelled) return;
        const single = parseUnifiedDiff(res.diff);
        const match = single.files[0];
        if (match) {
          setLazyDiffCache((prev) => ({ ...prev, [activeFile.path]: match }));
        } else {
          setLazyDiffCache((prev) => ({
            ...prev,
            [activeFile.path]: { path: activeFile.path, additions: 0, deletions: 0, lines: [], splitRows: [] },
          }));
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setLoadingFileDiff((cur) => (cur === activeFile.path ? null : cur));
      });
    return () => {
      cancelled = true;
    };
  }, [activeFile?.path, activeFile?.parsedFile, projectId, sessionId, lazyDiffCache]);

  const branches = gitState?.branches ?? [];
  const checkpoints = gitState?.checkpoints ?? [];
  const hasCommitIdentity = gitState?.status.hasCommitIdentity !== false;

  const notify = (msg: string, tone: 'info' | 'error' | 'success' = 'info') => {
    onNotify?.(msg, tone);
  };

  const addComment = () => {
    if (!draftTarget || !draftText.trim()) return;
    setComments((prev) => [
      ...prev,
      {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        filePath: draftTarget.filePath,
        lineNo: draftTarget.lineNo,
        text: draftText.trim(),
      },
    ]);
    setDraftText('');
    setDraftTarget(null);
  };

  const removeComment = (id: string) => {
    setComments((prev) => prev.filter((c) => c.id !== id));
  };

  const handleDispatchFeedback = () => {
    if (comments.length === 0) return;
    setSubmittingFeedback(true);
    const lines = [
      'Please address the following inline code review comments:',
      '',
      ...comments.map(
        (c, idx) =>
          `${idx + 1}. \`${c.filePath}\`${c.lineNo ? ` (line ${c.lineNo})` : ''}: ${c.text}`
      ),
    ];
    onSendReviewComments(lines.join('\n'));
    setComments([]);
    window.setTimeout(() => setSubmittingFeedback(false), 400);
  };

  const handleStage = async (paths?: string[]) => {
    setBusyAction(paths ? `stage:${paths[0]}` : 'stage:all');
    try {
      const res = await api.stageProjectFiles(projectId, paths);
      notify(res.message, 'success');
      onRefreshGit();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to stage file(s).', 'error');
    } finally {
      setBusyAction(null);
    }
  };

  const handleUnstage = async (paths?: string[]) => {
    setBusyAction(paths ? `unstage:${paths[0]}` : 'unstage:all');
    try {
      const res = await api.unstageProjectFiles(projectId, paths);
      notify(res.message, 'info');
      onRefreshGit();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to unstage file(s).', 'error');
    } finally {
      setBusyAction(null);
    }
  };

  const handleCommit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!commitMessage.trim()) return;
    setBusyAction('commit');
    try {
      const res = await api.commitProjectChanges(projectId, {
        message: commitMessage.trim(),
        stageAll: stageAllOnCommit,
        authorName: authorName.trim() || undefined,
        authorEmail: authorEmail.trim() || undefined,
        saveRepoLocalIdentity: Boolean(authorName.trim() && authorEmail.trim() && saveRepoLocalIdentity),
      });
      setCommitMessage('');
      setShowIdentityFields(false);
      notify(res.message, 'success');
      onRefreshGit();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Commit failed.';
      if (/author identity/i.test(msg)) {
        setShowIdentityFields(true);
      }
      notify(msg, 'error');
    } finally {
      setBusyAction(null);
    }
  };

  const handleRevertTrackedFile = async (relPath: string) => {
    setBusyAction(`revert:${relPath}`);
    try {
      const res = await api.revertProjectFile(projectId, relPath);
      notify(res.message, 'info');
      onRefreshGit();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to revert file.', 'error');
    } finally {
      setBusyAction(null);
    }
  };

  const handleCreateBranch = async (agentBranch = false) => {
    const trimmed = newBranchName.trim();
    if (!agentBranch && !trimmed) return;
    setBusyAction(agentBranch ? 'branch:agent' : 'branch:create');
    try {
      const res = await api.createProjectBranch(projectId, {
        name: trimmed || undefined,
        checkout: true,
        agentBranch,
        taskSlug: trimmed || 'task',
      });
      setNewBranchName('');
      notify(res.message, 'success');
      onRefreshGit();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to create branch.', 'error');
    } finally {
      setBusyAction(null);
    }
  };

  const handleSwitchBranch = async (branchName: string) => {
    setBusyAction(`checkout:${branchName}`);
    try {
      const res = await api.switchProjectBranch(projectId, branchName);
      notify(res.message, 'success');
      onRefreshGit();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to switch branch.', 'error');
    } finally {
      setBusyAction(null);
    }
  };

  const handleCompareBranches = async () => {
    const base = compareBase || branches[0]?.name || '';
    const target = compareTarget || gitState?.status.branch || '';
    if (!base || !target) return;
    setBusyAction('compare');
    try {
      const res = await api.compareProjectBranches(projectId, base, target);
      setComparison(res);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to compare branches.', 'error');
    } finally {
      setBusyAction(null);
    }
  };

  const handleSaveCheckpoint = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusyAction('checkpoint');
    try {
      const label = checkpointLabel.trim() || `Checkpoint ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
      const res = await api.createProjectCheckpoint(projectId, label);
      setCheckpointLabel('');
      notify(res.message, 'success');
      onRefreshGit();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to create checkpoint.', 'error');
    } finally {
      setBusyAction(null);
    }
  };

  const handleRestoreCheckpoint = async (snapshotId: string) => {
    setBusyAction(`restore:${snapshotId}`);
    try {
      const res = await api.restoreProjectCheckpoint(projectId, snapshotId);
      notify(res.message, 'success');
      onRefreshGit();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to restore snapshot.', 'error');
    } finally {
      setBusyAction(null);
    }
  };

  const statusBadge = (status: 'staged' | 'modified' | 'untracked') => {
    if (status === 'staged') return 'S';
    if (status === 'untracked') return 'U';
    return 'M';
  };

  const needsIdentityPrompt = !hasCommitIdentity || showIdentityFields;

  return (
    <div className="flex h-full flex-col bg-[var(--sx-panel)]">
      {/* Review Toolbar: Branch summary | Section tabs + Git Actions Menu */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--sx-border-subtle)] px-3 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <GitBranch className="h-3.5 w-3.5 shrink-0 text-[var(--sx-text-muted)]" aria-hidden="true" />
          <span className="truncate font-mono text-[12px] text-[var(--sx-text-primary)]">
            {gitState?.status.branch || 'main'}
          </span>
          {!gitState?.status.remoteOrigin && (
            <span className="hidden text-[10.5px] text-[var(--sx-text-muted)] sm:inline">local</span>
          )}
          {allChangedFiles.length > 0 && (
            <span className="flex items-center gap-1.5 font-mono text-[11px] tabular-nums">
              <span className="text-[var(--sx-diff-add-text)]">+{parsed.totalAdditions}</span>
              <span className="text-[var(--sx-diff-del-text)]">-{parsed.totalDeletions}</span>
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <SegmentedTabs
            ariaLabel="Git review section"
            size="xs"
            value={section}
            onChange={setSection}
            items={[
              { id: 'changes', label: `Changes${allChangedFiles.length ? ` (${allChangedFiles.length})` : ''}`, icon: FileDiff },
              { id: 'branches', label: 'Branches', icon: GitBranch },
              { id: 'checkpoints', label: 'History', icon: History },
            ]}
          />

          <ActionMenu
            trigger={<MoreHorizontal className="h-3.5 w-3.5" aria-hidden="true" />}
            triggerLabel="Git review actions"
            triggerClassName="inline-flex h-7 w-7 items-center justify-center rounded-[var(--sx-radius-sm)] text-[var(--sx-text-muted)] hover:bg-[var(--sx-hover)] hover:text-[var(--sx-text-primary)]"
            sections={[
              {
                id: 'git',
                label: 'Local Git actions',
                items: [
                  {
                    id: 'checkpoint',
                    label: 'Quick local checkpoint',
                    icon: History,
                    onSelect: onCreateCheckpoint,
                  },
                  {
                    id: 'agent-branch',
                    label: 'New agent working branch',
                    icon: Bot,
                    onSelect: () => {
                      setSection('branches');
                      void handleCreateBranch(true);
                    },
                  },
                  {
                    id: 'refresh',
                    label: 'Refresh Git status',
                    icon: RefreshCw,
                    onSelect: onRefreshGit,
                  },
                ],
              },
            ]}
          />
        </div>
      </div>

      {/* Pending Inline Review Comments Banner */}
      {comments.length > 0 && (
        <div className="flex items-center justify-between gap-2 border-b border-[var(--sx-border-subtle)] bg-[var(--sx-surface)] px-3 py-2">
          <span className="text-[12px] text-[var(--sx-text-secondary)]">
            {comments.length} review {comments.length === 1 ? 'comment' : 'comments'} queued
          </span>
          <Button variant="primary" size="sm" disabled={submittingFeedback} onClick={handleDispatchFeedback}>
            <Send className="h-3 w-3" aria-hidden="true" />
            <span>Send to agent</span>
          </Button>
        </div>
      )}

      {/* SECTION 1: CHANGES, STAGING, DIFF & LOCAL COMMIT */}
      {section === 'changes' && (
        <>
          {allChangedFiles.length === 0 ? (
            <div className="flex flex-1 flex-col justify-between overflow-y-auto p-4">
              <div className="rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-surface)] p-4">
                <div className="flex items-center gap-2 text-[13px] font-medium text-[var(--sx-text-primary)]">
                  <Check className="h-4 w-4 text-[var(--sx-success)]" aria-hidden="true" />
                  Working tree clean
                </div>
                <p className="mt-1 text-[12px] text-[var(--sx-text-muted)]">
                  Local repository on branch{' '}
                  <span className="font-mono text-[var(--sx-text-secondary)]">{gitState?.status.branch || 'main'}</span>
                  {gitState?.status.remoteOrigin ? '' : ' (local-first, no remote required)'}.
                  When files are created or modified, full diffs, staging, and local commits appear here.
                </p>
              </div>

              {(gitState?.log?.length ?? 0) > 0 && (
                <div className="mt-5">
                  <div className="mb-1.5 text-[11px] font-medium text-[var(--sx-text-muted)]">Recent local commits</div>
                  <div className="divide-y divide-[var(--sx-border-subtle)] rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-surface)]">
                    {gitState!.log.slice(0, 6).map((c) => (
                      <div key={c.hash} className="px-3 py-2">
                        <div className="flex items-center justify-between gap-2">
                          <span className="truncate text-[12px] text-[var(--sx-text-primary)]">{c.subject}</span>
                          <span className="shrink-0 font-mono text-[11px] text-[var(--sx-text-muted)]">{c.hash.slice(0, 7)}</span>
                        </div>
                        <div className="mt-0.5 text-[11px] text-[var(--sx-text-muted)]">
                          {c.author} · {c.date}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="flex min-h-0 flex-1 flex-col">
              {/* Stage/Unstage All + Diff Layout Bar */}
              <div className="flex items-center justify-between gap-2 border-b border-[var(--sx-border-subtle)] bg-[var(--sx-sidebar)] px-3 py-1.5 text-[11px]">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() => handleStage()}
                    className="text-[var(--sx-text-secondary)] hover:text-[var(--sx-text-primary)] disabled:opacity-40"
                  >
                    Stage all
                  </button>
                  <span className="text-[var(--sx-border-strong)]">·</span>
                  <button
                    type="button"
                    disabled={busyAction !== null || (gitState?.status.staged?.length ?? 0) === 0}
                    onClick={() => handleUnstage()}
                    className="text-[var(--sx-text-secondary)] hover:text-[var(--sx-text-primary)] disabled:opacity-40"
                  >
                    Unstage all
                  </button>
                </div>
                <SegmentedTabs
                  ariaLabel="Diff view mode"
                  size="xs"
                  value={diffLayout}
                  onChange={setDiffLayout}
                  items={[
                    { id: 'inline', label: 'Inline', icon: Rows3 },
                    { id: 'split', label: 'Split', icon: Columns2 },
                  ]}
                />
              </div>

              {/* Changed File Selector Strip (windowed + filterable for large repos) */}
              {allChangedFiles.length > 20 && (
                <div className="border-b border-[var(--sx-border-subtle)] bg-[var(--sx-sidebar)] px-2.5 py-1.5">
                  <input
                    type="text"
                    value={fileFilter}
                    onChange={(e) => {
                      setFileFilter(e.target.value);
                      setVisibleFileLimit(100);
                    }}
                    placeholder={`Filter ${allChangedFiles.length} changed files...`}
                    aria-label="Filter changed files"
                    className="h-7 w-full rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-surface)] px-2 text-[11.5px] text-[var(--sx-text-primary)] placeholder:text-[var(--sx-text-muted)] focus:border-[var(--sx-border-strong)] focus:outline-none"
                  />
                </div>
              )}
              <div className="max-h-36 shrink-0 overflow-y-auto border-b border-[var(--sx-border-subtle)] bg-[var(--sx-sidebar)] px-2 py-1.5">
                {visibleChangedFiles.map((file) => {
                  const isSelected = activeFile?.path === file.path;
                  const fileCommentCount = commentCountsByPath.get(file.path) ?? 0;
                  return (
                    <div
                      key={file.path}
                      className={`group flex w-full items-center justify-between gap-1.5 rounded-[var(--sx-radius-sm)] px-2 py-1 transition-colors ${
                        isSelected
                          ? 'bg-[var(--sx-hover)] text-[var(--sx-text-primary)]'
                          : 'text-[var(--sx-text-secondary)] hover:bg-[var(--sx-hover)]/60'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => setSelectedPath(file.path)}
                        className="flex min-w-0 flex-1 items-center gap-2 text-left"
                      >
                        <span
                          className={`font-mono text-[10px] font-semibold ${
                            file.status === 'staged'
                              ? 'text-[var(--sx-success)]'
                              : file.status === 'untracked'
                              ? 'text-[var(--sx-info)]'
                              : 'text-[var(--sx-warning)]'
                          }`}
                        >
                          {statusBadge(file.status)}
                        </span>
                        <span className="truncate font-mono text-[12px]">{file.path}</span>
                      </button>

                      <div className="flex shrink-0 items-center gap-1.5 font-mono text-[11px] tabular-nums">
                        {fileCommentCount > 0 && (
                          <span className="text-[var(--sx-accent)]">{fileCommentCount}c</span>
                        )}
                        {file.additions > 0 && <span className="text-[var(--sx-diff-add-text)]">+{file.additions}</span>}
                        {file.deletions > 0 && <span className="text-[var(--sx-diff-del-text)]">-{file.deletions}</span>}
                        <button
                          type="button"
                          disabled={busyAction !== null}
                          onClick={() => (file.isStaged ? handleUnstage([file.path]) : handleStage([file.path]))}
                          title={file.isStaged ? 'Unstage file' : 'Stage file'}
                          aria-label={file.isStaged ? `Unstage ${file.path}` : `Stage ${file.path}`}
                          className="rounded p-0.5 text-[var(--sx-text-muted)] hover:bg-[var(--sx-panel)] hover:text-[var(--sx-text-primary)]"
                        >
                          {file.isStaged ? (
                            <Minus className="h-3 w-3" aria-hidden="true" />
                          ) : (
                            <Plus className="h-3 w-3" aria-hidden="true" />
                          )}
                        </button>
                      </div>
                    </div>
                  );
                })}
                {filteredChangedFiles.length > visibleChangedFiles.length && (
                  <button
                    type="button"
                    onClick={() => setVisibleFileLimit((n) => n + 100)}
                    className="mt-1 w-full rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-surface)] py-1 text-[11px] text-[var(--sx-text-secondary)] hover:bg-[var(--sx-hover)] hover:text-[var(--sx-text-primary)]"
                  >
                    Show 100 more ({filteredChangedFiles.length - visibleChangedFiles.length} remaining)
                  </button>
                )}
              </div>

              {/* Active File Diff Header */}
              {activeFile && (
                <div className="flex items-center justify-between gap-2 border-b border-[var(--sx-border-subtle)] bg-[var(--sx-surface)] px-3 py-1.5">
                  <span className="truncate font-mono text-[12px] text-[var(--sx-text-primary)]">{activeFile.path}</span>
                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      onClick={() => setDraftTarget({ filePath: activeFile.path, lineNo: null })}
                      className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] text-[var(--sx-text-secondary)] hover:bg-[var(--sx-hover)] hover:text-[var(--sx-text-primary)]"
                    >
                      <MessageSquarePlus className="h-3 w-3" aria-hidden="true" />
                      Comment
                    </button>
                    <button
                      type="button"
                      onClick={() => onOpenFileInEditor(activeFile.path)}
                      className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] text-[var(--sx-text-secondary)] hover:bg-[var(--sx-hover)] hover:text-[var(--sx-text-primary)]"
                    >
                      <FileCode2 className="h-3 w-3" aria-hidden="true" />
                      Edit
                    </button>
                    {(!activeFile.isUntracked || backups.some((b) => b.relativePath === activeFile.path)) && (
                      <button
                        type="button"
                        disabled={busyAction !== null}
                        onClick={() =>
                          backups.some((b) => b.relativePath === activeFile.path)
                            ? onRollbackFile(activeFile.path)
                            : void handleRevertTrackedFile(activeFile.path)
                        }
                        className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] text-[var(--sx-warning)] hover:bg-[var(--sx-hover)] disabled:opacity-40"
                      >
                        <RotateCcw className="h-3 w-3" aria-hidden="true" />
                        Revert
                      </button>
                    )}
                  </div>
                </div>
              )}

              {/* Inline Comment Draft Composer */}
              {draftTarget && activeFile && draftTarget.filePath === activeFile.path && (
                <div className="border-b border-[var(--sx-border-subtle)] bg-[var(--sx-surface)] p-2.5">
                  <div className="mb-1.5 flex items-center justify-between text-[11px] text-[var(--sx-text-muted)]">
                    <span>
                      Comment on <span className="font-mono text-[var(--sx-text-secondary)]">{draftTarget.filePath}</span>
                      {draftTarget.lineNo ? ` : line ${draftTarget.lineNo}` : ' (file-level)'}
                    </span>
                    <button
                      type="button"
                      onClick={() => setDraftTarget(null)}
                      className="rounded p-0.5 hover:bg-[var(--sx-hover)] hover:text-[var(--sx-text-primary)]"
                    >
                      <X className="h-3 w-3" aria-hidden="true" />
                    </button>
                  </div>
                  <textarea
                    rows={2}
                    value={draftText}
                    onChange={(e) => setDraftText(e.target.value)}
                    placeholder="Write review feedback for the agent..."
                    className="w-full resize-none rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-canvas)] px-2.5 py-1.5 text-[12px] text-[var(--sx-text-primary)] placeholder:text-[var(--sx-text-muted)] focus:border-[var(--sx-border-strong)] focus:outline-none"
                  />
                  <div className="mt-1.5 flex justify-end gap-1.5">
                    <button
                      type="button"
                      onClick={() => setDraftTarget(null)}
                      className="rounded px-2 py-1 text-[11px] text-[var(--sx-text-muted)] hover:bg-[var(--sx-hover)]"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      disabled={!draftText.trim()}
                      onClick={addComment}
                      className="rounded bg-[var(--sx-cta-bg)] px-2.5 py-1 text-[11px] font-medium text-[var(--sx-cta-fg)] disabled:opacity-40"
                    >
                      Add comment
                    </button>
                  </div>
                </div>
              )}

              {/* Queued Comments for Active File */}
              {activeFile && comments.some((c) => c.filePath === activeFile.path) && (
                <div className="space-y-1.5 border-b border-[var(--sx-border-subtle)] bg-[var(--sx-sidebar)] px-3 py-2">
                  {comments
                    .filter((c) => c.filePath === activeFile.path)
                    .map((c) => (
                      <div
                        key={c.id}
                        className="flex items-start justify-between gap-2 rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-surface)] px-2.5 py-1.5 text-[12px]"
                      >
                        <div className="min-w-0">
                          {c.lineNo && (
                            <span className="mr-1.5 font-mono text-[10px] text-[var(--sx-text-muted)]">L{c.lineNo}</span>
                          )}
                          <span className="text-[var(--sx-text-primary)]">{c.text}</span>
                        </div>
                        <button
                          type="button"
                          onClick={() => removeComment(c.id)}
                          aria-label="Remove comment"
                          className="shrink-0 rounded p-0.5 text-[var(--sx-text-muted)] hover:text-[var(--sx-text-primary)]"
                        >
                          <X className="h-3 w-3" aria-hidden="true" />
                        </button>
                      </div>
                    ))}
                </div>
              )}

              {/* Diff Lines Viewport (windowed for large files) */}
              <div className="min-h-0 flex-1 overflow-auto bg-[var(--sx-canvas)] font-mono text-[11.5px] leading-[1.6]">
                {loadingFileDiff === activeFile?.path ? (
                  <div className="flex items-center gap-2 p-4 font-sans text-[12px] text-[var(--sx-text-muted)]">
                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                    <span>Loading diff for {activeFile?.path}...</span>
                  </div>
                ) : !activeFile?.parsedFile || activeFile.parsedFile.lines.length === 0 ? (
                  <div className="p-4 font-sans text-[12px] text-[var(--sx-text-muted)]">
                    No unified diff hunks available for this file. Click Edit above to inspect its contents.
                  </div>
                ) : diffLayout === 'inline' ? (
                  <>
                  <table className="w-full border-collapse">
                    <tbody>
                      {activeFile.parsedFile.lines.slice(0, visibleLineLimit).map((line, idx) => {
                        if (line.type === 'hunk') {
                          return (
                            <tr key={idx} className="bg-[var(--sx-surface)] text-[var(--sx-text-muted)]">
                              <td colSpan={4} className="px-3 py-1 text-[11px]">
                                {line.text}
                              </td>
                            </tr>
                          );
                        }
                        const rowBg =
                          line.type === 'add'
                            ? 'bg-[var(--sx-diff-add-bg)]'
                            : line.type === 'remove'
                            ? 'bg-[var(--sx-diff-del-bg)]'
                            : '';
                        const textColor =
                          line.type === 'add'
                            ? 'text-[var(--sx-diff-add-text)]'
                            : line.type === 'remove'
                            ? 'text-[var(--sx-diff-del-text)]'
                            : 'text-[var(--sx-text-secondary)]';
                        const lineNumber = line.newLineNo ?? line.oldLineNo;

                        return (
                          <tr key={idx} className={`group ${rowBg}`}>
                            <td className="w-9 select-none px-2 text-right text-[10.5px] text-[var(--sx-text-muted)] tabular-nums">
                              {line.oldLineNo ?? ''}
                            </td>
                            <td className="w-9 select-none border-r border-[var(--sx-border-subtle)] px-2 text-right text-[10.5px] text-[var(--sx-text-muted)] tabular-nums">
                              {line.newLineNo ?? ''}
                            </td>
                            <td className="w-6 select-none text-center">
                              <button
                                type="button"
                                onClick={() =>
                                  setDraftTarget({ filePath: activeFile.path, lineNo: lineNumber })
                                }
                                title="Add inline comment on this line"
                                className="rounded px-1 text-[10px] text-[var(--sx-text-muted)] opacity-0 hover:bg-[var(--sx-hover)] hover:text-[var(--sx-text-primary)] group-hover:opacity-100"
                              >
                                +
                              </button>
                            </td>
                            <td className={`whitespace-pre px-2 ${textColor}`}>
                              {line.type === 'add' ? '+' : line.type === 'remove' ? '-' : ' '}
                              {line.text}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                  {activeFile.parsedFile.lines.length > visibleLineLimit && (
                    <div className="border-t border-[var(--sx-border-subtle)] p-2 text-center font-sans">
                      <button
                        type="button"
                        onClick={() => setVisibleLineLimit((n) => n + 400)}
                        className="rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-surface)] px-3 py-1 text-[11.5px] text-[var(--sx-text-secondary)] hover:bg-[var(--sx-hover)] hover:text-[var(--sx-text-primary)]"
                      >
                        Show 400 more lines ({activeFile.parsedFile.lines.length - visibleLineLimit} remaining)
                      </button>
                    </div>
                  )}
                  </>
                ) : (
                  <>
                  <table className="w-full table-fixed border-collapse">
                    <tbody>
                      {activeFile.parsedFile.splitRows.slice(0, visibleLineLimit).map((row, idx) => {
                        if (row.isHunk) {
                          return (
                            <tr key={idx} className="bg-[var(--sx-surface)] text-[var(--sx-text-muted)]">
                              <td colSpan={4} className="px-3 py-1 text-[11px]">
                                {row.hunkHeader}
                              </td>
                            </tr>
                          );
                        }
                        const leftBg = row.left?.type === 'remove' ? 'bg-[var(--sx-diff-del-bg)]' : '';
                        const rightBg = row.right?.type === 'add' ? 'bg-[var(--sx-diff-add-bg)]' : '';
                        const leftColor =
                          row.left?.type === 'remove' ? 'text-[var(--sx-diff-del-text)]' : 'text-[var(--sx-text-secondary)]';
                        const rightColor =
                          row.right?.type === 'add' ? 'text-[var(--sx-diff-add-text)]' : 'text-[var(--sx-text-secondary)]';

                        return (
                          <tr key={idx} className="border-b border-[var(--sx-border-subtle)]/30">
                            <td className={`w-9 select-none px-1.5 text-right text-[10px] text-[var(--sx-text-muted)] tabular-nums ${leftBg}`}>
                              {row.left?.oldLineNo ?? ''}
                            </td>
                            <td className={`w-1/2 overflow-x-auto whitespace-pre border-r border-[var(--sx-border-subtle)] px-2 ${leftBg} ${leftColor}`}>
                              {row.left ? row.left.text : ''}
                            </td>
                            <td className={`w-9 select-none px-1.5 text-right text-[10px] text-[var(--sx-text-muted)] tabular-nums ${rightBg}`}>
                              {row.right?.newLineNo ?? ''}
                            </td>
                            <td className={`w-1/2 overflow-x-auto whitespace-pre px-2 ${rightBg} ${rightColor}`}>
                              {row.right ? row.right.text : ''}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                  {activeFile.parsedFile.splitRows.length > visibleLineLimit && (
                    <div className="border-t border-[var(--sx-border-subtle)] p-2 text-center font-sans">
                      <button
                        type="button"
                        onClick={() => setVisibleLineLimit((n) => n + 400)}
                        className="rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-surface)] px-3 py-1 text-[11.5px] text-[var(--sx-text-secondary)] hover:bg-[var(--sx-hover)] hover:text-[var(--sx-text-primary)]"
                      >
                        Show 400 more rows ({activeFile.parsedFile.splitRows.length - visibleLineLimit} remaining)
                      </button>
                    </div>
                  )}
                  </>
                )}
              </div>

              {/* Local Commit Box */}
              <form
                onSubmit={handleCommit}
                className="shrink-0 space-y-2 border-t border-[var(--sx-border-subtle)] bg-[var(--sx-sidebar)] p-3"
              >
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={commitMessage}
                    onChange={(e) => setCommitMessage(e.target.value)}
                    placeholder="Commit message (local Git, no push)..."
                    aria-label="Local commit message"
                    className="h-8 min-w-0 flex-1 rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-surface)] px-2.5 text-[12px] text-[var(--sx-text-primary)] placeholder:text-[var(--sx-text-muted)] focus:border-[var(--sx-border-strong)] focus:outline-none"
                  />
                  <Button
                    type="submit"
                    variant="primary"
                    size="sm"
                    disabled={!commitMessage.trim() || busyAction !== null}
                  >
                    {busyAction === 'commit' ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                    ) : (
                      <GitCommitHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                    <span>Commit</span>
                  </Button>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--sx-text-muted)]">
                  <label className="flex items-center gap-1.5">
                    <input
                      type="checkbox"
                      checked={stageAllOnCommit}
                      onChange={(e) => setStageAllOnCommit(e.target.checked)}
                      className="h-3 w-3 accent-[var(--sx-accent)]"
                    />
                    <span>Stage all changes</span>
                  </label>
                  {hasCommitIdentity && gitState?.status.authorName ? (
                    <span className="truncate font-mono text-[10.5px]">
                      {gitState.status.authorName} &lt;{gitState.status.authorEmail}&gt;
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setShowIdentityFields((v) => !v)}
                      className="text-[var(--sx-warning)] hover:underline"
                    >
                      Set commit identity (repo-local only)
                    </button>
                  )}
                </div>

                {needsIdentityPrompt && (
                  <div className="space-y-1.5 rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-surface)] p-2.5 text-[11.5px]">
                    <p className="text-[var(--sx-text-muted)]">
                      No Git author is configured for this repo. Enter your name &amp; email to commit locally (global Git config is never modified), or use History &rarr; Checkpoint without an author.
                    </p>
                    <div className="grid gap-1.5 sm:grid-cols-2">
                      <input
                        type="text"
                        value={authorName}
                        onChange={(e) => setAuthorName(e.target.value)}
                        placeholder="Your name"
                        aria-label="Commit author name"
                        className="h-7 rounded border border-[var(--sx-border-subtle)] bg-[var(--sx-canvas)] px-2 text-[11.5px] text-[var(--sx-text-primary)] focus:outline-none"
                      />
                      <input
                        type="email"
                        value={authorEmail}
                        onChange={(e) => setAuthorEmail(e.target.value)}
                        placeholder="you@example.com"
                        aria-label="Commit author email"
                        className="h-7 rounded border border-[var(--sx-border-subtle)] bg-[var(--sx-canvas)] px-2 text-[11.5px] text-[var(--sx-text-primary)] focus:outline-none"
                      />
                    </div>
                    <label className="flex items-center gap-1.5 text-[11px] text-[var(--sx-text-muted)]">
                      <input
                        type="checkbox"
                        checked={saveRepoLocalIdentity}
                        onChange={(e) => setSaveRepoLocalIdentity(e.target.checked)}
                        className="h-3 w-3 accent-[var(--sx-accent)]"
                      />
                      <span>Save inside this repository&apos;s local config only</span>
                    </label>
                  </div>
                )}
              </form>
            </div>
          )}
        </>
      )}

      {/* SECTION 2: LOCAL BRANCHES, AGENT BRANCHES & BRANCH COMPARISON */}
      {section === 'branches' && (
        <div className="flex-1 space-y-4 overflow-y-auto p-3.5">
          {/* Create Branch / Agent Branch */}
          <div className="space-y-2 rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-surface)] p-3">
            <div className="text-[11.5px] font-medium text-[var(--sx-text-secondary)]">Create local branch</div>
            <div className="flex items-center gap-1.5">
              <input
                type="text"
                value={newBranchName}
                onChange={(e) => setNewBranchName(e.target.value)}
                placeholder="feature/auth-flow or task slug"
                aria-label="New branch name"
                className="h-8 min-w-0 flex-1 rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-canvas)] px-2.5 font-mono text-[12px] text-[var(--sx-text-primary)] placeholder:text-[var(--sx-text-muted)] focus:border-[var(--sx-border-strong)] focus:outline-none"
              />
              <Button
                variant="secondary"
                size="sm"
                disabled={!newBranchName.trim() || busyAction !== null}
                onClick={() => void handleCreateBranch(false)}
              >
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Create</span>
              </Button>
              <Button
                variant="tertiary"
                size="sm"
                disabled={busyAction !== null}
                onClick={() => void handleCreateBranch(true)}
                title="Create an isolated shreyx/ working branch for agent edits"
              >
                <Bot className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Agent</span>
              </Button>
            </div>
          </div>

          {/* Local Branches List */}
          <div>
            <div className="mb-1.5 flex items-center justify-between text-[11px] font-medium text-[var(--sx-text-muted)]">
              <span>Local branches ({branches.length})</span>
              <span>
                {gitState?.status.remoteOrigin ? 'Remote configured' : 'Local-only · no remote'}
              </span>
            </div>
            <div className="divide-y divide-[var(--sx-border-subtle)] rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-surface)]">
              {branches.length === 0 ? (
                <div className="px-3 py-3 text-[12px] text-[var(--sx-text-muted)]">
                  Branch <span className="font-mono text-[var(--sx-text-secondary)]">{gitState?.status.branch || 'main'}</span> is ready.
                </div>
              ) : (
                branches.map((b) => (
                  <div key={b.name} className="flex items-center justify-between gap-2 px-3 py-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate font-mono text-[12px] font-medium text-[var(--sx-text-primary)]">
                          {b.name}
                        </span>
                        {b.current && (
                          <span className="font-mono text-[10px] text-[var(--sx-success)]">current</span>
                        )}
                        {b.isAgentBranch && (
                          <span className="font-mono text-[10px] text-[var(--sx-accent)]">agent</span>
                        )}
                      </div>
                      {b.subject && (
                        <div className="truncate text-[11px] text-[var(--sx-text-muted)]">
                          {b.commit ? `${b.commit} · ` : ''}
                          {b.subject}
                        </div>
                      )}
                    </div>
                    {!b.current && (
                      <Button
                        variant="tertiary"
                        size="sm"
                        disabled={busyAction !== null}
                        onClick={() => void handleSwitchBranch(b.name)}
                      >
                        Switch
                      </Button>
                    )}
                  </div>
                ))
              )}
            </div>
          </div>

          {/* Branch Comparison */}
          {branches.length >= 2 && (
            <div className="space-y-2.5 rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-surface)] p-3">
              <div className="flex items-center gap-1.5 text-[11.5px] font-medium text-[var(--sx-text-secondary)]">
                <GitCompareArrows className="h-3.5 w-3.5 text-[var(--sx-text-muted)]" aria-hidden="true" />
                <span>Compare branches</span>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <select
                  aria-label="Base branch"
                  value={compareBase || branches[0]?.name || ''}
                  onChange={(e) => setCompareBase(e.target.value)}
                  className="h-8 rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-canvas)] px-2 font-mono text-[11.5px] text-[var(--sx-text-primary)] focus:outline-none"
                >
                  {branches.map((b) => (
                    <option key={b.name} value={b.name}>
                      base: {b.name}
                    </option>
                  ))}
                </select>
                <select
                  aria-label="Target branch"
                  value={compareTarget || gitState?.status.branch || ''}
                  onChange={(e) => setCompareTarget(e.target.value)}
                  className="h-8 rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-canvas)] px-2 font-mono text-[11.5px] text-[var(--sx-text-primary)] focus:outline-none"
                >
                  {branches.map((b) => (
                    <option key={b.name} value={b.name}>
                      target: {b.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex justify-end">
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={busyAction !== null}
                  onClick={() => void handleCompareBranches()}
                >
                  {busyAction === 'compare' && <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />}
                  <span>Compare</span>
                </Button>
              </div>

              {comparison && (
                <div className="space-y-2 border-t border-[var(--sx-border-subtle)] pt-2 text-[11.5px]">
                  <div className="flex items-center justify-between font-mono text-[11px] text-[var(--sx-text-secondary)]">
                    <span>
                      {comparison.baseRef} &rarr; {comparison.targetRef}
                    </span>
                    <span>
                      {comparison.commits.length} commit{comparison.commits.length === 1 ? '' : 's'}
                    </span>
                  </div>
                  {comparison.stat ? (
                    <pre className="max-h-40 overflow-auto rounded border border-[var(--sx-border-subtle)] bg-[var(--sx-canvas)] p-2 font-mono text-[10.5px] text-[var(--sx-text-secondary)]">
                      {comparison.stat}
                    </pre>
                  ) : (
                    <p className="text-[var(--sx-text-muted)]">No file differences between selected branches.</p>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* SECTION 3: LOCAL CHECKPOINTS, RECOVERY SNAPSHOTS & COMMIT HISTORY */}
      {section === 'checkpoints' && (
        <div className="flex-1 space-y-4 overflow-y-auto p-3.5">
          {/* Save Local Checkpoint */}
          <form
            onSubmit={handleSaveCheckpoint}
            className="space-y-2 rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-surface)] p-3"
          >
            <div className="text-[11.5px] font-medium text-[var(--sx-text-secondary)]">
              Create recoverable local checkpoint
            </div>
            <div className="flex items-center gap-1.5">
              <input
                type="text"
                value={checkpointLabel}
                onChange={(e) => setCheckpointLabel(e.target.value)}
                placeholder="e.g. Before refactor or Passing tests"
                aria-label="Checkpoint label"
                className="h-8 min-w-0 flex-1 rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-canvas)] px-2.5 text-[12px] text-[var(--sx-text-primary)] placeholder:text-[var(--sx-text-muted)] focus:border-[var(--sx-border-strong)] focus:outline-none"
              />
              <Button type="submit" variant="primary" size="sm" disabled={busyAction !== null}>
                {busyAction === 'checkpoint' ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <History className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                <span>Save</span>
              </Button>
            </div>
            <p className="text-[11px] text-[var(--sx-text-muted)]">
              Captures a full workspace snapshot locally (works even before your first Git commit or without GitHub). Restoring always creates a safety backup first.
            </p>
          </form>

          {/* Local Snapshots List */}
          <div>
            <div className="mb-1.5 text-[11px] font-medium text-[var(--sx-text-muted)]">
              Local checkpoints &amp; snapshots ({checkpoints.length})
            </div>
            {checkpoints.length === 0 ? (
              <div className="rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-surface)] px-3 py-3 text-[12px] text-[var(--sx-text-muted)]">
                No local checkpoints saved yet. Create one above to preserve a recoverable state of this project.
              </div>
            ) : (
              <div className="divide-y divide-[var(--sx-border-subtle)] rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-surface)]">
                {checkpoints.map((snap) => (
                  <div key={snap.id} className="flex items-center justify-between gap-2 px-3 py-2">
                    <div className="min-w-0">
                      <div className="truncate text-[12px] font-medium text-[var(--sx-text-primary)]">
                        {snap.label}
                      </div>
                      <div className="mt-0.5 font-mono text-[10.5px] text-[var(--sx-text-muted)]">
                        {snap.gitBranch || 'local'} · {snap.fileCount} files ({formatBytes(snap.totalBytes)}) · {formatShortTime(snap.createdAt)}
                      </div>
                    </div>
                    <Button
                      variant="tertiary"
                      size="sm"
                      disabled={busyAction !== null}
                      onClick={() => void handleRestoreCheckpoint(snap.id)}
                    >
                      <RotateCcw className="h-3 w-3" aria-hidden="true" />
                      <span>Restore</span>
                    </Button>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Session File Backups */}
          {backups.length > 0 && (
            <div>
              <div className="mb-1.5 text-[11px] font-medium text-[var(--sx-text-muted)]">
                Session file rollbacks ({backups.length})
              </div>
              <div className="divide-y divide-[var(--sx-border-subtle)] rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-surface)]">
                {backups.map((b) => (
                  <div key={`${b.relativePath}-${b.timestamp}`} className="flex items-center justify-between gap-2 px-3 py-2">
                    <span className="truncate font-mono text-[11px] text-[var(--sx-text-secondary)]">{b.relativePath}</span>
                    <button
                      type="button"
                      onClick={() => onRollbackFile(b.relativePath)}
                      className="inline-flex shrink-0 items-center gap-1 rounded px-2 py-0.5 text-[11px] text-[var(--sx-warning)] hover:bg-[var(--sx-hover)]"
                    >
                      <RotateCcw className="h-3 w-3" aria-hidden="true" />
                      Revert
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Recent Commits */}
          <div>
            <div className="mb-1.5 text-[11px] font-medium text-[var(--sx-text-muted)]">
              Commit history ({gitState?.log?.length ?? 0})
            </div>
            {(gitState?.log?.length ?? 0) === 0 ? (
              <div className="rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-surface)] px-3 py-3 text-[12px] text-[var(--sx-text-muted)]">
                No Git commits yet on branch <span className="font-mono">{gitState?.status.branch || 'main'}</span>.
              </div>
            ) : (
              <div className="divide-y divide-[var(--sx-border-subtle)] rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-surface)]">
                {gitState!.log.slice(0, 15).map((c) => (
                  <div key={c.hash} className="px-3 py-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-[12px] text-[var(--sx-text-primary)]">{c.subject}</span>
                      <span className="shrink-0 font-mono text-[11px] text-[var(--sx-text-muted)]">{c.hash.slice(0, 7)}</span>
                    </div>
                    <div className="mt-0.5 text-[11px] text-[var(--sx-text-muted)]">
                      {c.author} · {c.date}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
