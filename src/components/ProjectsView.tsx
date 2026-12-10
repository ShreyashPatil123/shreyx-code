import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Folder,
  FolderOpen,
  GitBranch,
  History,
  Loader2,
  MoreHorizontal,
  Pencil,
  Pin,
  Plus,
  Search,
  Settings,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import { api, type EnrichedProjectClient } from '../api/client';
import { ProjectIcon } from './ProjectIcon';
import { DirectoryPicker } from './DirectoryPicker';
import { ActionMenu, Button } from './ui/Controls';

type ProjectSortKey = 'recent' | 'name' | 'sessions' | 'created';
type ProjectFilterKey = 'all' | 'pinned' | 'favorites';

interface ProjectsViewProps {
  projects: EnrichedProjectClient[];
  activeProjectId: string;
  defaultProjectsDir: string;
  onSelectProject: (projectId: string) => void;
  onOpenProjectWorkspace: (projectId: string) => void;
  onCreateNewProject: () => void;
  onOpenProjectSettings: (project: EnrichedProjectClient) => void;
  onCheckpoint: (projectId: string) => void;
  onRefresh: () => Promise<void>;
  onDefaultProjectsDirChanged: (nextDir: string) => void;
  onNotify: (msg: string, tone?: 'info' | 'error' | 'success') => void;
}

function formatRelativeTime(iso: string | null | undefined): string {
  if (!iso) return 'Never';
  const diffMs = Date.now() - new Date(iso).getTime();
  if (!Number.isFinite(diffMs) || diffMs < 0) return 'Just now';
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 1) return 'Just now';
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d ago`;
  return new Date(iso).toLocaleDateString();
}

export const ProjectsView: React.FC<ProjectsViewProps> = ({
  projects,
  activeProjectId,
  defaultProjectsDir,
  onSelectProject,
  onOpenProjectWorkspace,
  onCreateNewProject,
  onOpenProjectSettings,
  onCheckpoint,
  onRefresh,
  onDefaultProjectsDirChanged,
  onNotify,
}) => {
  const [search, setSearch] = useState('');
  const [sortBy, setSortBy] = useState<ProjectSortKey>('recent');
  const [filterBy, setFilterBy] = useState<ProjectFilterKey>('all');
  const [categoryFilter, setCategoryFilter] = useState<string>('all');

  // Default directory editor
  const [editingDefaultDir, setEditingDefaultDir] = useState(false);
  const [draftDefaultDir, setDraftDefaultDir] = useState(defaultProjectsDir);
  const [savingDefaultDir, setSavingDefaultDir] = useState(false);

  // Inline rename state
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [savingRename, setSavingRename] = useState(false);

  // Remove / Delete confirmation modal
  const [deleteTarget, setDeleteTarget] = useState<{
    project: EnrichedProjectClient;
    deleteFiles: boolean;
  } | null>(null);
  const [confirmDeleteText, setConfirmDeleteText] = useState('');
  const [deleting, setDeleting] = useState(false);

  const categories = useMemo(() => {
    const set = new Set<string>();
    for (const p of projects) {
      if (p.category && p.category.trim()) set.add(p.category.trim());
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [projects]);

  const filteredProjects = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = projects.filter((p) => {
      if (filterBy === 'pinned' && !p.pinned) return false;
      if (filterBy === 'favorites' && !p.favorite) return false;
      if (categoryFilter !== 'all' && (p.category || '').trim() !== categoryFilter) return false;
      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q) ||
        p.rootPath.toLowerCase().includes(q) ||
        (p.description || '').toLowerCase().includes(q) ||
        (p.category || '').toLowerCase().includes(q) ||
        (p.git?.branch || '').toLowerCase().includes(q)
      );
    });

    const sorted = [...list];
    sorted.sort((a, b) => {
      // Pinned projects always float to top when sorting by recent
      if (sortBy === 'recent') {
        if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
        return new Date(b.lastOpenedAt || b.updatedAt).getTime() - new Date(a.lastOpenedAt || a.updatedAt).getTime();
      }
      if (sortBy === 'name') {
        return a.name.localeCompare(b.name);
      }
      if (sortBy === 'sessions') {
        return b.sessionCount - a.sessionCount || a.name.localeCompare(b.name);
      }
      return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
    });
    return sorted;
  }, [projects, search, sortBy, filterBy, categoryFilter]);

  const handleTogglePin = async (project: EnrichedProjectClient) => {
    try {
      await api.updateProject(project.id, { pinned: !project.pinned });
      await onRefresh();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to update pin state.', 'error');
    }
  };

  const handleToggleFavorite = async (project: EnrichedProjectClient) => {
    try {
      await api.updateProject(project.id, { favorite: !project.favorite });
      await onRefresh();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to update favorite state.', 'error');
    }
  };

  const handleCommitRename = async (project: EnrichedProjectClient) => {
    const trimmed = renameValue.trim();
    if (!trimmed || trimmed === project.name) {
      setRenamingId(null);
      return;
    }
    setSavingRename(true);
    try {
      await api.updateProject(project.id, { name: trimmed });
      setRenamingId(null);
      await onRefresh();
      onNotify(`Renamed project to ${trimmed}.`, 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to rename project.', 'error');
    } finally {
      setSavingRename(false);
    }
  };

  const handleSaveDefaultDir = async () => {
    if (!draftDefaultDir.trim()) return;
    setSavingDefaultDir(true);
    try {
      const res = await api.setDefaultProjectsDir(draftDefaultDir.trim());
      onDefaultProjectsDirChanged(res.defaultProjectsDir);
      setEditingDefaultDir(false);
      onNotify(`Default projects directory set to ${res.defaultProjectsDir}.`, 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to update default directory.', 'error');
    } finally {
      setSavingDefaultDir(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      const res = await api.deleteProject(deleteTarget.project.id, {
        deleteFiles: deleteTarget.deleteFiles,
        confirmName: deleteTarget.deleteFiles ? confirmDeleteText.trim() : undefined,
      });
      setDeleteTarget(null);
      setConfirmDeleteText('');
      await onRefresh();
      onNotify(res.message, 'info');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to remove project.', 'error');
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="h-full overflow-y-auto px-5 py-6 sm:px-8">
      <div className="mx-auto max-w-5xl space-y-5">
        {/* Top Page Header */}
        <header className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <h1 className="text-[22px] font-semibold tracking-tight text-[var(--sx-text-primary)]">Projects</h1>
            <p className="mt-1 text-[13px] text-[var(--sx-text-secondary)]">
              Create, open, and manage independent local repositories and multi-folder workspaces.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="secondary"
              size="md"
              onClick={() => {
                setDraftDefaultDir(defaultProjectsDir);
                setEditingDefaultDir((v) => !v);
              }}
            >
              <Folder className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Default folder</span>
            </Button>
            <Button variant="primary" size="md" onClick={onCreateNewProject}>
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              <span>New Project</span>
            </Button>
          </div>
        </header>

        {/* Configurable Default Projects Directory Panel (progressive disclosure) */}
        {editingDefaultDir && (
          <section className="space-y-3 rounded-[var(--sx-radius-md)] border border-[var(--sx-border-strong)] bg-[var(--sx-panel)] p-4">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h2 className="text-[13px] font-medium text-[var(--sx-text-primary)]">Default projects directory</h2>
                <p className="text-[11.5px] text-[var(--sx-text-muted)]">
                  Suggested location when creating or cloning new projects. Individual projects can live anywhere on disk.
                </p>
              </div>
              <Button variant="icon" size="sm" onClick={() => setEditingDefaultDir(false)} aria-label="Close default directory editor">
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </Button>
            </div>
            <DirectoryPicker
              initialPath={draftDefaultDir || defaultProjectsDir}
              selectedPath={draftDefaultDir}
              onSelectPath={setDraftDefaultDir}
              actionLabel="Use as default projects directory"
              compact
            />
            <div className="flex items-center justify-end gap-2">
              <Button variant="tertiary" size="sm" onClick={() => setEditingDefaultDir(false)}>
                Cancel
              </Button>
              <Button
                variant="primary"
                size="sm"
                disabled={!draftDefaultDir.trim() || savingDefaultDir}
                onClick={() => void handleSaveDefaultDir()}
              >
                {savingDefaultDir && <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />}
                <span>Save default directory</span>
              </Button>
            </div>
          </section>
        )}

        {/* Search, Filter & Sort Toolbar */}
        <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
          <div className="relative flex-1 sm:max-w-sm">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--sx-text-muted)]"
              aria-hidden="true"
            />
            <label htmlFor="projects-search-input" className="sr-only">
              Search projects
            </label>
            <input
              id="projects-search-input"
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search projects, paths, branches, or collections..."
              className="h-8 w-full rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] pl-8 pr-3 text-[12.5px] text-[var(--sx-text-primary)] placeholder:text-[var(--sx-text-muted)] focus:border-[var(--sx-border-strong)] focus:outline-none"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Segmented Filter */}
            <div className="inline-flex rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] p-0.5 text-[11.5px]">
              {(
                [
                  { id: 'all', label: `All (${projects.length})` },
                  { id: 'pinned', label: 'Pinned' },
                  { id: 'favorites', label: 'Favorites' },
                ] as const
              ).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setFilterBy(item.id)}
                  className={`rounded-[4px] px-2.5 py-1 font-medium transition-colors ${
                    filterBy === item.id
                      ? 'bg-[var(--sx-hover)] text-[var(--sx-text-primary)]'
                      : 'text-[var(--sx-text-muted)] hover:text-[var(--sx-text-primary)]'
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>

            {categories.length > 0 && (
              <select
                aria-label="Filter by collection"
                value={categoryFilter}
                onChange={(e) => setCategoryFilter(e.target.value)}
                className="h-8 rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] px-2.5 text-[12px] text-[var(--sx-text-secondary)] focus:outline-none"
              >
                <option value="all">All collections</option>
                {categories.map((cat) => (
                  <option key={cat} value={cat}>
                    {cat}
                  </option>
                ))}
              </select>
            )}

            <select
              aria-label="Sort projects"
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as ProjectSortKey)}
              className="h-8 rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] px-2.5 text-[12px] text-[var(--sx-text-secondary)] focus:outline-none"
            >
              <option value="recent">Recently opened</option>
              <option value="name">Name (A–Z)</option>
              <option value="sessions">Most sessions</option>
              <option value="created">Newest created</option>
            </select>
          </div>
        </div>

        {/* Projects List (Single-elevation bordered surface) */}
        {filteredProjects.length === 0 ? (
          <div className="rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] px-6 py-12 text-center">
            <p className="text-[14px] font-medium text-[var(--sx-text-primary)]">
              {projects.length === 0 ? 'No projects registered yet' : 'No projects match your filters'}
            </p>
            <p className="mt-1 text-[12.5px] text-[var(--sx-text-muted)]">
              {projects.length === 0
                ? 'Create a new local workspace, open an existing folder, or clone a GitHub repository.'
                : 'Adjust your search query or filter selection.'}
            </p>
            {projects.length === 0 && (
              <div className="mt-4">
                <Button variant="primary" size="md" onClick={onCreateNewProject}>
                  <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>New Project</span>
                </Button>
              </div>
            )}
          </div>
        ) : (
          <div className="divide-y divide-[var(--sx-border-subtle)] overflow-hidden rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)]">
            {filteredProjects.map((proj) => {
              const isActive = proj.id === activeProjectId;
              const isRenaming = renamingId === proj.id;
              const dirtyCount =
                (proj.git?.modified?.length ?? 0) +
                (proj.git?.untracked?.length ?? 0) +
                (proj.git?.staged?.length ?? 0);
              const folderCount = 1 + (proj.secondaryFolders?.length ?? 0);

              return (
                <article
                  key={proj.id}
                  className={`flex flex-col gap-3 px-4 py-3.5 transition-colors sm:flex-row sm:items-center sm:justify-between ${
                    isActive ? 'bg-[var(--sx-hover)]/35' : 'hover:bg-[var(--sx-hover)]/25'
                  }`}
                >
                  {/* Left: Icon, Name, Path, Inline Metadata */}
                  <div className="flex min-w-0 flex-1 items-start gap-3">
                    <ProjectIcon icon={proj.icon} color={proj.color} size="md" className="mt-0.5" />

                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        {isRenaming ? (
                          <form
                            onSubmit={(e) => {
                              e.preventDefault();
                              void handleCommitRename(proj);
                            }}
                            className="flex items-center gap-1.5"
                          >
                            <label htmlFor={`rename-proj-${proj.id}`} className="sr-only">
                              New project name
                            </label>
                            <input
                              id={`rename-proj-${proj.id}`}
                              type="text"
                              autoFocus
                              value={renameValue}
                              onChange={(e) => setRenameValue(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === 'Escape') setRenamingId(null);
                              }}
                              className="h-7 rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-strong)] bg-[var(--sx-surface)] px-2 text-[13px] font-medium text-[var(--sx-text-primary)] focus:outline-none"
                            />
                            <Button type="submit" variant="primary" size="sm" disabled={savingRename}>
                              <Check className="h-3 w-3" aria-hidden="true" />
                            </Button>
                            <Button variant="icon" size="sm" onClick={() => setRenamingId(null)} aria-label="Cancel rename">
                              <X className="h-3 w-3" aria-hidden="true" />
                            </Button>
                          </form>
                        ) : (
                          <button
                            type="button"
                            onClick={() => onOpenProjectWorkspace(proj.id)}
                            className="truncate text-left text-[14px] font-semibold text-[var(--sx-text-primary)] hover:underline"
                          >
                            {proj.name}
                          </button>
                        )}

                        {isActive && (
                          <span className="font-mono text-[10.5px] font-medium text-[var(--sx-accent)]">Active</span>
                        )}
                        {proj.category && (
                          <span className="text-[11.5px] text-[var(--sx-text-muted)]">· {proj.category}</span>
                        )}
                        {!proj.exists && (
                          <span className="text-[11px] font-medium text-[var(--sx-danger)]">· Folder missing</span>
                        )}
                      </div>

                      {proj.description && (
                        <p className="mt-0.5 truncate text-[12px] text-[var(--sx-text-secondary)]">{proj.description}</p>
                      )}

                      <div className="mt-1 truncate font-mono text-[11.5px] text-[var(--sx-text-muted)]" title={proj.rootPath}>
                        {proj.rootPath}
                        {folderCount > 1 && (
                          <span className="ml-2 text-[var(--sx-text-secondary)]">
                            (+{folderCount - 1} linked {folderCount - 1 === 1 ? 'folder' : 'folders'})
                          </span>
                        )}
                      </div>

                      {/* Zero-pill inline metadata strip */}
                      <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11.5px] text-[var(--sx-text-muted)] tabular-nums">
                        <span className="inline-flex items-center gap-1 font-mono">
                          <GitBranch className="h-3 w-3" aria-hidden="true" />
                          {proj.git?.isGitRepo ? (
                            <>
                              <span className="text-[var(--sx-text-secondary)]">{proj.git.branch}</span>
                              {dirtyCount > 0 ? (
                                <span className="text-[var(--sx-warning)]">({dirtyCount} modified)</span>
                              ) : (
                                <span>clean</span>
                              )}
                            </>
                          ) : (
                            <span>no git</span>
                          )}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>
                          {proj.sessionCount} {proj.sessionCount === 1 ? 'session' : 'sessions'}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>Opened {formatRelativeTime(proj.lastOpenedAt)}</span>
                        {proj.git?.lastCommit?.subject && (
                          <>
                            <span aria-hidden="true" className="hidden md:inline">
                              ·
                            </span>
                            <span className="hidden max-w-[240px] truncate md:inline" title={proj.git.lastCommit.subject}>
                              {proj.git.lastCommit.subject}
                            </span>
                          </>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Right: Actions */}
                  <div className="flex shrink-0 items-center gap-1">
                    <Button
                      variant="icon"
                      size="sm"
                      onClick={() => void handleTogglePin(proj)}
                      title={proj.pinned ? 'Unpin project' : 'Pin project'}
                      aria-label={proj.pinned ? `Unpin ${proj.name}` : `Pin ${proj.name}`}
                      className={proj.pinned ? 'text-[var(--sx-accent)]' : ''}
                    >
                      <Pin className="h-3.5 w-3.5" aria-hidden="true" />
                    </Button>
                    <Button
                      variant="icon"
                      size="sm"
                      onClick={() => void handleToggleFavorite(proj)}
                      title={proj.favorite ? 'Remove from favorites' : 'Add to favorites'}
                      aria-label={proj.favorite ? `Unfavorite ${proj.name}` : `Favorite ${proj.name}`}
                      className={proj.favorite ? 'text-[var(--sx-warning)]' : ''}
                    >
                      <Star className={`h-3.5 w-3.5 ${proj.favorite ? 'fill-current' : ''}`} aria-hidden="true" />
                    </Button>
                    <Button
                      variant={isActive ? 'secondary' : 'primary'}
                      size="sm"
                      onClick={() => onOpenProjectWorkspace(proj.id)}
                    >
                      <FolderOpen className="h-3 w-3" aria-hidden="true" />
                      <span>{isActive ? 'New session' : 'Open'}</span>
                    </Button>

                    <ActionMenu
                      align="right"
                      widthClassName="w-52"
                      triggerLabel={`Actions for ${proj.name}`}
                      triggerClassName="inline-flex h-7 w-7 items-center justify-center rounded-[var(--sx-radius-sm)] text-[var(--sx-text-muted)] transition-colors hover:bg-[var(--sx-hover)] hover:text-[var(--sx-text-primary)]"
                      trigger={<MoreHorizontal className="h-4 w-4" aria-hidden="true" />}
                      sections={[
                        {
                          id: 'proj-manage',
                          items: [
                            {
                              id: 'switch',
                              label: 'Switch active project',
                              icon: FolderOpen,
                              onSelect: () => onSelectProject(proj.id),
                            },
                            {
                              id: 'settings',
                              label: 'Project settings',
                              icon: Settings,
                              onSelect: () => onOpenProjectSettings(proj),
                            },
                            {
                              id: 'rename',
                              label: 'Rename project',
                              icon: Pencil,
                              onSelect: () => {
                                setRenamingId(proj.id);
                                setRenameValue(proj.name);
                              },
                            },
                            {
                              id: 'checkpoint',
                              label: 'Create Git checkpoint',
                              icon: History,
                              disabled: !proj.git?.isGitRepo,
                              onSelect: () => onCheckpoint(proj.id),
                            },
                          ],
                        },
                        {
                          id: 'proj-remove',
                          items: [
                            {
                              id: 'remove-only',
                              label: 'Remove from ShreyX',
                              description: 'Keeps files on disk',
                              icon: X,
                              onSelect: () => {
                                setConfirmDeleteText('');
                                setDeleteTarget({ project: proj, deleteFiles: false });
                              },
                            },
                            {
                              id: 'delete-disk',
                              label: 'Delete project folder',
                              description: 'Permanently removes files',
                              icon: Trash2,
                              danger: true,
                              onSelect: () => {
                                setConfirmDeleteText('');
                                setDeleteTarget({ project: proj, deleteFiles: true });
                              },
                            },
                          ],
                        },
                      ]}
                    />
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </div>

      {/* Explicit Remove / Delete Confirmation Modal */}
      {deleteTarget && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="delete-project-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-[2px]"
          onClick={(e) => {
            if (e.target === e.currentTarget && !deleting) setDeleteTarget(null);
          }}
        >
          <div
            className="w-full max-w-md rounded-[var(--sx-radius-lg)] border border-[var(--sx-border-strong)] bg-[var(--sx-panel)] p-5"
            style={{ boxShadow: 'var(--sx-shadow-floating)' }}
          >
            <div className="flex items-start gap-3">
              <AlertTriangle
                className={`mt-0.5 h-5 w-5 shrink-0 ${
                  deleteTarget.deleteFiles ? 'text-[var(--sx-danger)]' : 'text-[var(--sx-warning)]'
                }`}
                aria-hidden="true"
              />
              <div className="min-w-0">
                <h2 id="delete-project-title" className="text-[15px] font-semibold text-[var(--sx-text-primary)]">
                  {deleteTarget.deleteFiles ? 'Delete project folder permanently?' : 'Remove project from ShreyX?'}
                </h2>
                <p className="mt-1.5 text-[12.5px] leading-relaxed text-[var(--sx-text-secondary)]">
                  {deleteTarget.deleteFiles
                    ? `This will unregister "${deleteTarget.project.name}", remove its ShreyX sessions, and permanently delete the folder at:`
                    : `This removes "${deleteTarget.project.name}" and its ShreyX session records. Your files on disk will NOT be touched:`}
                </p>
                <div className="mt-2 break-all rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-surface)] px-2.5 py-1.5 font-mono text-[11.5px] text-[var(--sx-text-primary)]">
                  {deleteTarget.project.rootPath}
                </div>
              </div>
            </div>

            {deleteTarget.deleteFiles && (
              <div className="mt-4">
                <label
                  htmlFor="confirm-delete-project-name"
                  className="mb-1 block text-[12px] text-[var(--sx-text-secondary)]"
                >
                  Type <span className="font-mono font-semibold text-[var(--sx-text-primary)]">{deleteTarget.project.name}</span> to confirm permanent deletion:
                </label>
                <input
                  id="confirm-delete-project-name"
                  type="text"
                  value={confirmDeleteText}
                  onChange={(e) => setConfirmDeleteText(e.target.value)}
                  placeholder={deleteTarget.project.name}
                  className="h-9 w-full rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-surface)] px-3 text-[13px] text-[var(--sx-text-primary)] focus:border-[var(--sx-danger)] focus:outline-none"
                />
              </div>
            )}

            <div className="mt-5 flex justify-end gap-2">
              <Button variant="tertiary" size="md" onClick={() => setDeleteTarget(null)} disabled={deleting}>
                Cancel
              </Button>
              <Button
                variant={deleteTarget.deleteFiles ? 'danger' : 'primary'}
                size="md"
                disabled={
                  deleting ||
                  (deleteTarget.deleteFiles && confirmDeleteText.trim() !== deleteTarget.project.name)
                }
                onClick={() => void handleConfirmDelete()}
              >
                {deleting && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
                <span>{deleteTarget.deleteFiles ? 'Delete folder' : 'Remove from ShreyX'}</span>
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
