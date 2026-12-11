import React, { useEffect, useMemo, useState } from 'react';
import {
  FolderGit2,
  FolderOpen,
  FolderPlus,
  GitBranch,
  Github,
  Loader2,
  Plus,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { api, type CreateProjectPayload, type EnrichedProjectClient } from '../api/client';
import { ecosystemApi } from '../api/ecosystemClient';
import type { ProjectIconId } from '../core/types';
import { PROJECT_COLORS, PROJECT_ICONS, ProjectIcon } from './ProjectIcon';
import { DirectoryPicker } from './DirectoryPicker';
import { Button } from './ui/Controls';

type GitHubRepoSummary = Awaited<ReturnType<typeof ecosystemApi.listGitHubRepos>>['repos'][number];

type CreationTab = 'new_folder' | 'existing_folder' | 'clone_github';

interface SecondaryDraft {
  path: string;
  name: string;
  role: string;
}

interface CreateProjectModalProps {
  open: boolean;
  initialTab?: CreationTab;
  defaultProjectsDir: string;
  existingCategories?: string[];
  onClose: () => void;
  onCreated: (project: EnrichedProjectClient) => void;
  onOpenGitHubConnections?: () => void;
}

function slugifyFolderName(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
}

function joinPreviewPath(parentDir: string, folderName: string): string {
  const cleanParent = parentDir.replace(/\/+$/, '') || '/';
  const cleanFolder = folderName.replace(/^\/+/, '');
  if (!cleanFolder) return cleanParent;
  return cleanParent === '/' ? `/${cleanFolder}` : `${cleanParent}/${cleanFolder}`;
}

export const CreateProjectModal: React.FC<CreateProjectModalProps> = ({
  open,
  initialTab = 'new_folder',
  defaultProjectsDir,
  existingCategories = [],
  onClose,
  onCreated,
  onOpenGitHubConnections,
}) => {
  const [tab, setTab] = useState<CreationTab>(initialTab);

  // Shared metadata
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [category, setCategory] = useState('');
  const [icon, setIcon] = useState<ProjectIconId>('git');
  const [color, setColor] = useState('#6366f1');

  // Mode 1: Create New Folder
  const [parentDir, setParentDir] = useState(defaultProjectsDir);
  const [folderName, setFolderName] = useState('');
  const [folderNameTouched, setFolderNameTouched] = useState(false);
  const [showNewFolderPicker, setShowNewFolderPicker] = useState(false);

  // Mode 2: Open Existing Folder
  const [existingPath, setExistingPath] = useState('');

  // Mode 3: Clone Repository
  const [repoUrl, setRepoUrl] = useState('');
  const [cloneParentDir, setCloneParentDir] = useState(defaultProjectsDir);
  const [cloneFolderName, setCloneFolderName] = useState('');
  const [cloneFolderTouched, setCloneFolderTouched] = useState(false);
  const [showCloneParentPicker, setShowCloneParentPicker] = useState(false);
  const [githubIdentity, setGithubIdentity] = useState<string | null>(null);
  const [githubRepos, setGithubRepos] = useState<GitHubRepoSummary[]>([]);
  const [githubRepoQuery, setGithubRepoQuery] = useState('');
  const [loadingRepos, setLoadingRepos] = useState(false);

  // Optional secondary folders
  const [secondaryFolders, setSecondaryFolders] = useState<SecondaryDraft[]>([]);
  const [addingSecondary, setAddingSecondary] = useState(false);
  const [draftSecondaryPath, setDraftSecondaryPath] = useState('');
  const [draftSecondaryName, setDraftSecondaryName] = useState('');
  const [draftSecondaryRole, setDraftSecondaryRole] = useState('secondary');

  // Submission state
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Reset form when opened
  useEffect(() => {
    if (!open) return;
    setTab(initialTab);
    setError(null);
    setSubmitting(false);
    setName('');
    setDescription('');
    setCategory('');
    setIcon('git');
    setColor('#6366f1');
    setParentDir(defaultProjectsDir);
    setFolderName('');
    setFolderNameTouched(false);
    setShowNewFolderPicker(false);
    setExistingPath('');
    setRepoUrl('');
    setCloneParentDir(defaultProjectsDir);
    setCloneFolderName('');
    setCloneFolderTouched(false);
    setShowCloneParentPicker(false);
    setSecondaryFolders([]);
    setAddingSecondary(false);
    setDraftSecondaryPath('');
    setDraftSecondaryName('');
    setDraftSecondaryRole('secondary');
  }, [open, initialTab, defaultProjectsDir]);

  // Escape to close
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submitting) onClose();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [open, submitting, onClose]);

  // Load connected GitHub repos when Clone tab opens
  useEffect(() => {
    if (!open || tab !== 'clone_github') return;
    let active = true;
    setLoadingRepos(true);
    (async () => {
      try {
        const res = await ecosystemApi.listGitHubRepos();
        if (active) {
          setGithubIdentity(res.activeIdentity);
          setGithubRepos(res.repos);
        }
      } catch {
        if (active) {
          setGithubIdentity(null);
          setGithubRepos([]);
        }
      } finally {
        if (active) setLoadingRepos(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [open, tab]);

  // Auto-suggest folder name from project name when untouched
  useEffect(() => {
    if (!folderNameTouched) {
      setFolderName(slugifyFolderName(name));
    }
  }, [name, folderNameTouched]);

  // Auto-suggest clone folder name from repo URL when untouched
  useEffect(() => {
    if (!cloneFolderTouched) {
      const cleaned = repoUrl.trim().replace(/\.git$/i, '').replace(/\/+$/, '');
      const tail = cleaned.split('/').pop() || '';
      setCloneFolderName(slugifyFolderName(tail));
    }
  }, [repoUrl, cloneFolderTouched]);

  const filteredGithubRepos = useMemo(() => {
    const q = githubRepoQuery.trim().toLowerCase();
    if (!q) return githubRepos.slice(0, 12);
    return githubRepos
      .filter(
        (r) =>
          r.fullName.toLowerCase().includes(q) ||
          (r.description ?? '').toLowerCase().includes(q) ||
          (r.language ?? '').toLowerCase().includes(q)
      )
      .slice(0, 12);
  }, [githubRepos, githubRepoQuery]);

  const previewTargetPath = useMemo(() => {
    if (tab === 'new_folder') {
      return joinPreviewPath(parentDir || defaultProjectsDir, folderName || slugifyFolderName(name) || '<folder>');
    }
    if (tab === 'existing_folder') {
      return existingPath || 'No local directory selected yet';
    }
    return joinPreviewPath(
      cloneParentDir || defaultProjectsDir,
      cloneFolderName || '<repo-folder>'
    );
  }, [tab, parentDir, defaultProjectsDir, folderName, name, existingPath, cloneParentDir, cloneFolderName]);

  if (!open) return null;

  const handleAddSecondary = () => {
    const cleanPath = draftSecondaryPath.trim();
    if (!cleanPath) return;
    if (secondaryFolders.some((f) => f.path === cleanPath)) {
      setError('That secondary folder is already attached.');
      return;
    }
    const base = cleanPath.replace(/\/+$/, '').split('/').pop() || 'folder';
    setSecondaryFolders((prev) => [
      ...prev,
      {
        path: cleanPath,
        name: draftSecondaryName.trim() || base,
        role: draftSecondaryRole.trim() || 'secondary',
      },
    ]);
    setDraftSecondaryPath('');
    setDraftSecondaryName('');
    setDraftSecondaryRole('secondary');
    setAddingSecondary(false);
    setError(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    const trimmedName = name.trim();
    if (!trimmedName) {
      setError('Enter a project name.');
      return;
    }
    if (tab === 'existing_folder' && !existingPath.trim()) {
      setError('Select an existing local folder before creating the project.');
      return;
    }
    if (tab === 'clone_github' && !repoUrl.trim()) {
      setError('Select a GitHub repository or enter an owner/repo URL to clone.');
      return;
    }

    const payload: CreateProjectPayload = {
      mode: tab,
      name: trimmedName,
      description: description.trim(),
      icon,
      color,
      category: category.trim(),
      secondaryFolders: secondaryFolders.map((f) => ({
        name: f.name,
        path: f.path,
        role: f.role,
      })),
    };

    if (tab === 'new_folder') {
      payload.parentDir = parentDir.trim() || defaultProjectsDir;
      payload.folderName = folderName.trim() || slugifyFolderName(trimmedName);
      payload.initGit = true;
    } else if (tab === 'existing_folder') {
      payload.existingPath = existingPath.trim();
    } else {
      payload.repoUrl = repoUrl.trim();
      payload.cloneParentDir = cloneParentDir.trim() || defaultProjectsDir;
      payload.cloneFolderName = cloneFolderName.trim() || undefined;
    }

    setSubmitting(true);
    try {
      const { project } = await api.createProject(payload);
      onCreated(project);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create project.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="create-project-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-[2px]"
      onClick={(e) => {
        if (e.target === e.currentTarget && !submitting) onClose();
      }}
    >
      <div
        className="flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-[var(--sx-radius-lg)] border border-[var(--sx-border-strong)] bg-[var(--sx-panel)]"
        style={{ boxShadow: 'var(--sx-shadow-floating)' }}
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-[var(--sx-border-subtle)] px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <ProjectIcon icon={icon} color={color} size="md" />
            <div>
              <h2 id="create-project-title" className="text-[15px] font-semibold text-[var(--sx-text-primary)]">
                New Project
              </h2>
              <p className="text-[12px] text-[var(--sx-text-muted)]">
                Create a local workspace, open an existing directory, or clone from GitHub.
              </p>
            </div>
          </div>
          <Button
            variant="icon"
            size="sm"
            onClick={onClose}
            disabled={submitting}
            aria-label="Close new project dialog"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </Button>
        </div>

        {/* 3-option mode tabs */}
        <div
          role="tablist"
          aria-label="Project creation method"
          className="grid grid-cols-3 gap-1 border-b border-[var(--sx-border-subtle)] bg-[var(--sx-sidebar)] px-5 py-2.5"
        >
          {(
            [
              { id: 'new_folder', label: 'Create New Folder', icon: FolderPlus },
              { id: 'existing_folder', label: 'Open Existing Folder', icon: FolderOpen },
              { id: 'clone_github', label: 'Clone Repository', icon: Github },
            ] as const
          ).map((item) => {
            const TabIcon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => {
                  setTab(item.id);
                  setError(null);
                }}
                className={`flex items-center justify-center gap-2 rounded-[var(--sx-radius-sm)] px-3 py-2 text-[12px] font-medium transition-colors ${
                  active
                    ? 'bg-[var(--sx-panel)] text-[var(--sx-text-primary)] ring-1 ring-[var(--sx-border-strong)]'
                    : 'text-[var(--sx-text-muted)] hover:bg-[var(--sx-hover)]/60 hover:text-[var(--sx-text-primary)]'
                }`}
              >
                <TabIcon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span className="truncate">{item.label}</span>
              </button>
            );
          })}
        </div>

        {/* Form body */}
        <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
          <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-4">
            {/* Project Identity Section */}
            <div className="grid gap-3.5 sm:grid-cols-2">
              <div>
                <label htmlFor="new-proj-name" className="mb-1 block text-[12px] font-medium text-[var(--sx-text-secondary)]">
                  Project name <span className="text-[var(--sx-danger)]">*</span>
                </label>
                <input
                  id="new-proj-name"
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="e.g. ShreyX Platform, Sarathi"
                  className="h-9 w-full rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-surface)] px-3 text-[13px] text-[var(--sx-text-primary)] placeholder:text-[var(--sx-text-muted)] focus:border-[var(--sx-border-strong)] focus:outline-none"
                />
              </div>

              <div>
                <label htmlFor="new-proj-category" className="mb-1 block text-[12px] font-medium text-[var(--sx-text-secondary)]">
                  Collection / Category <span className="text-[var(--sx-text-muted)]">(optional)</span>
                </label>
                <input
                  id="new-proj-category"
                  type="text"
                  list="shreyx-project-categories"
                  value={category}
                  onChange={(e) => setCategory(e.target.value)}
                  placeholder="e.g. Core, Client, Research"
                  className="h-9 w-full rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-surface)] px-3 text-[13px] text-[var(--sx-text-primary)] placeholder:text-[var(--sx-text-muted)] focus:border-[var(--sx-border-strong)] focus:outline-none"
                />
                {existingCategories.length > 0 && (
                  <datalist id="shreyx-project-categories">
                    {existingCategories.map((c) => (
                      <option key={c} value={c} />
                    ))}
                  </datalist>
                )}
              </div>
            </div>

            <div>
              <label htmlFor="new-proj-desc" className="mb-1 block text-[12px] font-medium text-[var(--sx-text-secondary)]">
                Description <span className="text-[var(--sx-text-muted)]">(optional)</span>
              </label>
              <input
                id="new-proj-desc"
                type="text"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Short note about this workspace's architecture or scope"
                className="h-9 w-full rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-surface)] px-3 text-[13px] text-[var(--sx-text-primary)] placeholder:text-[var(--sx-text-muted)] focus:border-[var(--sx-border-strong)] focus:outline-none"
              />
            </div>

            {/* Icon & Accent Color Picker */}
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <span className="mb-1.5 block text-[11.5px] font-medium text-[var(--sx-text-muted)]">Project icon</span>
                <div className="flex flex-wrap gap-1">
                  {PROJECT_ICONS.map((entry) => {
                    const Glyph = entry.Icon;
                    const active = icon === entry.id;
                    return (
                      <button
                        key={entry.id}
                        type="button"
                        onClick={() => setIcon(entry.id)}
                        title={entry.label}
                        aria-label={`Select ${entry.label} icon`}
                        aria-pressed={active}
                        className={`flex h-7 w-7 items-center justify-center rounded-[var(--sx-radius-sm)] border transition-colors ${
                          active
                            ? 'border-[var(--sx-border-strong)] bg-[var(--sx-hover)] text-[var(--sx-text-primary)]'
                            : 'border-transparent text-[var(--sx-text-muted)] hover:bg-[var(--sx-hover)]/60 hover:text-[var(--sx-text-primary)]'
                        }`}
                      >
                        <Glyph className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    );
                  })}
                </div>
              </div>

              <div>
                <span className="mb-1.5 block text-[11.5px] font-medium text-[var(--sx-text-muted)]">Accent color</span>
                <div className="flex flex-wrap gap-1.5 pt-0.5">
                  {PROJECT_COLORS.map((swatch) => {
                    const active = color === swatch.hex;
                    return (
                      <button
                        key={swatch.hex}
                        type="button"
                        onClick={() => setColor(swatch.hex)}
                        title={swatch.name}
                        aria-label={`Select ${swatch.name} accent color`}
                        aria-pressed={active}
                        className={`h-6 w-6 rounded-full transition-transform ${
                          active ? 'scale-110 ring-2 ring-[var(--sx-text-primary)] ring-offset-2 ring-offset-[var(--sx-panel)]' : 'opacity-80 hover:opacity-100'
                        }`}
                        style={{ backgroundColor: swatch.hex }}
                      />
                    );
                  })}
                </div>
              </div>
            </div>

            {/* Mode-Specific Location Section */}
            <div className="space-y-3 border-t border-[var(--sx-border-subtle)] pt-4">
              {tab === 'new_folder' && (
                <>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div>
                      <label htmlFor="new-proj-parent" className="mb-1 block text-[12px] font-medium text-[var(--sx-text-secondary)]">
                        Parent location
                      </label>
                      <div className="flex items-center gap-1.5">
                        <input
                          id="new-proj-parent"
                          type="text"
                          value={parentDir}
                          onChange={(e) => setParentDir(e.target.value)}
                          placeholder={defaultProjectsDir}
                          className="h-9 min-w-0 flex-1 rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-surface)] px-2.5 font-mono text-[12px] text-[var(--sx-text-primary)] focus:border-[var(--sx-border-strong)] focus:outline-none"
                        />
                        <Button
                          variant="secondary"
                          size="md"
                          onClick={() => setShowNewFolderPicker((v) => !v)}
                        >
                          {showNewFolderPicker ? 'Hide' : 'Browse'}
                        </Button>
                      </div>
                    </div>

                    <div>
                      <label htmlFor="new-proj-folder" className="mb-1 block text-[12px] font-medium text-[var(--sx-text-secondary)]">
                        Folder name <span className="text-[var(--sx-text-muted)]">(independent of project name)</span>
                      </label>
                      <input
                        id="new-proj-folder"
                        type="text"
                        value={folderName}
                        onChange={(e) => {
                          setFolderName(e.target.value);
                          setFolderNameTouched(true);
                        }}
                        placeholder="my-project"
                        className="h-9 w-full rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-surface)] px-2.5 font-mono text-[12px] text-[var(--sx-text-primary)] focus:border-[var(--sx-border-strong)] focus:outline-none"
                      />
                    </div>
                  </div>

                  {showNewFolderPicker && (
                    <DirectoryPicker
                      initialPath={parentDir || defaultProjectsDir}
                      selectedPath={parentDir}
                      onSelectPath={(dir) => {
                        setParentDir(dir);
                        setShowNewFolderPicker(false);
                      }}
                      actionLabel="Use as parent directory"
                      compact
                    />
                  )}

                  <div className="flex items-start gap-2 rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-surface)] px-3 py-2 text-[12px] text-[var(--sx-text-secondary)]">
                    <GitBranch className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--sx-text-muted)]" aria-hidden="true" />
                    <span>
                      Local Git is automatically initialized on branch <span className="font-mono text-[var(--sx-text-primary)]">main</span> with no remote origin. No GitHub account or API key required.
                    </span>
                  </div>
                </>
              )}

              {tab === 'existing_folder' && (
                <div className="space-y-2.5">
                  <div>
                    <label htmlFor="existing-proj-path" className="mb-1 block text-[12px] font-medium text-[var(--sx-text-secondary)]">
                      Local directory path
                    </label>
                    <input
                      id="existing-proj-path"
                      type="text"
                      value={existingPath}
                      onChange={(e) => setExistingPath(e.target.value)}
                      placeholder="/path/to/existing/repository"
                      className="h-9 w-full rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-surface)] px-3 font-mono text-[12px] text-[var(--sx-text-primary)] focus:border-[var(--sx-border-strong)] focus:outline-none"
                    />
                    <p className="mt-1 text-[11.5px] text-[var(--sx-text-muted)]">
                      Opens in place without moving or altering files. Existing Git branches, remotes, and changes are preserved untouched; non-Git folders are automatically initialized locally on <span className="font-mono">main</span>.
                    </p>
                  </div>

                  <DirectoryPicker
                    initialPath={existingPath || defaultProjectsDir}
                    selectedPath={existingPath}
                    onSelectPath={(dir) => {
                      setExistingPath(dir);
                      if (!name.trim()) {
                        const base = dir.replace(/\/+$/, '').split('/').pop() || '';
                        if (base) setName(base);
                      }
                    }}
                    actionLabel="Open this folder"
                  />
                </div>
              )}

              {tab === 'clone_github' && (
                <div className="space-y-3">
                  <div>
                    <label htmlFor="clone-repo-url" className="mb-1 block text-[12px] font-medium text-[var(--sx-text-secondary)]">
                      GitHub repository URL or <span className="font-mono">owner/repo</span>
                    </label>
                    <input
                      id="clone-repo-url"
                      type="text"
                      value={repoUrl}
                      onChange={(e) => setRepoUrl(e.target.value)}
                      placeholder="owner/repository or https://github.com/owner/repository"
                      className="h-9 w-full rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-surface)] px-3 font-mono text-[12px] text-[var(--sx-text-primary)] focus:border-[var(--sx-border-strong)] focus:outline-none"
                    />
                  </div>

                  {/* Connected GitHub Repositories Picker */}
                  <div className="rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-surface)]">
                    <div className="flex items-center justify-between gap-2 border-b border-[var(--sx-border-subtle)] px-3 py-2">
                      <span className="flex items-center gap-1.5 text-[11.5px] font-medium text-[var(--sx-text-secondary)]">
                        <Github className="h-3.5 w-3.5 text-[var(--sx-text-muted)]" aria-hidden="true" />
                        {githubIdentity ? `Connected as @${githubIdentity}` : 'Connected GitHub repositories'}
                      </span>
                      {!githubIdentity && onOpenGitHubConnections && (
                        <button
                          type="button"
                          onClick={() => {
                            onClose();
                            onOpenGitHubConnections();
                          }}
                          className="text-[11.5px] font-medium text-[var(--sx-accent)] hover:underline"
                        >
                          Connect GitHub
                        </button>
                      )}
                    </div>

                    {loadingRepos ? (
                      <div className="flex items-center justify-center gap-2 py-6 text-[12px] text-[var(--sx-text-muted)]">
                        <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                        <span>Loading GitHub repositories...</span>
                      </div>
                    ) : githubRepos.length > 0 ? (
                      <>
                        <div className="flex items-center gap-2 border-b border-[var(--sx-border-subtle)] px-3 py-1.5">
                          <Search className="h-3.5 w-3.5 text-[var(--sx-text-muted)]" aria-hidden="true" />
                          <label htmlFor="github-repo-search" className="sr-only">
                            Filter GitHub repositories
                          </label>
                          <input
                            id="github-repo-search"
                            type="text"
                            value={githubRepoQuery}
                            onChange={(e) => setGithubRepoQuery(e.target.value)}
                            placeholder="Filter your repositories..."
                            className="w-full bg-transparent text-[12px] text-[var(--sx-text-primary)] placeholder:text-[var(--sx-text-muted)] focus:outline-none"
                          />
                        </div>
                        <div className="max-h-36 divide-y divide-[var(--sx-border-subtle)]/60 overflow-y-auto">
                          {filteredGithubRepos.map((repo) => {
                            const selected = repoUrl === repo.fullName || repoUrl === repo.cloneUrl;
                            return (
                              <button
                                key={repo.id}
                                type="button"
                                onClick={() => {
                                  setRepoUrl(repo.fullName);
                                  if (!name.trim()) setName(repo.name);
                                  if (!description.trim() && repo.description) setDescription(repo.description);
                                }}
                                className={`flex w-full items-center justify-between gap-3 px-3 py-2 text-left text-[12px] transition-colors ${
                                  selected ? 'bg-[var(--sx-hover)]' : 'hover:bg-[var(--sx-hover)]/60'
                                }`}
                              >
                                <div className="min-w-0">
                                  <div className="truncate font-medium text-[var(--sx-text-primary)]">
                                    {repo.fullName}
                                  </div>
                                  {repo.description && (
                                    <div className="truncate text-[11px] text-[var(--sx-text-muted)]">
                                      {repo.description}
                                    </div>
                                  )}
                                </div>
                                <span className="shrink-0 font-mono text-[10.5px] text-[var(--sx-text-muted)]">
                                  {repo.private ? 'private' : 'public'} · {repo.defaultBranch}
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      </>
                    ) : (
                      <div className="px-3 py-4 text-[12px] text-[var(--sx-text-muted)]">
                        {githubIdentity
                          ? 'No repositories returned. You can still enter any GitHub URL above.'
                          : 'Public GitHub repositories can be cloned directly via URL. Connect GitHub to browse and clone private repositories.'}
                      </div>
                    )}
                  </div>

                  <div className="grid gap-3 sm:grid-cols-2">
                    <div>
                      <label htmlFor="clone-parent-dir" className="mb-1 block text-[12px] font-medium text-[var(--sx-text-secondary)]">
                        Clone into directory
                      </label>
                      <div className="flex items-center gap-1.5">
                        <input
                          id="clone-parent-dir"
                          type="text"
                          value={cloneParentDir}
                          onChange={(e) => setCloneParentDir(e.target.value)}
                          className="h-9 min-w-0 flex-1 rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-surface)] px-2.5 font-mono text-[12px] text-[var(--sx-text-primary)] focus:border-[var(--sx-border-strong)] focus:outline-none"
                        />
                        <Button
                          variant="secondary"
                          size="md"
                          onClick={() => setShowCloneParentPicker((v) => !v)}
                        >
                          {showCloneParentPicker ? 'Hide' : 'Browse'}
                        </Button>
                      </div>
                    </div>

                    <div>
                      <label htmlFor="clone-folder-name" className="mb-1 block text-[12px] font-medium text-[var(--sx-text-secondary)]">
                        Local folder name
                      </label>
                      <input
                        id="clone-folder-name"
                        type="text"
                        value={cloneFolderName}
                        onChange={(e) => {
                          setCloneFolderName(e.target.value);
                          setCloneFolderTouched(true);
                        }}
                        placeholder="repository-name"
                        className="h-9 w-full rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-surface)] px-2.5 font-mono text-[12px] text-[var(--sx-text-primary)] focus:border-[var(--sx-border-strong)] focus:outline-none"
                      />
                    </div>
                  </div>

                  {showCloneParentPicker && (
                    <DirectoryPicker
                      initialPath={cloneParentDir || defaultProjectsDir}
                      selectedPath={cloneParentDir}
                      onSelectPath={(dir) => {
                        setCloneParentDir(dir);
                        setShowCloneParentPicker(false);
                      }}
                      actionLabel="Clone into this folder"
                      compact
                    />
                  )}
                </div>
              )}
            </div>

            {/* Optional Multi-Folder Attachment */}
            <div className="space-y-2 border-t border-[var(--sx-border-subtle)] pt-4">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <span className="text-[12px] font-medium text-[var(--sx-text-secondary)]">
                    Additional source folders
                  </span>
                  <span className="ml-2 text-[11px] text-[var(--sx-text-muted)]">
                    Optional multi-folder workspace (e.g. Frontend, Backend, Docs)
                  </span>
                </div>
                <Button
                  variant="tertiary"
                  size="sm"
                  onClick={() => setAddingSecondary((v) => !v)}
                >
                  <Plus className="h-3 w-3" aria-hidden="true" />
                  <span>Add folder</span>
                </Button>
              </div>

              {secondaryFolders.length > 0 && (
                <div className="divide-y divide-[var(--sx-border-subtle)] rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-surface)]">
                  {secondaryFolders.map((folder, idx) => (
                    <div key={`${folder.path}-${idx}`} className="flex items-center justify-between gap-2 px-3 py-2 text-[12px]">
                      <div className="min-w-0">
                        <span className="font-medium text-[var(--sx-text-primary)]">@{folder.name}</span>
                        <span className="mx-1.5 text-[var(--sx-text-muted)]">·</span>
                        <span className="font-mono text-[11px] text-[var(--sx-text-muted)]">{folder.path}</span>
                      </div>
                      <Button
                        variant="icon"
                        size="sm"
                        onClick={() => setSecondaryFolders((prev) => prev.filter((_, i) => i !== idx))}
                        aria-label={`Remove secondary folder ${folder.name}`}
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      </Button>
                    </div>
                  ))}
                </div>
              )}

              {addingSecondary && (
                <div className="space-y-2.5 rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-surface)] p-3">
                  <div className="grid gap-2 sm:grid-cols-2">
                    <div>
                      <label htmlFor="sec-folder-name" className="mb-1 block text-[11.5px] text-[var(--sx-text-muted)]">
                        Folder label
                      </label>
                      <input
                        id="sec-folder-name"
                        type="text"
                        value={draftSecondaryName}
                        onChange={(e) => setDraftSecondaryName(e.target.value)}
                        placeholder="e.g. Backend"
                        className="h-8 w-full rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] px-2.5 text-[12px] text-[var(--sx-text-primary)] focus:outline-none"
                      />
                    </div>
                    <div>
                      <label htmlFor="sec-folder-role" className="mb-1 block text-[11.5px] text-[var(--sx-text-muted)]">
                        Role
                      </label>
                      <select
                        id="sec-folder-role"
                        value={draftSecondaryRole}
                        onChange={(e) => setDraftSecondaryRole(e.target.value)}
                        className="h-8 w-full rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] px-2 text-[12px] text-[var(--sx-text-primary)] focus:outline-none"
                      >
                        <option value="secondary">Secondary</option>
                        <option value="frontend">Frontend</option>
                        <option value="backend">Backend</option>
                        <option value="docs">Documentation</option>
                        <option value="shared">Shared</option>
                      </select>
                    </div>
                  </div>
                  <DirectoryPicker
                    initialPath={defaultProjectsDir}
                    selectedPath={draftSecondaryPath}
                    onSelectPath={(dir) => {
                      setDraftSecondaryPath(dir);
                      if (!draftSecondaryName.trim()) {
                        setDraftSecondaryName(dir.replace(/\/+$/, '').split('/').pop() || '');
                      }
                    }}
                    actionLabel="Choose folder"
                    compact
                  />
                  <div className="flex justify-end gap-2">
                    <Button variant="tertiary" size="sm" onClick={() => setAddingSecondary(false)}>
                      Cancel
                    </Button>
                    <Button variant="secondary" size="sm" disabled={!draftSecondaryPath} onClick={handleAddSecondary}>
                      Attach folder
                    </Button>
                  </div>
                </div>
              )}
            </div>

            {/* Selected Folder Path Preview */}
            <div className="rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-sidebar)] px-3.5 py-2.5">
              <div className="flex items-center gap-2 text-[11px] font-medium text-[var(--sx-text-muted)]">
                <FolderGit2 className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Primary workspace location</span>
                {(tab === 'new_folder' || tab === 'existing_folder') && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="inline-flex items-center gap-1">
                      <GitBranch className="h-3 w-3" aria-hidden="true" />
                      local git (auto)
                    </span>
                  </>
                )}
              </div>
              <div className="mt-1 break-all font-mono text-[12px] text-[var(--sx-text-primary)]">
                {previewTargetPath}
              </div>
              {secondaryFolders.length > 0 && (
                <div className="mt-1 text-[11px] text-[var(--sx-text-muted)]">
                  + {secondaryFolders.length} additional source folder{secondaryFolders.length === 1 ? '' : 's'}
                </div>
              )}
            </div>

            {error && (
              <div
                role="alert"
                className="rounded-[var(--sx-radius-sm)] border border-[var(--sx-danger)]/40 bg-[var(--sx-danger)]/10 px-3 py-2 text-[12px] text-[var(--sx-danger)]"
              >
                {error}
              </div>
            )}
          </div>

          {/* Footer actions */}
          <div className="flex items-center justify-end gap-2 border-t border-[var(--sx-border-subtle)] bg-[var(--sx-sidebar)] px-5 py-3">
            <Button variant="tertiary" size="md" onClick={onClose} disabled={submitting}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" size="md" disabled={submitting}>
              {submitting && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
              <span>
                {submitting
                  ? tab === 'clone_github'
                    ? 'Cloning repository...'
                    : 'Creating project...'
                  : tab === 'new_folder'
                  ? 'Create Project'
                  : tab === 'existing_folder'
                  ? 'Open Project'
                  : 'Clone & Create Project'}
              </span>
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
};
