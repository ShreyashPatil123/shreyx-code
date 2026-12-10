import React, { useEffect, useState } from 'react';
import {
  ChevronLeft,
  Copy,
  FileCode2,
  Folder,
  FolderTree,
  MoreHorizontal,
  RefreshCw,
  Save,
} from 'lucide-react';
import { api, type WorkspaceFileEntry } from '../api/client';
import { ActionMenu, SplitButton } from './ui/Controls';

interface EditorPaneProps {
  projectId: string;
  currentDir: string;
  entries: WorkspaceFileEntry[];
  activeFilePath: string | null;
  onNavigateDir: (dir: string) => void;
  onOpenFile: (relPath: string) => void;
  onFileSaved: (relPath: string) => void;
  onNotify: (msg: string, tone?: 'info' | 'error' | 'success') => void;
}

export const EditorPane: React.FC<EditorPaneProps> = ({
  projectId,
  currentDir,
  entries,
  activeFilePath,
  onNavigateDir,
  onOpenFile,
  onFileSaved,
  onNotify,
}) => {
  const [showTree, setShowTree] = useState(true);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [originalContent, setOriginalContent] = useState('');
  const [content, setContent] = useState('');
  const [loadError, setLoadError] = useState<string | null>(null);

  const isDirty = Boolean(activeFilePath) && content !== originalContent;

  const loadFile = async (relPath: string) => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await api.readWorkspaceFile(projectId, relPath);
      setOriginalContent(res.content);
      setContent(res.content);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Unable to read file');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (activeFilePath) {
      void loadFile(activeFilePath);
    } else {
      setOriginalContent('');
      setContent('');
      setLoadError(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, activeFilePath]);

  const handleSave = async () => {
    if (!activeFilePath || !isDirty || saving) return;
    setSaving(true);
    try {
      await api.writeWorkspaceFile(projectId, activeFilePath, content);
      setOriginalContent(content);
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
          <span className="truncate font-mono text-[12px] text-[var(--sx-text-primary)]">
            {activeFilePath || `/${currentDir === '.' ? '' : currentDir}`}
          </span>
          {isDirty && (
            <span className="shrink-0 font-mono text-[10px] text-[var(--sx-warning)]">unsaved</span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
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

      {/* Split Explorer + Editable Buffer */}
      <div className="flex min-h-0 flex-1">
        {showTree && (
          <div className="flex w-44 shrink-0 flex-col border-r border-[var(--sx-border-subtle)] bg-[var(--sx-sidebar)]">
            <div className="flex items-center justify-between border-b border-[var(--sx-border-subtle)] px-2.5 py-1.5">
              <span className="truncate font-mono text-[11px] text-[var(--sx-text-muted)]">
                {currentDir === '.' ? 'workspace' : currentDir}
              </span>
              {parentDir && (
                <button
                  type="button"
                  onClick={() => onNavigateDir(parentDir)}
                  aria-label="Up one directory"
                  className="rounded p-0.5 text-[var(--sx-text-muted)] hover:bg-[var(--sx-hover)] hover:text-[var(--sx-text-primary)]"
                >
                  <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              )}
            </div>
            <div className="flex-1 overflow-y-auto p-1">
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
          </div>
        )}

        <div className="flex min-w-0 flex-1 flex-col bg-[var(--sx-canvas)]">
          {!activeFilePath ? (
            <div className="flex flex-1 flex-col items-center justify-center px-6 text-center">
              <FileCode2 className="h-6 w-6 text-[var(--sx-text-muted)]" aria-hidden="true" />
              <p className="mt-2 text-[13px] text-[var(--sx-text-secondary)]">Select a file from the explorer</p>
              <p className="mt-1 text-[11.5px] text-[var(--sx-text-muted)]">
                Edit files directly inside the workspace and save with ⌘S.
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
