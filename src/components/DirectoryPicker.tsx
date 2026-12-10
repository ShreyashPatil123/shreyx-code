import React, { useCallback, useEffect, useState } from 'react';
import {
  ArrowUp,
  Check,
  Folder,
  FolderGit2,
  Home,
  Loader2,
  Package,
  RefreshCw,
} from 'lucide-react';
import { api, type DirectoryBrowseResponse } from '../api/client';
import { Button } from './ui/Controls';

interface DirectoryPickerProps {
  initialPath?: string;
  selectedPath: string;
  onSelectPath: (dirPath: string) => void;
  actionLabel?: string;
  compact?: boolean;
}

export const DirectoryPicker: React.FC<DirectoryPickerProps> = ({
  initialPath,
  selectedPath,
  onSelectPath,
  actionLabel = 'Use current folder',
  compact = false,
}) => {
  const [data, setData] = useState<DirectoryBrowseResponse | null>(null);
  const [pathInput, setPathInput] = useState(selectedPath || initialPath || '');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadPath = useCallback(async (target?: string) => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.browseDirectory(target);
      setData(res);
      setPathInput(res.currentPath);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to read directory.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadPath(selectedPath || initialPath || undefined);
  }, [initialPath]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleGoPath = (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!pathInput.trim()) return;
    void loadPath(pathInput.trim());
  };

  return (
    <div className="rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-surface)]">
      {/* Top path navigation bar */}
      <div className="flex flex-wrap items-center gap-1.5 border-b border-[var(--sx-border-subtle)] px-2.5 py-2">
        <Button
          variant="icon"
          size="sm"
          disabled={!data?.parentPath || loading}
          onClick={() => data?.parentPath && void loadPath(data.parentPath)}
          title="Go to parent directory"
          aria-label="Go to parent directory"
        >
          <ArrowUp className="h-3.5 w-3.5" aria-hidden="true" />
        </Button>

        {data?.defaultProjectsDir && (
          <Button
            variant="tertiary"
            size="sm"
            disabled={loading}
            onClick={() => void loadPath(data.defaultProjectsDir)}
            title={`Jump to default projects directory (${data.defaultProjectsDir})`}
          >
            <Folder className="h-3 w-3" aria-hidden="true" />
            <span>Projects</span>
          </Button>
        )}

        {data?.homeDir && (
          <Button
            variant="tertiary"
            size="sm"
            disabled={loading}
            onClick={() => void loadPath(data.homeDir)}
            title={`Jump to home directory (${data.homeDir})`}
          >
            <Home className="h-3 w-3" aria-hidden="true" />
            <span>Home</span>
          </Button>
        )}

        <div className="flex min-w-[180px] flex-1 items-center gap-1.5">
          <label htmlFor="dir-picker-path-input" className="sr-only">
            Directory path
          </label>
          <input
            id="dir-picker-path-input"
            type="text"
            value={pathInput}
            onChange={(e) => setPathInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                handleGoPath();
              }
            }}
            placeholder="/path/to/folder"
            className="h-7 min-w-0 flex-1 rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] px-2 font-mono text-[11.5px] text-[var(--sx-text-primary)] placeholder:text-[var(--sx-text-muted)] focus:border-[var(--sx-border-strong)] focus:outline-none"
          />
          <Button
            variant="secondary"
            size="sm"
            onClick={() => handleGoPath()}
            disabled={loading}
            aria-label="Navigate to path"
          >
            Go
          </Button>
          <Button
            variant="icon"
            size="sm"
            onClick={() => void loadPath(data?.currentPath || pathInput || undefined)}
            disabled={loading}
            aria-label="Refresh directory listing"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
          </Button>
        </div>
      </div>

      {error && (
        <div className="border-b border-[var(--sx-border-subtle)] bg-[var(--sx-danger)]/10 px-3 py-2 text-[11.5px] text-[var(--sx-danger)]">
          {error}
        </div>
      )}

      {/* Directory entries */}
      <div className={`${compact ? 'max-h-40' : 'max-h-52'} overflow-y-auto divide-y divide-[var(--sx-border-subtle)]/60`}>
        {loading && !data ? (
          <div className="flex items-center justify-center gap-2 py-8 text-[12px] text-[var(--sx-text-muted)]">
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            <span>Reading directory...</span>
          </div>
        ) : data && data.entries.length === 0 ? (
          <div className="px-3 py-6 text-center text-[12px] text-[var(--sx-text-muted)]">
            No subfolders in this directory.
          </div>
        ) : (
          data?.entries.map((entry) => {
            const isSelected = selectedPath === entry.path;
            return (
              <div
                key={entry.path}
                className={`flex items-center justify-between gap-2 px-2.5 py-1.5 text-[12px] transition-colors ${
                  isSelected
                    ? 'bg-[var(--sx-hover)] text-[var(--sx-text-primary)]'
                    : 'text-[var(--sx-text-secondary)] hover:bg-[var(--sx-hover)]/60'
                }`}
              >
                <button
                  type="button"
                  onClick={() => void loadPath(entry.path)}
                  className="flex min-w-0 flex-1 items-center gap-2 text-left"
                  title={`Open ${entry.path}`}
                >
                  {entry.isGitRepo ? (
                    <FolderGit2 className="h-3.5 w-3.5 shrink-0 text-[var(--sx-accent)]" aria-hidden="true" />
                  ) : (
                    <Folder className="h-3.5 w-3.5 shrink-0 text-[var(--sx-text-muted)]" aria-hidden="true" />
                  )}
                  <span className="truncate font-medium text-[var(--sx-text-primary)]">{entry.name}</span>
                  {(entry.isGitRepo || entry.hasPackageJson) && (
                    <span className="hidden items-center gap-1.5 font-mono text-[10.5px] text-[var(--sx-text-muted)] sm:inline-flex">
                      {entry.isGitRepo && <span>git</span>}
                      {entry.isGitRepo && entry.hasPackageJson && <span aria-hidden="true">·</span>}
                      {entry.hasPackageJson && (
                        <span className="inline-flex items-center gap-0.5">
                          <Package className="h-2.5 w-2.5" aria-hidden="true" />
                          pkg
                        </span>
                      )}
                    </span>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => onSelectPath(entry.path)}
                  className={`shrink-0 rounded-[var(--sx-radius-sm)] px-2 py-0.5 text-[11px] font-medium transition-colors ${
                    isSelected
                      ? 'bg-[var(--sx-accent)] text-[var(--sx-accent-ink)]'
                      : 'text-[var(--sx-text-muted)] hover:bg-[var(--sx-panel)] hover:text-[var(--sx-text-primary)]'
                  }`}
                >
                  {isSelected ? 'Selected' : 'Select'}
                </button>
              </div>
            );
          })
        )}
      </div>

      {/* Footer confirming current folder */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--sx-border-subtle)] bg-[var(--sx-panel)]/70 px-3 py-2 text-[11.5px]">
        <span className="min-w-0 truncate font-mono text-[var(--sx-text-muted)]" title={data?.currentPath || pathInput}>
          {data?.currentPath || pathInput || 'Select a folder'}
        </span>
        {data?.currentPath && (
          <Button
            variant={selectedPath === data.currentPath ? 'primary' : 'secondary'}
            size="sm"
            onClick={() => onSelectPath(data.currentPath)}
          >
            {selectedPath === data.currentPath && <Check className="h-3 w-3" aria-hidden="true" />}
            <span>{selectedPath === data.currentPath ? 'Current folder selected' : actionLabel}</span>
          </Button>
        )}
      </div>
    </div>
  );
};
