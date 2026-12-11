import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ChevronLeft,
  Copy,
  FileCode2,
  Folder,
  FolderTree,
  MoreHorizontal,
  Radio,
  RefreshCw,
  Save,
} from 'lucide-react';
import { api, type WorkspaceFileEntry } from '../api/client';
import { ActionMenu, SplitButton } from './ui/Controls';

export interface LiveEditorFileUpdate {
  path: string;
  content?: string;
  revision: number;
  operation: 'creating' | 'editing' | 'deleting';
}

interface EditorPaneProps {
  projectId: string;
  sessionId?: string;
  currentDir: string;
  entries: WorkspaceFileEntry[];
  activeFilePath: string | null;
  liveFileUpdate?: LiveEditorFileUpdate | null;
  recentFiles?: string[];
  liveFollow?: boolean;
  onToggleLiveFollow?: () => void;
  onRefreshExplorer?: () => void;
  onNavigateDir: (dir: string) => void;
  onOpenFile: (relPath: string) => void;
  onFileSaved: (relPath: string) => void;
  onDirtyChange?: (dirty: boolean) => void;
  onNotify: (msg: string, tone?: 'info' | 'error' | 'success') => void;
}

function splitFileDisplay(relPath: string): { name: string; dir: string } {
  const idx = relPath.lastIndexOf('/');
  if (idx < 0) return { name: relPath, dir: '' };
  return { name: relPath.slice(idx + 1), dir: relPath.slice(0, idx) };
}

export const EditorPane: React.FC<EditorPaneProps> = ({
  projectId,
  sessionId,
  currentDir,
  entries,
  activeFilePath,
  liveFileUpdate = null,
  recentFiles = [],
  liveFollow = true,
  onToggleLiveFollow,
  onRefreshExplorer,
  onNavigateDir,
  onOpenFile,
  onFileSaved,
  onDirtyChange,
  onNotify,
}) => {
  const [showTree, setShowTree] = useState(true);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [originalContent, setOriginalContent] = useState('');
  const [content, setContent] = useState('');
  const [loadError, setLoadError] = useState<string | null>(null);
  const [externalUpdatePending, setExternalUpdatePending] = useState(false);
  const [justUpdatedLive, setJustUpdatedLive] = useState(false);

  const isDirty = Boolean(activeFilePath) && content !== originalContent;
  const isDirtyRef = useRef(isDirty);
  isDirtyRef.current = isDirty;

  useEffect(() => {
    onDirtyChange?.(isDirty);
  }, [isDirty, onDirtyChange]);

  const loadSeqRef = useRef(0);
  const lastAppliedRevisionRef = useRef<number>(0);
  const liveFlashTimerRef = useRef<number | null>(null);
  const liveFileUpdateRef = useRef<LiveEditorFileUpdate | null>(liveFileUpdate);
  liveFileUpdateRef.current = liveFileUpdate;

  const triggerLiveFlash = useCallback(() => {
    setJustUpdatedLive(true);
    if (liveFlashTimerRef.current !== null) {
      window.clearTimeout(liveFlashTimerRef.current);
    }
    liveFlashTimerRef.current = window.setTimeout(() => {
      setJustUpdatedLive(false);
      liveFlashTimerRef.current = null;
    }, 1800);
  }, []);

  useEffect(() => {
    return () => {
      if (liveFlashTimerRef.current !== null) {
        window.clearTimeout(liveFlashTimerRef.current);
      }
    };
  }, []);

  const loadFile = useCallback(
    async (relPath: string, opts?: { silent?: boolean }) => {
      const seq = ++loadSeqRef.current;
      if (!opts?.silent) {
        setLoading(true);
      }
      setLoadError(null);
      try {
        const res = await api.readWorkspaceFile(projectId, relPath, sessionId);
        if (seq !== loadSeqRef.current) return;
        setOriginalContent(res.content);
        setContent(res.content);
        setExternalUpdatePending(false);
      } catch (err) {
        if (seq !== loadSeqRef.current) return;
        setLoadError(err instanceof Error ? err.message : 'Unable to read file');
      } finally {
        if (seq === loadSeqRef.current) {
          setLoading(false);
        }
      }
    },
    [projectId, sessionId]
  );

  // Load whenever project, session worktree, or selected file changes
  useEffect(() => {
    if (!activeFilePath) {
      loadSeqRef.current++;
      setOriginalContent('');
      setContent('');
      setLoadError(null);
      setLoading(false);
      setExternalUpdatePending(false);
      return;
    }

    // Zero-latency instant hydrate when the SSE write/edit event already delivered the exact file content
    const latest = liveFileUpdateRef.current;
    if (
      latest &&
      latest.path === activeFilePath &&
      latest.operation !== 'deleting' &&
      typeof latest.content === 'string'
    ) {
      loadSeqRef.current++;
      lastAppliedRevisionRef.current = latest.revision;
      setOriginalContent(latest.content);
      setContent(latest.content);
      setLoadError(null);
      setLoading(false);
      setExternalUpdatePending(false);
      triggerLiveFlash();
      return;
    }

    void loadFile(activeFilePath);
  }, [projectId, sessionId, activeFilePath, loadFile, triggerLiveFlash]);

  // Apply real-time agent writes/edits to the currently open file without losing unsaved manual edits
  useEffect(() => {
    if (!liveFileUpdate || !activeFilePath) return;
    if (liveFileUpdate.path !== activeFilePath) return;
    if (liveFileUpdate.revision === lastAppliedRevisionRef.current) return;
    lastAppliedRevisionRef.current = liveFileUpdate.revision;

    if (liveFileUpdate.operation === 'deleting') {
      if (isDirtyRef.current) {
        setExternalUpdatePending(true);
      } else {
        setOriginalContent('');
        setContent('');
        setLoadError('This file was deleted from the workspace.');
      }
      return;
    }

    if (isDirtyRef.current) {
      setExternalUpdatePending(true);
      return;
    }

    if (typeof liveFileUpdate.content === 'string') {
      loadSeqRef.current++;
      setOriginalContent(liveFileUpdate.content);
      setContent(liveFileUpdate.content);
      setLoadError(null);
      setLoading(false);
      setExternalUpdatePending(false);
      triggerLiveFlash();
    } else {
      void loadFile(activeFilePath, { silent: true }).then(() => triggerLiveFlash());
    }
  }, [liveFileUpdate, activeFilePath, loadFile, triggerLiveFlash]);

  const handleSave = async () => {
    if (!activeFilePath || !isDirty || saving) return;
    setSaving(true);
    try {
      await api.writeWorkspaceFile(projectId, activeFilePath, content, sessionId);
      setOriginalContent(content);
      setExternalUpdatePending(false);
      onFileSaved(activeFilePath);
      onNotify(`Saved ${activeFilePath}`, 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to save file', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleEditorKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      void handleSave();
    }
  };

  const parentDir =
    currentDir === '.'
      ? null
      : currentDir.includes('/')
      ? currentDir.split('/').slice(0, -1).join('/') || '.'
      : '.';

  const lineCount = Math.max(1, content.split('\n').length);

  const fileMenuSections = [
    {
      id: 'file-ops',
      label: 'File operations',
      items: [
        {
          id: 'toggle-tree',
          label: showTree ? 'Hide file explorer' : 'Show file explorer',
          icon: FolderTree,
          onSelect: () => setShowTree((v) => !v),
        },
        ...(onRefreshExplorer
          ? [
              {
                id: 'refresh-explorer',
                label: 'Refresh file explorer',
                icon: RefreshCw,
                onSelect: () => onRefreshExplorer(),
              },
            ]
          : []),
        ...(activeFilePath
          ? [
              {
                id: 'reload',
                label: 'Reload from disk',
                icon: RefreshCw,
                onSelect: () => void loadFile(activeFilePath),
              },
              {
                id: 'copy-path',
                label: 'Copy file path',
                icon: Copy,
                onSelect: () => {
                  void navigator.clipboard?.writeText(activeFilePath);
                  onNotify(`Copied ${activeFilePath}`, 'info');
                },
              },
            ]
          : []),
      ],
    },
  ];

  return (
    <div className="flex h-full flex-col bg-[var(--sx-panel)]">
      {/* Editor Toolbar */}
      <div className="flex items-center justify-between gap-2 border-b border-[var(--sx-border-subtle)] px-3 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate font-mono text-[12px] text-[var(--sx-text-primary)]" title={activeFilePath || currentDir}>
            {activeFilePath || `/${currentDir === '.' ? '' : currentDir}`}
          </span>
          {isDirty && (
            <span className="shrink-0 font-mono text-[10px] text-[var(--sx-warning)]">unsaved</span>
          )}
          {!isDirty && justUpdatedLive && activeFilePath && (
            <span className="shrink-0 font-mono text-[10px] text-[var(--sx-success)]">updated</span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {onToggleLiveFollow && (
            <button
              type="button"
              onClick={onToggleLiveFollow}
              title={
                liveFollow
                  ? 'Following agent file writes in real time (click to pause)'
                  : 'Real-time follow paused (click to resume)'
              }
              aria-pressed={liveFollow}
              className={`inline-flex h-7 items-center gap-1.5 whitespace-nowrap rounded-[var(--sx-radius-sm)] border px-2 text-[11px] font-medium transition-colors ${
                liveFollow
                  ? 'border-[var(--sx-border-strong)] bg-[var(--sx-raised)] text-[var(--sx-text-primary)]'
                  : 'border-transparent text-[var(--sx-text-muted)] hover:bg-[var(--sx-hover)] hover:text-[var(--sx-text-primary)]'
              }`}
            >
              <Radio
                className={`h-3 w-3 ${liveFollow ? 'text-[var(--sx-success)]' : 'text-[var(--sx-text-muted)]'}`}
                aria-hidden="true"
              />
              <span>Live</span>
            </button>
          )}

          {activeFilePath ? (
            <SplitButton
              label={saving ? 'Saving' : 'Save'}
              icon={Save}
              variant={isDirty ? 'primary' : 'secondary'}
              primaryDisabled={!isDirty || saving}
              onPrimaryClick={() => void handleSave()}
              menuLabel="File actions"
              menuSections={fileMenuSections}
            />
          ) : (
            <ActionMenu
              trigger={<MoreHorizontal className="h-3.5 w-3.5" aria-hidden="true" />}
              triggerLabel="Explorer actions"
              triggerClassName="inline-flex h-7 w-7 items-center justify-center rounded-[var(--sx-radius-sm)] text-[var(--sx-text-muted)] hover:bg-[var(--sx-hover)] hover:text-[var(--sx-text-primary)]"
              sections={fileMenuSections}
            />
          )}
        </div>
      </div>

      {externalUpdatePending && activeFilePath && (
        <div className="flex items-center justify-between gap-2 border-b border-[var(--sx-warning)]/30 bg-[var(--sx-warning-surface)] px-3 py-1.5 text-[11.5px] text-[var(--sx-text-primary)]">
          <span>This file was updated on disk while you have unsaved edits.</span>
          <button
            type="button"
            onClick={() => void loadFile(activeFilePath)}
            className="inline-flex shrink-0 items-center gap-1 rounded-[var(--sx-radius-xs)] border border-[var(--sx-border-strong)] bg-[var(--sx-panel)] px-2 py-0.5 text-[11px] font-medium text-[var(--sx-text-primary)] hover:bg-[var(--sx-hover)]"
          >
            <RefreshCw className="h-3 w-3" aria-hidden="true" />
            Reload
          </button>
        </div>
      )}

      {/* Split Explorer + Editable Buffer */}
      <div className="flex min-h-0 flex-1">
        {showTree && (
          <div className="flex w-48 shrink-0 flex-col border-r border-[var(--sx-border-subtle)] bg-[var(--sx-sidebar)]">
            <div className="flex items-center justify-between gap-1 border-b border-[var(--sx-border-subtle)] px-2.5 py-1.5">
              <span className="truncate font-mono text-[11px] text-[var(--sx-text-muted)]" title={currentDir}>
                {currentDir === '.' ? 'workspace' : currentDir}
              </span>
              <div className="flex shrink-0 items-center gap-0.5">
                {parentDir && (
                  <button
                    type="button"
                    onClick={() => onNavigateDir(parentDir)}
                    aria-label="Up one directory"
                    title="Up one directory"
                    className="rounded p-0.5 text-[var(--sx-text-muted)] hover:bg-[var(--sx-hover)] hover:text-[var(--sx-text-primary)]"
                  >
                    <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                )}
                {onRefreshExplorer && (
                  <button
                    type="button"
                    onClick={onRefreshExplorer}
                    aria-label="Refresh files"
                    title="Refresh files"
                    className="rounded p-0.5 text-[var(--sx-text-muted)] hover:bg-[var(--sx-hover)] hover:text-[var(--sx-text-primary)]"
                  >
                    <RefreshCw className="h-3 w-3" aria-hidden="true" />
                  </button>
                )}
              </div>
            </div>

            <div className="flex-1 overflow-y-auto p-1">
              {recentFiles.length > 0 && (
                <div className="mb-2 border-b border-[var(--sx-border-subtle)] pb-2">
                  <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-[var(--sx-text-muted)]">
                    Written ({recentFiles.length})
                  </div>
                  {recentFiles.slice(0, 30).map((relPath) => {
                    const isSelected = activeFilePath === relPath;
                    const isLatestLive = liveFileUpdate?.path === relPath;
                    const { name, dir } = splitFileDisplay(relPath);
                    return (
                      <button
                        key={relPath}
                        type="button"
                        onClick={() => onOpenFile(relPath)}
                        title={relPath}
                        className={`flex w-full items-center gap-1.5 rounded-[var(--sx-radius-sm)] px-2 py-1 text-left text-[12px] transition-colors ${
                          isSelected
                            ? 'bg-[var(--sx-hover)] text-[var(--sx-text-primary)]'
                            : 'text-[var(--sx-text-secondary)] hover:bg-[var(--sx-hover)]/60 hover:text-[var(--sx-text-primary)]'
                        }`}
                      >
                        <FileCode2
                          className={`h-3.5 w-3.5 shrink-0 ${
                            isLatestLive ? 'text-[var(--sx-success)]' : 'text-[var(--sx-text-muted)]'
                          }`}
                          aria-hidden="true"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="truncate font-mono text-[11.5px] leading-tight">{name}</div>
                          {dir && (
                            <div className="truncate font-mono text-[9.5px] leading-tight text-[var(--sx-text-muted)]">
                              {dir}
                            </div>
                          )}
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}

              {entries.length > 0 ? (
                <div>
                  {recentFiles.length > 0 && (
                    <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-[var(--sx-text-muted)]">
                      Explorer
                    </div>
                  )}
                  {entries.map((entry) => {
                    const isSelected = activeFilePath === entry.path;
                    return (
                      <button
                        key={entry.path}
                        type="button"
                        onClick={() => {
                          if (entry.type === 'directory') onNavigateDir(entry.path);
                          else onOpenFile(entry.path);
                        }}
                        className={`flex w-full items-center gap-1.5 rounded-[var(--sx-radius-sm)] px-2 py-1 text-left text-[12px] transition-colors ${
                          isSelected
                            ? 'bg-[var(--sx-hover)] text-[var(--sx-text-primary)]'
                            : 'text-[var(--sx-text-secondary)] hover:bg-[var(--sx-hover)]/60 hover:text-[var(--sx-text-primary)]'
                        }`}
                      >
                        {entry.type === 'directory' ? (
                          <Folder className="h-3.5 w-3.5 shrink-0 text-[var(--sx-text-muted)]" aria-hidden="true" />
                        ) : (
                          <FileCode2 className="h-3.5 w-3.5 shrink-0 text-[var(--sx-text-muted)]" aria-hidden="true" />
                        )}
                        <span className="truncate font-mono text-[11.5px]">{entry.name}</span>
                      </button>
                    );
                  })}
                </div>
              ) : (
                recentFiles.length === 0 && (
                  <div className="px-2.5 py-4 text-[11px] text-[var(--sx-text-muted)]">
                    No files yet. Files written by the agent appear here automatically.
                  </div>
                )
              )}
            </div>
          </div>
        )}

        <div className="flex min-w-0 flex-1 flex-col bg-[var(--sx-canvas)]">
          {!activeFilePath ? (
            <div className="flex flex-1 flex-col items-center justify-center px-6 text-center">
              <FileCode2 className="h-6 w-6 text-[var(--sx-text-muted)]" aria-hidden="true" />
              <p className="mt-2 text-[13px] text-[var(--sx-text-secondary)]">Select a file from the explorer</p>
              <p className="mt-1 text-[11.5px] text-[var(--sx-text-muted)]">
                Files written by the agent open here automatically in real time, or edit directly and save with ⌘S.
              </p>
            </div>
          ) : loading ? (
            <div className="p-4 font-mono text-[12px] text-[var(--sx-text-muted)]">Loading {activeFilePath}...</div>
          ) : loadError ? (
            <div className="p-4 text-[12px] text-[var(--sx-danger)]">{loadError}</div>
          ) : (
            <div className="flex min-h-0 flex-1 overflow-auto">
              {/* Line Numbers Gutter */}
              <div
                aria-hidden="true"
                className="select-none border-r border-[var(--sx-border-subtle)] bg-[var(--sx-sidebar)] px-2.5 py-3 text-right font-mono text-[11.5px] leading-[1.6] text-[var(--sx-text-muted)] tabular-nums"
              >
                {Array.from({ length: lineCount }, (_, idx) => (
                  <div key={idx}>{idx + 1}</div>
                ))}
              </div>
              <textarea
                aria-label={`Editor for ${activeFilePath}`}
                spellCheck={false}
                value={content}
                onChange={(e) => setContent(e.target.value)}
                onKeyDown={handleEditorKeyDown}
                className="min-h-full flex-1 resize-none bg-transparent p-3 font-mono text-[12px] leading-[1.6] text-[var(--sx-text-primary)] focus:outline-none whitespace-pre overflow-x-auto"
              />
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
