import React, { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  FolderGit2,
  GitBranch,
  History,
  MoreHorizontal,
  Plus,
  RefreshCw,
  TerminalSquare,
  X,
} from 'lucide-react';
import { api, type WorkspaceGitResponse } from '../api/client';
import type { ProjectRecord } from '../core/types';
import { ActionMenu, Button } from './ui/Controls';

interface RepositoriesViewProps {
  projects: ProjectRecord[];
  activeProjectId: string;
  onSelectProject: (projectId: string) => void;
  onOpenSessions: () => void;
  onRefresh: () => Promise<void>;
  onCheckpoint: (projectId: string) => Promise<void>;
  onNotify: (msg: string, tone?: 'info' | 'error' | 'success') => void;
}

export const RepositoriesView: React.FC<RepositoriesViewProps> = ({
  projects,
  activeProjectId,
  onSelectProject,
  onOpenSessions,
  onRefresh,
  onCheckpoint,
  onNotify,
}) => {
  const [gitMap, setGitMap] = useState<Record<string, WorkspaceGitResponse | null>>({});
  const [loadingGit, setLoadingGit] = useState(false);

  const [showAddForm, setShowAddForm] = useState(false);
  const [repoName, setRepoName] = useState('');
  const [repoPath, setRepoPath] = useState('');
  const [repoDesc, setRepoDesc] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const loadGitStatus = useCallback(async () => {
    if (projects.length === 0) return;
    setLoadingGit(true);
    try {
      const entries = await Promise.all(
        projects.map(async (p) => {
          try {
            const g = await api.getWorkspaceGit(p.id);
            return [p.id, g] as const;
          } catch {
            return [p.id, null] as const;
          }
        })
      );
      const next: Record<string, WorkspaceGitResponse | null> = {};
      for (const [id, info] of entries) next[id] = info;
      setGitMap(next);
    } finally {
      setLoadingGit(false);
    }
  }, [projects]);

  useEffect(() => {
    void loadGitStatus();
  }, [loadGitStatus]);

  const handleCreateProject = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!repoName.trim() || !repoPath.trim()) return;
    setSubmitting(true);
    try {
      const { project } = await api.createProject({
        name: repoName.trim(),
        rootPath: repoPath.trim(),
        description: repoDesc.trim() || 'Local repository workspace',
      });
      setRepoName('');
      setRepoPath('');
      setRepoDesc('');
      setShowAddForm(false);
      await onRefresh();
      onSelectProject(project.id);
      onNotify(`Connected repository ${project.name}.`, 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to register repository.', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const activeProject = projects.find((p) => p.id === activeProjectId) ?? projects[0] ?? null;
  const activeGit = activeProject ? gitMap[activeProject.id] : null;

  return (
    <div className="h-full overflow-y-auto px-5 py-6 sm:px-8">
      <div className="mx-auto max-w-5xl space-y-6">
        <header className="flex flex-wrap items-center justify-between gap-4 border-b border-[var(--sx-border-subtle)] pb-4">
          <div>
            <h1 className="text-[18px] font-semibold tracking-tight text-[var(--sx-text-primary)]">Projects</h1>
            <p className="mt-0.5 text-[12.5px] text-[var(--sx-text-secondary)]">
              Local workspace roots bound to ShreyX Code’s sandboxed tools and Git checkpoints.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Button variant="secondary" size="sm" disabled={loadingGit} onClick={() => void loadGitStatus()}>
              <RefreshCw className={`h-3.5 w-3.5 ${loadingGit ? 'animate-spin' : ''}`} aria-hidden="true" />
              Refresh Git
            </Button>
            <Button variant="primary" size="sm" onClick={() => setShowAddForm(true)}>
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              Connect Repository
            </Button>
          </div>
        </header>

        {/* Registered Workspaces */}
        <section className="space-y-2.5">
          <h2 className="text-[12.5px] font-medium text-[var(--sx-text-secondary)]">
            Workspaces ({projects.length})
          </h2>

          {projects.length === 0 ? (
            <div className="rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] px-6 py-10 text-center">
              <FolderGit2 className="mx-auto h-6 w-6 text-[var(--sx-text-muted)]" aria-hidden="true" />
              <p className="mt-2 text-[13.5px] font-medium text-[var(--sx-text-primary)]">No projects connected</p>
              <p className="mt-1 text-[12px] text-[var(--sx-text-muted)]">
                Connect a local repository directory or clone one from Connections → GitHub.
              </p>
            </div>
          ) : (
            <div className="divide-y divide-[var(--sx-border-subtle)] rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)]">
              {projects.map((proj) => {
                const isActive = proj.id === activeProject?.id;
                const git = gitMap[proj.id];
                const changedCount = git ? git.status.modified.length + git.status.untracked.length : 0;

                return (
                  <div
                    key={proj.id}
                    className="flex flex-col gap-3 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <FolderGit2
                          className={`h-4 w-4 shrink-0 ${
                            isActive ? 'text-[var(--sx-text-primary)]' : 'text-[var(--sx-text-muted)]'
                          }`}
                          aria-hidden="true"
                        />
                        <span className="text-[13.5px] font-medium text-[var(--sx-text-primary)]">{proj.name}</span>
                        {isActive && (
                          <span className="inline-flex items-center gap-1 text-[11.5px] text-[var(--sx-success)]">
                            <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                            Active
                          </span>
                        )}
                        {git?.status.isGitRepo && (
                          <span className="inline-flex items-center gap-1 font-mono text-[11px] text-[var(--sx-text-muted)]">
                            <GitBranch className="h-3 w-3" aria-hidden="true" />
                            {git.status.branch}
                          </span>
                        )}
                      </div>

                      <div className="truncate font-mono text-[11.5px] text-[var(--sx-text-muted)]" title={proj.rootPath}>
                        {proj.rootPath}
                      </div>

                      <div className="flex flex-wrap items-center gap-2 text-[11px] text-[var(--sx-text-muted)] tabular-nums">
                        <span className={changedCount === 0 ? 'text-[var(--sx-success)]' : 'text-[var(--sx-warning)]'}>
                          {git ? (changedCount === 0 ? 'Clean tree' : `${changedCount} changed`) : 'Inspecting...'}
                        </span>
                        <span>·</span>
                        <span>{proj.autoApproveSafeCommands ? 'Safe commands auto-approved' : 'Commands gated'}</span>
                        <span>·</span>
                        <span>Network {proj.allowNetwork ? 'allowed' : 'restricted'}</span>
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-2">
                      <Button
                        variant={isActive ? 'primary' : 'secondary'}
                        size="sm"
                        onClick={() => {
                          onSelectProject(proj.id);
                          onOpenSessions();
                        }}
                      >
                        <TerminalSquare className="h-3.5 w-3.5" aria-hidden="true" />
                        Open
                      </Button>

                      <ActionMenu
                        align="right"
                        triggerLabel={`Actions for ${proj.name}`}
                        triggerClassName="inline-flex h-7 w-7 items-center justify-center rounded-[var(--sx-radius-sm)] text-[var(--sx-text-muted)] hover:bg-[var(--sx-hover)] hover:text-[var(--sx-text-primary)]"
                        trigger={<MoreHorizontal className="h-3.5 w-3.5" aria-hidden="true" />}
                        sections={[
                          {
                            id: 'repo-actions',
                            items: [
                              ...(!isActive
                                ? [
                                    {
                                      id: 'set-active',
                                      label: 'Set as active workspace',
                                      onSelect: () => onSelectProject(proj.id),
                                    },
                                  ]
                                : []),
                              {
                                id: 'checkpoint',
                                label: 'Create Git checkpoint',
                                icon: History,
                                onSelect: () => void onCheckpoint(proj.id),
                              },
                            ],
                          },
                        ]}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* Active Repository Recent Git History */}
        {activeProject && activeGit && activeGit.log.length > 0 && (
          <section className="space-y-2.5">
            <h2 className="text-[12.5px] font-medium text-[var(--sx-text-secondary)]">
              Recent Commits · {activeProject.name}
            </h2>
            <div className="divide-y divide-[var(--sx-border-subtle)] rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)]">
              {activeGit.log.slice(0, 8).map((commit) => (
                <div key={commit.hash} className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 text-[12px]">
                  <div className="flex min-w-0 items-center gap-3">
                    <span className="shrink-0 font-mono text-[11px] text-[var(--sx-text-muted)]">
                      {commit.hash}
                    </span>
                    <span className="truncate text-[var(--sx-text-primary)]">{commit.subject}</span>
                  </div>
                  <div className="flex shrink-0 items-center gap-3 text-[11px] text-[var(--sx-text-muted)] tabular-nums">
                    <span>{commit.author}</span>
                    <span className="font-mono">{commit.date}</span>
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* Connect Repository Modal */}
        {showAddForm && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs">
            <form
              onSubmit={(e) => void handleCreateProject(e)}
              className="w-full max-w-lg rounded-[var(--sx-radius-lg)] border border-[var(--sx-border-strong)] bg-[var(--sx-panel)] p-5 shadow-2xl"
            >
              <div className="flex items-center justify-between">
                <h3 className="text-[14.5px] font-semibold text-[var(--sx-text-primary)]">Connect Local Repository</h3>
                <Button variant="icon" size="sm" aria-label="Close" onClick={() => setShowAddForm(false)}>
                  <X className="h-4 w-4" aria-hidden="true" />
                </Button>
              </div>
              <div className="mt-4 space-y-3">
                <label className="block space-y-1 text-[11.5px]">
                  <span className="text-[var(--sx-text-secondary)]">Repository name</span>
                  <input
                    required
                    value={repoName}
                    onChange={(e) => setRepoName(e.target.value)}
                    placeholder="billing-service"
                    className="h-8 w-full rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-canvas)] px-2.5 text-[12.5px] text-[var(--sx-text-primary)]"
                  />
                </label>
                <label className="block space-y-1 text-[11.5px]">
                  <span className="text-[var(--sx-text-secondary)]">Absolute directory path</span>
                  <input
                    required
                    value={repoPath}
                    onChange={(e) => setRepoPath(e.target.value)}
                    placeholder="/Users/dev/workspace/billing-service"
                    className="h-8 w-full rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-canvas)] px-2.5 font-mono text-[12px] text-[var(--sx-text-primary)]"
                  />
                </label>
                <label className="block space-y-1 text-[11.5px]">
                  <span className="text-[var(--sx-text-secondary)]">Description (optional)</span>
                  <input
                    value={repoDesc}
                    onChange={(e) => setRepoDesc(e.target.value)}
                    placeholder="Core TypeScript monorepo..."
                    className="h-8 w-full rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-canvas)] px-2.5 text-[12.5px] text-[var(--sx-text-primary)]"
                  />
                </label>
              </div>
              <div className="mt-5 flex justify-end gap-2">
                <Button variant="tertiary" size="sm" onClick={() => setShowAddForm(false)}>
                  Cancel
                </Button>
                <Button type="submit" variant="primary" size="sm" disabled={submitting}>
                  {submitting ? 'Connecting...' : 'Connect'}
                </Button>
              </div>
            </form>
          </div>
        )}
      </div>
    </div>
  );
};
