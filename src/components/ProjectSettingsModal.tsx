import React, { useEffect, useState } from 'react';
import {
  Bot,
  Cpu,
  FileText,
  Folder,
  FolderGit2,
  GitBranch,
  Loader2,
  Plug,
  Plus,
  Shield,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import { api, type EnrichedProjectClient } from '../api/client';
import { ecosystemApi } from '../api/ecosystemClient';
import type { ProjectIconId, ProjectSettings, RoutingMode } from '../core/types';
import type { ComposerModelOption } from './TaskComposer';
import { PROJECT_COLORS, PROJECT_ICONS, ProjectIcon } from './ProjectIcon';
import { DirectoryPicker } from './DirectoryPicker';
import { Button } from './ui/Controls';

type InstalledMcpServer = Awaited<ReturnType<typeof ecosystemApi.listMcpServers>>['servers'][number];
type InstalledPluginRecord = Awaited<ReturnType<typeof ecosystemApi.listInstalledPlugins>>['installed'][number];

type SettingsTabId = 'general' | 'agent' | 'models' | 'commands' | 'integrations' | 'git';

interface ProjectSettingsModalProps {
  open: boolean;
  project: EnrichedProjectClient | null;
  availableModels: ComposerModelOption[];
  defaultProjectsDir: string;
  onClose: () => void;
  onUpdated: (project: EnrichedProjectClient) => void;
  onNotify: (msg: string, tone?: 'info' | 'error' | 'success') => void;
}

export const ProjectSettingsModal: React.FC<ProjectSettingsModalProps> = ({
  open,
  project,
  availableModels,
  defaultProjectsDir,
  onClose,
  onUpdated,
  onNotify,
}) => {
  const [activeTab, setActiveTab] = useState<SettingsTabId>('general');
  const [liveProject, setLiveProject] = useState<EnrichedProjectClient | null>(project);
  const [detectedInstructionFiles, setDetectedInstructionFiles] = useState<string[]>([]);
  const [mcpServers, setMcpServers] = useState<InstalledMcpServer[]>([]);
  const [plugins, setPlugins] = useState<InstalledPluginRecord[]>([]);

  // Editable project state
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [category, setCategory] = useState('');
  const [icon, setIcon] = useState<ProjectIconId>('git');
  const [color, setColor] = useState('#6366f1');
  const [defaultBranch, setDefaultBranch] = useState('main');
  const [allowNetwork, setAllowNetwork] = useState(false);
  const [autoApproveReadTools, setAutoApproveReadTools] = useState(true);
  const [autoApproveSafeCommands, setAutoApproveSafeCommands] = useState(false);

  // Per-project settings overrides
  const [customInstructions, setCustomInstructions] = useState('');
  const [preferredModelId, setPreferredModelId] = useState('');
  const [routingModeOverride, setRoutingModeOverride] = useState<RoutingMode | ''>('');
  const [defaultRunMode, setDefaultRunMode] = useState<'autonomous' | 'plan_only' | ''>('');
  const [defaultExecutionTarget, setDefaultExecutionTarget] = useState<'local' | 'worktree' | ''>('');
  const [buildCommand, setBuildCommand] = useState('');
  const [testCommand, setTestCommand] = useState('');
  const [devServerUrl, setDevServerUrl] = useState('');
  const [defaultShell, setDefaultShell] = useState('');
  const [autoCheckpoint, setAutoCheckpoint] = useState(false);
  const [envPairs, setEnvPairs] = useState<Array<{ key: string; value: string }>>([]);
  const [customMcpSelection, setCustomMcpSelection] = useState<string[] | null>(null);
  const [customPluginSelection, setCustomPluginSelection] = useState<string[] | null>(null);

  // Attach folder draft
  const [showAddFolder, setShowAddFolder] = useState(false);
  const [newFolderPath, setNewFolderPath] = useState('');
  const [newFolderName, setNewFolderName] = useState('');
  const [newFolderRole, setNewFolderRole] = useState('secondary');

  // Worktree draft
  const [worktreeSlug, setWorktreeSlug] = useState('');
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const hydrateFromProject = (p: EnrichedProjectClient) => {
    setLiveProject(p);
    setName(p.name);
    setDescription(p.description || '');
    setCategory(p.category || '');
    setIcon(p.icon || 'git');
    setColor(p.color || '#6366f1');
    setDefaultBranch(p.defaultBranch || 'main');
    setAllowNetwork(Boolean(p.allowNetwork));
    setAutoApproveReadTools(Boolean(p.autoApproveReadTools));
    setAutoApproveSafeCommands(Boolean(p.autoApproveSafeCommands));

    const s = p.settings;
    setCustomInstructions(s?.customInstructions || '');
    setPreferredModelId(s?.preferredModelId || '');
    setRoutingModeOverride(s?.routingModeOverride || '');
    setDefaultRunMode(s?.defaultRunMode || '');
    setDefaultExecutionTarget(s?.defaultExecutionTarget || 'local');
    setBuildCommand(s?.buildCommand || '');
    setTestCommand(s?.testCommand || '');
    setDevServerUrl(s?.devServerUrl || '');
    setDefaultShell(s?.defaultShell || '');
    setAutoCheckpoint(Boolean(s?.autoCheckpoint));
    setEnvPairs(Object.entries(s?.envVars ?? {}).map(([key, value]) => ({ key, value })));
    setCustomMcpSelection(s?.enabledMcpServerIds ?? null);
    setCustomPluginSelection(s?.enabledPluginIds ?? null);
  };

  useEffect(() => {
    if (!open || !project) return;
    setActiveTab('general');
    setError(null);
    setShowAddFolder(false);
    hydrateFromProject(project);

    let active = true;
    (async () => {
      try {
        const [detail, mcpRes, pluginRes] = await Promise.all([
          api.getProject(project.id),
          ecosystemApi.listMcpServers(project.id).catch(() => ({ servers: [] })),
          ecosystemApi.listInstalledPlugins().catch(() => ({ installed: [], logs: [] })),
        ]);
        if (!active) return;
        hydrateFromProject(detail.project);
        setDetectedInstructionFiles(detail.detectedInstructionFiles || []);
        setMcpServers(mcpRes.servers || []);
        setPlugins(pluginRes.installed || []);
      } catch {
        // fallback to passed project object
      }
    })();

    return () => {
      active = false;
    };
  }, [open, project?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !saving) onClose();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [open, saving, onClose]);

  if (!open || !liveProject) return null;

  const handleSave = async () => {
    setError(null);
    if (!name.trim()) {
      setError('Project name cannot be empty.');
      return;
    }

    const envVars: Record<string, string> = {};
    for (const pair of envPairs) {
      const k = pair.key.trim();
      if (!k) continue;
      envVars[k] = pair.value;
    }

    const settings: Partial<ProjectSettings> = {
      customInstructions,
      preferredModelId: preferredModelId || null,
      routingModeOverride: routingModeOverride || null,
      defaultRunMode: defaultRunMode || null,
      defaultExecutionTarget: defaultExecutionTarget || 'local',
      buildCommand,
      testCommand,
      devServerUrl,
      defaultShell,
      autoCheckpoint,
      envVars,
      enabledMcpServerIds: customMcpSelection,
      enabledPluginIds: customPluginSelection,
    };

    setSaving(true);
    try {
      const { project: updated } = await api.updateProject(liveProject.id, {
        name: name.trim(),
        description: description.trim(),
        category: category.trim(),
        icon,
        color,
        defaultBranch: defaultBranch.trim() || 'main',
        allowNetwork,
        autoApproveReadTools,
        autoApproveSafeCommands,
        settings,
      });
      hydrateFromProject(updated);
      onUpdated(updated);
      onNotify(`Saved settings for ${updated.name}.`, 'success');
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save project settings.');
    } finally {
      setSaving(false);
    }
  };

  const handleAttachFolder = async () => {
    if (!newFolderPath.trim()) return;
    setBusyAction('attach-folder');
    setError(null);
    try {
      const { project: updated } = await api.attachProjectFolder(liveProject.id, {
        path: newFolderPath.trim(),
        name: newFolderName.trim() || undefined,
        role: newFolderRole,
      });
      hydrateFromProject(updated);
      onUpdated(updated);
      setNewFolderPath('');
      setNewFolderName('');
      setShowAddFolder(false);
      onNotify('Secondary folder attached to workspace.', 'success');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to attach folder.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleDetachFolder = async (folderId: string) => {
    setBusyAction(`detach-${folderId}`);
    setError(null);
    try {
      const { project: updated } = await api.detachProjectFolder(liveProject.id, folderId);
      hydrateFromProject(updated);
      onUpdated(updated);
      onNotify('Detached folder from project.', 'info');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to detach folder.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleInitGit = async () => {
    setBusyAction('init-git');
    setError(null);
    try {
      const res = await api.initProjectGit(liveProject.id);
      hydrateFromProject(res.project);
      onUpdated(res.project);
      onNotify(res.message || 'Git repository initialized.', 'success');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to initialize Git.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleCreateWorktree = async () => {
    const slug = worktreeSlug.trim();
    if (!slug) return;
    setBusyAction('create-worktree');
    setError(null);
    try {
      await api.createProjectWorktree(liveProject.id, slug);
      const detail = await api.getProject(liveProject.id);
      hydrateFromProject(detail.project);
      onUpdated(detail.project);
      setWorktreeSlug('');
      onNotify('Created isolated Git worktree.', 'success');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create Git worktree.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleRemoveWorktree = async (worktreePath: string, force = false) => {
    setBusyAction(`rm-wt-${worktreePath}`);
    setError(null);
    try {
      await api.removeProjectWorktree(liveProject.id, worktreePath, force);
      const detail = await api.getProject(liveProject.id);
      hydrateFromProject(detail.project);
      onUpdated(detail.project);
      onNotify('Removed Git worktree.', 'info');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to remove Git worktree.');
    } finally {
      setBusyAction(null);
    }
  };

  const tabs: Array<{ id: SettingsTabId; label: string; icon: React.ComponentType<{ className?: string }> }> = [
    { id: 'general', label: 'General & Folders', icon: Folder },
    { id: 'agent', label: 'Agent & Instructions', icon: Bot },
    { id: 'models', label: 'Models & Routing', icon: Cpu },
    { id: 'commands', label: 'Commands & Env', icon: Terminal },
    { id: 'integrations', label: 'Integrations', icon: Plug },
    { id: 'git', label: 'Git & Worktrees', icon: GitBranch },
  ];

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="project-settings-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-[2px]"
      onClick={(e) => {
        if (e.target === e.currentTarget && !saving) onClose();
      }}
    >
      <div
        className="flex h-[84vh] max-h-[760px] w-full max-w-4xl flex-col overflow-hidden rounded-[var(--sx-radius-lg)] border border-[var(--sx-border-strong)] bg-[var(--sx-panel)]"
        style={{ boxShadow: 'var(--sx-shadow-floating)' }}
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-[var(--sx-border-subtle)] px-5 py-3.5">
          <div className="flex min-w-0 items-center gap-2.5">
            <ProjectIcon icon={icon} color={color} size="md" />
            <div className="min-w-0">
              <h2 id="project-settings-title" className="truncate text-[15px] font-semibold text-[var(--sx-text-primary)]">
                {liveProject.name} — Project Settings
              </h2>
              <p className="truncate font-mono text-[11.5px] text-[var(--sx-text-muted)]">{liveProject.rootPath}</p>
            </div>
          </div>
          <Button variant="icon" size="sm" onClick={onClose} disabled={saving} aria-label="Close project settings">
            <X className="h-4 w-4" aria-hidden="true" />
          </Button>
        </div>

        {/* Body with vertical sidebar tabs */}
        <div className="flex min-h-0 flex-1 flex-col sm:flex-row">
          <nav
            aria-label="Project settings sections"
            className="flex shrink-0 gap-1 overflow-x-auto border-b border-[var(--sx-border-subtle)] bg-[var(--sx-sidebar)] p-2.5 sm:w-52 sm:flex-col sm:border-b-0 sm:border-r"
          >
            {tabs.map((t) => {
              const Icon = t.icon;
              const active = activeTab === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setActiveTab(t.id)}
                  className={`flex shrink-0 items-center gap-2 rounded-[var(--sx-radius-sm)] px-2.5 py-2 text-left text-[12.5px] transition-colors ${
                    active
                      ? 'bg-[var(--sx-hover)] font-medium text-[var(--sx-text-primary)]'
                      : 'text-[var(--sx-text-secondary)] hover:bg-[var(--sx-hover)]/60 hover:text-[var(--sx-text-primary)]'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5 shrink-0 text-[var(--sx-text-muted)]" aria-hidden="true" />
                  <span>{t.label}</span>
                </button>
              );
            })}
          </nav>

          <div className="min-h-0 flex-1 overflow-y-auto p-5">
            {error && (
              <div
                role="alert"
                className="mb-4 rounded-[var(--sx-radius-sm)] border border-[var(--sx-danger)]/40 bg-[var(--sx-danger)]/10 px-3 py-2 text-[12px] text-[var(--sx-danger)]"
              >
                {error}
              </div>
            )}

            {/* TAB 1: General & Folders */}
            {activeTab === 'general' && (
              <div className="space-y-5">
                <div className="grid gap-3.5 sm:grid-cols-2">
                  <div>
                    <label htmlFor="ps-name" className="mb-1 block text-[12px] font-medium text-[var(--sx-text-secondary)]">
                      Project display name
                    </label>
                    <input
                      id="ps-name"
                      type="text"
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      className="h-9 w-full rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-surface)] px-3 text-[13px] text-[var(--sx-text-primary)] focus:border-[var(--sx-border-strong)] focus:outline-none"
                    />
                  </div>
                  <div>
                    <label htmlFor="ps-category" className="mb-1 block text-[12px] font-medium text-[var(--sx-text-secondary)]">
                      Collection / Category
                    </label>
                    <input
                      id="ps-category"
                      type="text"
                      value={category}
                      onChange={(e) => setCategory(e.target.value)}
                      placeholder="Uncategorized"
                      className="h-9 w-full rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-surface)] px-3 text-[13px] text-[var(--sx-text-primary)] focus:border-[var(--sx-border-strong)] focus:outline-none"
                    />
                  </div>
                </div>

                <div>
                  <label htmlFor="ps-desc" className="mb-1 block text-[12px] font-medium text-[var(--sx-text-secondary)]">
                    Description
                  </label>
                  <input
                    id="ps-desc"
                    type="text"
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    placeholder="Optional summary of this project"
                    className="h-9 w-full rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-surface)] px-3 text-[13px] text-[var(--sx-text-primary)] focus:border-[var(--sx-border-strong)] focus:outline-none"
                  />
                </div>

                <div className="grid gap-4 sm:grid-cols-2">
                  <div>
                    <span className="mb-1.5 block text-[11.5px] font-medium text-[var(--sx-text-muted)]">Icon</span>
                    <div className="flex flex-wrap gap-1">
                      {PROJECT_ICONS.map((entry) => {
                        const Glyph = entry.Icon;
                        return (
                          <button
                            key={entry.id}
                            type="button"
                            onClick={() => setIcon(entry.id)}
                            aria-label={`Icon ${entry.label}`}
                            className={`flex h-7 w-7 items-center justify-center rounded-[var(--sx-radius-sm)] border ${
                              icon === entry.id
                                ? 'border-[var(--sx-border-strong)] bg-[var(--sx-hover)] text-[var(--sx-text-primary)]'
                                : 'border-transparent text-[var(--sx-text-muted)] hover:bg-[var(--sx-hover)]/60'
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
                      {PROJECT_COLORS.map((swatch) => (
                        <button
                          key={swatch.hex}
                          type="button"
                          onClick={() => setColor(swatch.hex)}
                          aria-label={`Color ${swatch.name}`}
                          className={`h-6 w-6 rounded-full ${
                            color === swatch.hex ? 'ring-2 ring-[var(--sx-text-primary)] ring-offset-2 ring-offset-[var(--sx-panel)]' : 'opacity-80 hover:opacity-100'
                          }`}
                          style={{ backgroundColor: swatch.hex }}
                        />
                      ))}
                    </div>
                  </div>
                </div>

                {/* Multi-folder management */}
                <div className="space-y-2.5 border-t border-[var(--sx-border-subtle)] pt-4">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <h3 className="text-[13px] font-medium text-[var(--sx-text-primary)]">Workspace folders</h3>
                      <p className="text-[11.5px] text-[var(--sx-text-muted)]">
                        Agents can read and edit authorized files across primary and attached folders (via <span className="font-mono">@folderName/...</span>).
                      </p>
                    </div>
                    <Button variant="secondary" size="sm" onClick={() => setShowAddFolder((v) => !v)}>
                      <Plus className="h-3 w-3" aria-hidden="true" />
                      <span>Attach folder</span>
                    </Button>
                  </div>

                  <div className="divide-y divide-[var(--sx-border-subtle)] rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-surface)]">
                    {/* Primary folder */}
                    <div className="flex items-center justify-between gap-3 px-3.5 py-2.5 text-[12px]">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <FolderGit2 className="h-3.5 w-3.5 shrink-0 text-[var(--sx-accent)]" aria-hidden="true" />
                          <span className="font-medium text-[var(--sx-text-primary)]">Primary</span>
                          <span className="text-[var(--sx-text-muted)]">·</span>
                          <span className="font-mono text-[11px] text-[var(--sx-text-muted)]">
                            {liveProject.git.isGitRepo ? liveProject.git.branch : 'no git'}
                          </span>
                        </div>
                        <div className="mt-0.5 truncate font-mono text-[11px] text-[var(--sx-text-muted)]">
                          {liveProject.rootPath}
                        </div>
                      </div>
                      <span className="shrink-0 font-mono text-[11px] text-[var(--sx-text-muted)]">root</span>
                    </div>

                    {/* Secondary folders */}
                    {liveProject.secondaryFolderStatuses.map((folder) => (
                      <div key={folder.id} className="flex items-center justify-between gap-3 px-3.5 py-2.5 text-[12px]">
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <Folder className="h-3.5 w-3.5 shrink-0 text-[var(--sx-text-muted)]" aria-hidden="true" />
                            <span className="font-medium text-[var(--sx-text-primary)]">@{folder.name}</span>
                            <span className="text-[var(--sx-text-muted)]">·</span>
                            <span className="capitalize text-[11px] text-[var(--sx-text-muted)]">{folder.role}</span>
                            {folder.git.isGitRepo && (
                              <>
                                <span className="text-[var(--sx-text-muted)]">·</span>
                                <span className="font-mono text-[11px] text-[var(--sx-text-muted)]">{folder.git.branch}</span>
                              </>
                            )}
                            {!folder.exists && (
                              <span className="text-[11px] text-[var(--sx-danger)]">missing on disk</span>
                            )}
                          </div>
                          <div className="mt-0.5 truncate font-mono text-[11px] text-[var(--sx-text-muted)]">
                            {folder.path}
                          </div>
                        </div>
                        <Button
                          variant="icon"
                          size="sm"
                          disabled={busyAction === `detach-${folder.id}`}
                          onClick={() => void handleDetachFolder(folder.id)}
                          aria-label={`Detach folder ${folder.name}`}
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        </Button>
                      </div>
                    ))}
                  </div>

                  {showAddFolder && (
                    <div className="space-y-2.5 rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-surface)] p-3">
                      <div className="grid gap-2 sm:grid-cols-2">
                        <div>
                          <label htmlFor="ps-add-name" className="mb-1 block text-[11.5px] text-[var(--sx-text-muted)]">
                            Folder alias
                          </label>
                          <input
                            id="ps-add-name"
                            type="text"
                            value={newFolderName}
                            onChange={(e) => setNewFolderName(e.target.value)}
                            placeholder="e.g. Frontend, Docs"
                            className="h-8 w-full rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] px-2.5 text-[12px] text-[var(--sx-text-primary)] focus:outline-none"
                          />
                        </div>
                        <div>
                          <label htmlFor="ps-add-role" className="mb-1 block text-[11.5px] text-[var(--sx-text-muted)]">
                            Role
                          </label>
                          <select
                            id="ps-add-role"
                            value={newFolderRole}
                            onChange={(e) => setNewFolderRole(e.target.value)}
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
                        selectedPath={newFolderPath}
                        onSelectPath={(dir) => {
                          setNewFolderPath(dir);
                          if (!newFolderName.trim()) {
                            setNewFolderName(dir.replace(/\/+$/, '').split('/').pop() || '');
                          }
                        }}
                        actionLabel="Select folder to attach"
                        compact
                      />
                      <div className="flex justify-end gap-2">
                        <Button variant="tertiary" size="sm" onClick={() => setShowAddFolder(false)}>
                          Cancel
                        </Button>
                        <Button
                          variant="primary"
                          size="sm"
                          disabled={!newFolderPath || busyAction === 'attach-folder'}
                          onClick={() => void handleAttachFolder()}
                        >
                          {busyAction === 'attach-folder' && <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />}
                          <span>Attach folder</span>
                        </Button>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* TAB 2: Agent & Instructions */}
            {activeTab === 'agent' && (
              <div className="space-y-5">
                <div>
                  <label htmlFor="ps-instructions" className="mb-1 block text-[12.5px] font-medium text-[var(--sx-text-primary)]">
                    Project instructions
                  </label>
                  <p className="mb-2 text-[11.5px] text-[var(--sx-text-muted)]">
                    Automatically injected into every session started in this project alongside repository instruction files.
                  </p>
                  <textarea
                    id="ps-instructions"
                    rows={5}
                    value={customInstructions}
                    onChange={(e) => setCustomInstructions(e.target.value)}
                    placeholder="Coding conventions, architecture boundaries, release checks, or domain terminology..."
                    className="w-full rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-surface)] p-3 text-[12.5px] text-[var(--sx-text-primary)] placeholder:text-[var(--sx-text-muted)] focus:border-[var(--sx-border-strong)] focus:outline-none"
                  />
                </div>

                {/* Detected repository instruction files */}
                <div className="rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-surface)] px-3.5 py-3">
                  <div className="flex items-center gap-2 text-[12px] font-medium text-[var(--sx-text-primary)]">
                    <FileText className="h-3.5 w-3.5 text-[var(--sx-text-muted)]" aria-hidden="true" />
                    <span>Detected instruction files</span>
                  </div>
                  {detectedInstructionFiles.length === 0 ? (
                    <p className="mt-1 text-[11.5px] text-[var(--sx-text-muted)]">
                      None found yet. ShreyX automatically reads <span className="font-mono">AGENTS.md</span>,{' '}
                      <span className="font-mono">SHREYX.md</span>, <span className="font-mono">CLAUDE.md</span>, and{' '}
                      <span className="font-mono">GEMINI.md</span> when present in project folders.
                    </p>
                  ) : (
                    <div className="mt-1.5 flex flex-wrap gap-2 font-mono text-[11.5px] text-[var(--sx-text-secondary)]">
                      {detectedInstructionFiles.map((file) => (
                        <span key={file} className="rounded bg-[var(--sx-panel)] px-2 py-0.5 border border-[var(--sx-border-subtle)]">
                          {file}
                        </span>
                      ))}
                    </div>
                  )}
                </div>

                {/* Execution defaults */}
                <div className="grid gap-3.5 sm:grid-cols-2">
                  <div>
                    <label htmlFor="ps-run-mode" className="mb-1 block text-[12px] font-medium text-[var(--sx-text-secondary)]">
                      Default execution mode
                    </label>
                    <select
                      id="ps-run-mode"
                      value={defaultRunMode}
                      onChange={(e) => setDefaultRunMode(e.target.value as 'autonomous' | 'plan_only' | '')}
                      className="h-9 w-full rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-surface)] px-2.5 text-[12.5px] text-[var(--sx-text-primary)] focus:outline-none"
                    >
                      <option value="">Using global default</option>
                      <option value="autonomous">Autonomous</option>
                      <option value="plan_only">Plan First (read-only planning)</option>
                    </select>
                  </div>
                  <div>
                    <label htmlFor="ps-exec-target" className="mb-1 block text-[12px] font-medium text-[var(--sx-text-secondary)]">
                      Default workspace execution target
                    </label>
                    <select
                      id="ps-exec-target"
                      value={defaultExecutionTarget}
                      onChange={(e) => setDefaultExecutionTarget(e.target.value as 'local' | 'worktree' | '')}
                      className="h-9 w-full rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-surface)] px-2.5 text-[12.5px] text-[var(--sx-text-primary)] focus:outline-none"
                    >
                      <option value="">Using global default (Local)</option>
                      <option value="local">Local directory</option>
                      <option value="worktree">Isolated Git worktree</option>
                    </select>
                  </div>
                </div>

                {/* Agent security permissions */}
                <div className="space-y-2.5 border-t border-[var(--sx-border-subtle)] pt-4">
                  <div className="flex items-center gap-2 text-[12.5px] font-medium text-[var(--sx-text-primary)]">
                    <Shield className="h-3.5 w-3.5 text-[var(--sx-text-muted)]" aria-hidden="true" />
                    <span>Agent permissions</span>
                  </div>
                  {[
                    {
                      checked: autoApproveReadTools,
                      onChange: setAutoApproveReadTools,
                      title: 'Auto-approve read & search tools',
                      desc: 'Allow agents to list files, read code, and inspect Git status without confirmation.',
                    },
                    {
                      checked: autoApproveSafeCommands,
                      onChange: setAutoApproveSafeCommands,
                      title: 'Auto-approve safe build/test commands',
                      desc: 'Skip approval prompts for read-only and non-destructive test/lint commands.',
                    },
                    {
                      checked: allowNetwork,
                      onChange: setAllowNetwork,
                      title: 'Allow outbound network access in terminal tasks',
                      desc: 'Permits package installs or HTTP requests during agent runs in this project.',
                    },
                  ].map((item) => (
                    <label
                      key={item.title}
                      className="flex cursor-pointer items-start gap-2.5 rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-surface)] px-3 py-2.5"
                    >
                      <input
                        type="checkbox"
                        checked={item.checked}
                        onChange={(e) => item.onChange(e.target.checked)}
                        className="mt-0.5 h-3.5 w-3.5 accent-[var(--sx-accent)]"
                      />
                      <div>
                        <div className="text-[12.5px] font-medium text-[var(--sx-text-primary)]">{item.title}</div>
                        <div className="text-[11.5px] text-[var(--sx-text-muted)]">{item.desc}</div>
                      </div>
                    </label>
                  ))}
                </div>
              </div>
            )}

            {/* TAB 3: Models & Routing */}
            {activeTab === 'models' && (
              <div className="space-y-5">
                <p className="text-[12px] text-[var(--sx-text-muted)]">
                  Override the global model or routing strategy for sessions inside {liveProject.name}. Leave unset to inherit global defaults.
                </p>

                <div>
                  <label htmlFor="ps-model" className="mb-1 block text-[12px] font-medium text-[var(--sx-text-secondary)]">
                    Preferred model
                  </label>
                  <select
                    id="ps-model"
                    value={preferredModelId}
                    onChange={(e) => setPreferredModelId(e.target.value)}
                    className="h-9 w-full rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-surface)] px-2.5 text-[12.5px] text-[var(--sx-text-primary)] focus:outline-none"
                  >
                    <option value="">Using global default</option>
                    {availableModels.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.label} ({m.providerName}{m.ready ? '' : ' — setup required'})
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label htmlFor="ps-routing" className="mb-1 block text-[12px] font-medium text-[var(--sx-text-secondary)]">
                    Routing preference
                  </label>
                  <select
                    id="ps-routing"
                    value={routingModeOverride}
                    onChange={(e) => setRoutingModeOverride(e.target.value as RoutingMode | '')}
                    className="h-9 w-full rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-surface)] px-2.5 text-[12.5px] text-[var(--sx-text-primary)] focus:outline-none"
                  >
                    <option value="">Using global routing policy</option>
                    <option value="best-available">Best available</option>
                    <option value="cost-efficient">Cost efficient</option>
                    <option value="local-only">Local only (strict local boundary)</option>
                    <option value="cloud-only">Cloud only</option>
                    <option value="manual">Manual model selection</option>
                  </select>
                </div>
              </div>
            )}

            {/* TAB 4: Commands & Env */}
            {activeTab === 'commands' && (
              <div className="space-y-5">
                <div className="grid gap-3.5 sm:grid-cols-2">
                  <div>
                    <label htmlFor="ps-build" className="mb-1 block text-[12px] font-medium text-[var(--sx-text-secondary)]">
                      Build command
                    </label>
                    <input
                      id="ps-build"
                      type="text"
                      value={buildCommand}
                      onChange={(e) => setBuildCommand(e.target.value)}
                      placeholder="e.g. npm run build"
                      className="h-9 w-full rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-surface)] px-3 font-mono text-[12px] text-[var(--sx-text-primary)] focus:outline-none"
                    />
                  </div>
                  <div>
                    <label htmlFor="ps-test" className="mb-1 block text-[12px] font-medium text-[var(--sx-text-secondary)]">
                      Test command
                    </label>
                    <input
                      id="ps-test"
                      type="text"
                      value={testCommand}
                      onChange={(e) => setTestCommand(e.target.value)}
                      placeholder="e.g. npm test"
                      className="h-9 w-full rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-surface)] px-3 font-mono text-[12px] text-[var(--sx-text-primary)] focus:outline-none"
                    />
                  </div>
                </div>

                <div className="grid gap-3.5 sm:grid-cols-2">
                  <div>
                    <label htmlFor="ps-devurl" className="mb-1 block text-[12px] font-medium text-[var(--sx-text-secondary)]">
                      Browser preview URL
                    </label>
                    <input
                      id="ps-devurl"
                      type="text"
                      value={devServerUrl}
                      onChange={(e) => setDevServerUrl(e.target.value)}
                      placeholder="http://localhost:3000"
                      className="h-9 w-full rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-surface)] px-3 font-mono text-[12px] text-[var(--sx-text-primary)] focus:outline-none"
                    />
                  </div>
                  <div>
                    <label htmlFor="ps-shell" className="mb-1 block text-[12px] font-medium text-[var(--sx-text-secondary)]">
                      Terminal shell preference
                    </label>
                    <input
                      id="ps-shell"
                      type="text"
                      value={defaultShell}
                      onChange={(e) => setDefaultShell(e.target.value)}
                      placeholder="Default system shell (e.g. /bin/bash)"
                      className="h-9 w-full rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-surface)] px-3 font-mono text-[12px] text-[var(--sx-text-primary)] focus:outline-none"
                    />
                  </div>
                </div>

                {/* Non-secret environment variables */}
                <div className="space-y-2.5 border-t border-[var(--sx-border-subtle)] pt-4">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <h3 className="text-[12.5px] font-medium text-[var(--sx-text-primary)]">Non-secret environment variables</h3>
                      <p className="text-[11.5px] text-[var(--sx-text-muted)]">
                        Passed to terminal commands in this project. API keys, tokens, and passwords are blocked from project configs.
                      </p>
                    </div>
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => setEnvPairs((prev) => [...prev, { key: '', value: '' }])}
                    >
                      <Plus className="h-3 w-3" aria-hidden="true" />
                      <span>Add variable</span>
                    </Button>
                  </div>

                  {envPairs.length === 0 ? (
                    <div className="rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-surface)] px-3 py-3 text-[12px] text-[var(--sx-text-muted)]">
                      No project-specific environment variables configured.
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {envPairs.map((pair, idx) => (
                        <div key={idx} className="flex items-center gap-2">
                          <input
                            type="text"
                            aria-label={`Environment variable key ${idx + 1}`}
                            value={pair.key}
                            onChange={(e) =>
                              setEnvPairs((prev) =>
                                prev.map((row, i) => (i === idx ? { ...row, key: e.target.value } : row))
                              )
                            }
                            placeholder="NODE_ENV"
                            className="h-8 w-44 rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-surface)] px-2.5 font-mono text-[12px] text-[var(--sx-text-primary)] focus:outline-none"
                          />
                          <input
                            type="text"
                            aria-label={`Environment variable value ${idx + 1}`}
                            value={pair.value}
                            onChange={(e) =>
                              setEnvPairs((prev) =>
                                prev.map((row, i) => (i === idx ? { ...row, value: e.target.value } : row))
                              )
                            }
                            placeholder="development"
                            className="h-8 min-w-0 flex-1 rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-surface)] px-2.5 font-mono text-[12px] text-[var(--sx-text-primary)] focus:outline-none"
                          />
                          <Button
                            variant="icon"
                            size="sm"
                            onClick={() => setEnvPairs((prev) => prev.filter((_, i) => i !== idx))}
                            aria-label={`Remove variable ${pair.key || idx + 1}`}
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          </Button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* TAB 5: Integrations (MCP & Plugins) */}
            {activeTab === 'integrations' && (
              <div className="space-y-5">
                {/* MCP servers */}
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <h3 className="text-[13px] font-medium text-[var(--sx-text-primary)]">MCP servers</h3>
                      <p className="text-[11.5px] text-[var(--sx-text-muted)]">
                        Choose whether to inherit all globally enabled MCP servers or restrict this project to specific ones.
                      </p>
                    </div>
                    <label className="flex items-center gap-2 text-[12px] text-[var(--sx-text-secondary)]">
                      <input
                        type="checkbox"
                        checked={customMcpSelection === null}
                        onChange={(e) =>
                          setCustomMcpSelection(
                            e.target.checked ? null : mcpServers.filter((s) => s.enabled).map((s) => s.id)
                          )
                        }
                        className="h-3.5 w-3.5 accent-[var(--sx-accent)]"
                      />
                      <span>Inherit global defaults</span>
                    </label>
                  </div>

                  {mcpServers.length === 0 ? (
                    <div className="rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-surface)] px-3 py-3 text-[12px] text-[var(--sx-text-muted)]">
                      No MCP servers installed on this device yet.
                    </div>
                  ) : (
                    <div className="divide-y divide-[var(--sx-border-subtle)] rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-surface)]">
                      {mcpServers.map((srv) => {
                        const checked = customMcpSelection === null ? srv.enabled : customMcpSelection.includes(srv.id);
                        return (
                          <label
                            key={srv.id}
                            className={`flex items-center justify-between gap-3 px-3.5 py-2.5 text-[12px] ${
                              customMcpSelection === null ? 'opacity-65' : 'cursor-pointer'
                            }`}
                          >
                            <div className="flex items-center gap-2.5 min-w-0">
                              <input
                                type="checkbox"
                                disabled={customMcpSelection === null}
                                checked={checked}
                                onChange={(e) => {
                                  if (customMcpSelection === null) return;
                                  setCustomMcpSelection(
                                    e.target.checked
                                      ? [...customMcpSelection, srv.id]
                                      : customMcpSelection.filter((id) => id !== srv.id)
                                  );
                                }}
                                className="h-3.5 w-3.5 accent-[var(--sx-accent)]"
                              />
                              <div className="min-w-0">
                                <div className="truncate font-medium text-[var(--sx-text-primary)]">{srv.name}</div>
                                <div className="truncate text-[11px] text-[var(--sx-text-muted)]">
                                  {srv.transport} · {srv.status}
                                </div>
                              </div>
                            </div>
                          </label>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* Plugins */}
                <div className="space-y-2.5 border-t border-[var(--sx-border-subtle)] pt-4">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <h3 className="text-[13px] font-medium text-[var(--sx-text-primary)]">Plugins & skills</h3>
                      <p className="text-[11.5px] text-[var(--sx-text-muted)]">
                        Scope installed plugins to this project or inherit global defaults.
                      </p>
                    </div>
                    <label className="flex items-center gap-2 text-[12px] text-[var(--sx-text-secondary)]">
                      <input
                        type="checkbox"
                        checked={customPluginSelection === null}
                        onChange={(e) =>
                          setCustomPluginSelection(
                            e.target.checked ? null : plugins.filter((p) => p.enabled).map((p) => p.id)
                          )
                        }
                        className="h-3.5 w-3.5 accent-[var(--sx-accent)]"
                      />
                      <span>Inherit global defaults</span>
                    </label>
                  </div>

                  {plugins.length === 0 ? (
                    <div className="rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-surface)] px-3 py-3 text-[12px] text-[var(--sx-text-muted)]">
                      No plugins installed yet.
                    </div>
                  ) : (
                    <div className="divide-y divide-[var(--sx-border-subtle)] rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-surface)]">
                      {plugins.map((plg) => {
                        const checked =
                          customPluginSelection === null ? plg.enabled : customPluginSelection.includes(plg.id);
                        return (
                          <label
                            key={plg.id}
                            className={`flex items-center justify-between gap-3 px-3.5 py-2.5 text-[12px] ${
                              customPluginSelection === null ? 'opacity-65' : 'cursor-pointer'
                            }`}
                          >
                            <div className="flex items-center gap-2.5 min-w-0">
                              <input
                                type="checkbox"
                                disabled={customPluginSelection === null}
                                checked={checked}
                                onChange={(e) => {
                                  if (customPluginSelection === null) return;
                                  setCustomPluginSelection(
                                    e.target.checked
                                      ? [...customPluginSelection, plg.id]
                                      : customPluginSelection.filter((id) => id !== plg.id)
                                  );
                                }}
                                className="h-3.5 w-3.5 accent-[var(--sx-accent)]"
                              />
                              <div className="min-w-0">
                                <div className="truncate font-medium text-[var(--sx-text-primary)]">{plg.name}</div>
                                <div className="truncate text-[11px] text-[var(--sx-text-muted)]">v{plg.version}</div>
                              </div>
                            </div>
                          </label>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* TAB 6: Git & Worktrees */}
            {activeTab === 'git' && (
              <div className="space-y-5">
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-surface)] px-4 py-3">
                  <div>
                    <div className="flex items-center gap-2 text-[13px] font-medium text-[var(--sx-text-primary)]">
                      <GitBranch className="h-3.5 w-3.5 text-[var(--sx-accent)]" aria-hidden="true" />
                      <span>
                        {liveProject.git.isGitRepo ? `Branch: ${liveProject.git.branch}` : 'Git not initialized'}
                      </span>
                    </div>
                    <div className="mt-0.5 text-[11.5px] text-[var(--sx-text-muted)]">
                      {liveProject.git.isGitRepo
                        ? liveProject.git.remoteOrigin || 'Local repository (no origin remote)'
                        : 'Initialize Git to enable branch tracking, checkpoints, and isolated worktrees.'}
                    </div>
                  </div>
                  {!liveProject.git.isGitRepo && (
                    <Button
                      variant="primary"
                      size="sm"
                      disabled={busyAction === 'init-git'}
                      onClick={() => void handleInitGit()}
                    >
                      {busyAction === 'init-git' && <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />}
                      <span>Initialize Git</span>
                    </Button>
                  )}
                </div>

                <div className="grid gap-3.5 sm:grid-cols-2">
                  <div>
                    <label htmlFor="ps-branch" className="mb-1 block text-[12px] font-medium text-[var(--sx-text-secondary)]">
                      Default branch name
                    </label>
                    <input
                      id="ps-branch"
                      type="text"
                      value={defaultBranch}
                      onChange={(e) => setDefaultBranch(e.target.value)}
                      className="h-9 w-full rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-surface)] px-3 font-mono text-[12px] text-[var(--sx-text-primary)] focus:outline-none"
                    />
                  </div>
                  <div className="flex items-end pb-1.5">
                    <label className="flex items-center gap-2 text-[12.5px] text-[var(--sx-text-secondary)]">
                      <input
                        type="checkbox"
                        checked={autoCheckpoint}
                        onChange={(e) => setAutoCheckpoint(e.target.checked)}
                        className="h-3.5 w-3.5 accent-[var(--sx-accent)]"
                      />
                      <span>Create safety checkpoint before risky edits</span>
                    </label>
                  </div>
                </div>

                {/* Isolated Worktrees */}
                {liveProject.git.isGitRepo && (
                  <div className="space-y-3 border-t border-[var(--sx-border-subtle)] pt-4">
                    <div>
                      <h3 className="text-[13px] font-medium text-[var(--sx-text-primary)]">Git worktrees</h3>
                      <p className="text-[11.5px] text-[var(--sx-text-muted)]">
                        Run isolated sessions on dedicated branches without disturbing your primary checkout.
                      </p>
                    </div>

                    <div className="flex items-center gap-2">
                      <label htmlFor="ps-wt-slug" className="sr-only">
                        New worktree branch name
                      </label>
                      <input
                        id="ps-wt-slug"
                        type="text"
                        value={worktreeSlug}
                        onChange={(e) => setWorktreeSlug(e.target.value)}
                        placeholder="e.g. feat-auth-refactor"
                        className="h-8 min-w-0 flex-1 rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-surface)] px-2.5 font-mono text-[12px] text-[var(--sx-text-primary)] focus:outline-none"
                      />
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={!worktreeSlug.trim() || busyAction === 'create-worktree'}
                        onClick={() => void handleCreateWorktree()}
                      >
                        {busyAction === 'create-worktree' && <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />}
                        <span>Create worktree</span>
                      </Button>
                    </div>

                    <div className="divide-y divide-[var(--sx-border-subtle)] rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-surface)]">
                      {liveProject.worktrees.length === 0 ? (
                        <div className="px-3.5 py-3 text-[12px] text-[var(--sx-text-muted)]">
                          No worktrees detected (create an initial commit first to enable worktrees).
                        </div>
                      ) : (
                        liveProject.worktrees.map((wt) => (
                          <div key={wt.path} className="flex items-center justify-between gap-3 px-3.5 py-2.5 text-[12px]">
                            <div className="min-w-0">
                              <div className="flex items-center gap-2">
                                <span className="font-mono font-medium text-[var(--sx-text-primary)]">
                                  {wt.branch || wt.head.slice(0, 7)}
                                </span>
                                {wt.isMain && (
                                  <span className="text-[11px] text-[var(--sx-text-muted)]">· main checkout</span>
                                )}
                              </div>
                              <div className="truncate font-mono text-[11px] text-[var(--sx-text-muted)]">{wt.path}</div>
                            </div>
                            {!wt.isMain && (
                              <Button
                                variant="danger"
                                size="sm"
                                disabled={busyAction === `rm-wt-${wt.path}`}
                                onClick={() => void handleRemoveWorktree(wt.path, false)}
                              >
                                Remove
                              </Button>
                            )}
                          </div>
                        ))
                      )}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-2 border-t border-[var(--sx-border-subtle)] bg-[var(--sx-sidebar)] px-5 py-3">
          <Button variant="tertiary" size="md" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button variant="primary" size="md" onClick={() => void handleSave()} disabled={saving}>
            {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
            <span>{saving ? 'Saving...' : 'Save project settings'}</span>
          </Button>
        </div>
      </div>
    </div>
  );
};
