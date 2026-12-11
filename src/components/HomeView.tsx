import React from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  FolderGit2,
  FolderOpen,
  FolderPlus,
  GitBranch,
  Loader2,
  Plus,
  Settings,
  Sparkles,
} from 'lucide-react';
import {
  NO_PROJECT_WORKSPACE_ID,
  type AgentRole,
  type ExecutionEnvironment,
  type PermissionMode,
  type ReasoningEffort,
  type SessionRecord,
} from '../core/types';
import type { EnrichedProjectClient, WorkspaceFileEntry } from '../api/client';
import { TaskComposer, type ComposerModelOption } from './TaskComposer';
import { ProjectIcon } from './ProjectIcon';
import type { SlashCommandDef } from '../utils/workspaceUtils';
import { ActionMenu } from './ui/Controls';

interface HomeViewProps {
  projects: EnrichedProjectClient[];
  activeProject: EnrichedProjectClient | null;
  activeBranch?: string;
  onSelectProject: (projectId: string) => void;
  onSelectNoProject?: () => void;
  onCreateProject?: (tab?: 'new_folder' | 'existing_folder' | 'clone_github') => void;
  onOpenProjectSettings?: (project: EnrichedProjectClient) => void;
  onOpenProjectsPage?: () => void;
  recentSessions: SessionRecord[];
  onOpenSession: (sessionId: string) => void;
  prompt: string;
  onPromptChange: (val: string) => void;
  runMode: 'autonomous' | 'plan_only';
  onRunModeChange: (mode: 'autonomous' | 'plan_only') => void;
  permissionMode: PermissionMode;
  onPermissionModeChange: (mode: PermissionMode) => void;
  selectedRole: AgentRole;
  onRoleChange: (role: AgentRole) => void;
  selectedModelOverride: string;
  onModelOverrideChange: (modelId: string) => void;
  activeAutoModelLabel?: string;
  reasoningEffort: ReasoningEffort;
  onReasoningEffortChange: (effort: ReasoningEffort) => void;
  environment: ExecutionEnvironment;
  onEnvironmentChange: (env: ExecutionEnvironment) => void;
  availableModels: ComposerModelOption[];
  workspaceFiles: WorkspaceFileEntry[];
  attachedFiles: string[];
  onAttachFile: (relPath: string) => void;
  onRemoveAttachedFile: (relPath: string) => void;
  submitting: boolean;
  onStartNewSessionWithPrompt: (e: React.FormEvent) => void;
  onSlashAction: (action: SlashCommandDef['action']) => void;
  onOpenFreeFinder?: () => void;
  onNotify: (msg: string, tone?: 'info' | 'error' | 'success') => void;
}

export const HomeView: React.FC<HomeViewProps> = ({
  projects,
  activeProject,
  activeBranch,
  onSelectProject,
  onSelectNoProject,
  onCreateProject,
  onOpenProjectSettings,
  onOpenProjectsPage,
  recentSessions,
  onOpenSession,
  prompt,
  onPromptChange,
  runMode,
  onRunModeChange,
  permissionMode,
  onPermissionModeChange,
  selectedRole,
  onRoleChange,
  selectedModelOverride,
  onModelOverrideChange,
  activeAutoModelLabel,
  reasoningEffort,
  onReasoningEffortChange,
  environment,
  onEnvironmentChange,
  availableModels,
  workspaceFiles,
  attachedFiles,
  onAttachFile,
  onRemoveAttachedFile,
  submitting,
  onStartNewSessionWithPrompt,
  onSlashAction,
  onOpenFreeFinder,
  onNotify,
}) => {
  const targetProjectId = activeProject ? activeProject.id : NO_PROJECT_WORKSPACE_ID;
  const scopedSessions = recentSessions.filter((s) => s.projectId === targetProjectId && !s.archived);
  const linkedFolderCount = activeProject?.secondaryFolders?.length ?? 0;

  return (
    <div className="flex h-full flex-col overflow-y-auto px-4 sm:px-8">
      <div className="mx-auto flex w-full max-w-[740px] flex-1 flex-col justify-center py-10">
        {/* Clean Prompt-First Heading */}
        <div className="mb-6 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <h1 className="text-[26px] font-semibold tracking-tight text-[var(--sx-text-primary)] leading-tight">
              {activeProject ? 'What are we building?' : 'Start chatting — no project needed'}
            </h1>
            <p className="mt-1 text-[13.5px] text-[var(--sx-text-secondary)]">
              {activeProject ? (
                <>
                  Start an autonomous session in{' '}
                  <span className="font-medium text-[var(--sx-text-primary)]">{activeProject.name}</span>
                  {linkedFolderCount > 0
                    ? ` (+${linkedFolderCount} linked ${linkedFolderCount === 1 ? 'folder' : 'folders'})`
                    : ''}
                  .
                </>
              ) : (
                'Ask anything directly, or tell me to create a project folder right from chat.'
              )}
            </p>
          </div>

          {/* Interactive Header Project / No-Project Switcher */}
          <div className="flex items-center gap-2 text-xs">
            <ActionMenu
              align="right"
              widthClassName="w-64"
              triggerLabel={activeProject ? `Active project: ${activeProject.name}` : 'Workspace mode: No project'}
              triggerClassName="inline-flex h-8 items-center gap-2 rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] px-2.5 text-[12px] font-medium text-[var(--sx-text-primary)] transition-colors hover:border-[var(--sx-border-strong)] hover:bg-[var(--sx-hover)]"
              trigger={
                activeProject ? (
                  <>
                    <ProjectIcon icon={activeProject.icon} color={activeProject.color} size="xs" />
                    <span className="max-w-[140px] truncate">{activeProject.name}</span>
                    <span className="hidden items-center gap-1 font-mono text-[11px] font-normal text-[var(--sx-text-muted)] sm:inline-flex">
                      <GitBranch className="h-3 w-3" aria-hidden="true" />
                      {activeBranch || activeProject.git?.branch || activeProject.defaultBranch}
                    </span>
                    <ChevronDown className="h-3 w-3 shrink-0 text-[var(--sx-text-muted)]" aria-hidden="true" />
                  </>
                ) : (
                  <>
                    <Sparkles className="h-3.5 w-3.5 shrink-0 text-[var(--sx-accent)]" aria-hidden="true" />
                    <span>No project</span>
                    <ChevronDown className="h-3 w-3 shrink-0 text-[var(--sx-text-muted)]" aria-hidden="true" />
                  </>
                )
              }
              sections={[
                {
                  id: 'home-no-project',
                  label: 'Workspace mode',
                  items: [
                    ...(onSelectNoProject
                      ? [
                          {
                            id: 'no-project-mode',
                            label: 'No project',
                            description: 'Chat directly and create a folder later',
                            icon: Sparkles,
                            checked: !activeProject,
                            onSelect: onSelectNoProject,
                          },
                        ]
                      : []),
                  ],
                },
                ...(projects.length > 0
                  ? [
                      {
                        id: 'home-projects',
                        label: 'Switch project',
                        items: projects.map((p) => ({
                          id: p.id,
                          label: p.name,
                          description: p.category ? `${p.category} · ${p.rootPath}` : p.rootPath,
                          checked: p.id === activeProject?.id,
                          onSelect: () => onSelectProject(p.id),
                        })),
                      },
                    ]
                  : []),
                {
                  id: 'home-project-actions',
                  items: [
                    ...(onCreateProject
                      ? [
                          {
                            id: 'open-folder',
                            label: 'Open folder...',
                            icon: FolderOpen,
                            onSelect: () => onCreateProject('existing_folder'),
                          },
                          {
                            id: 'new-project',
                            label: 'New project...',
                            icon: Plus,
                            onSelect: () => onCreateProject('new_folder'),
                          },
                          {
                            id: 'clone-repo',
                            label: 'Clone repository...',
                            icon: FolderGit2,
                            onSelect: () => onCreateProject('clone_github'),
                          },
                        ]
                      : []),
                    ...(activeProject && onOpenProjectSettings
                      ? [
                          {
                            id: 'project-settings',
                            label: `${activeProject.name} settings`,
                            icon: Settings,
                            onSelect: () => onOpenProjectSettings(activeProject),
                          },
                        ]
                      : []),
                    ...(onOpenProjectsPage
                      ? [
                          {
                            id: 'manage-projects',
                            label: 'Manage all projects',
                            icon: FolderGit2,
                            onSelect: onOpenProjectsPage,
                          },
                        ]
                      : []),
                  ],
                },
              ]}
            />
          </div>
        </div>

        {/* Centerpiece Floating Task Composer */}
        <TaskComposer
          variant="hero"
          prompt={prompt}
          onPromptChange={onPromptChange}
          runMode={runMode}
          onRunModeChange={onRunModeChange}
          permissionMode={permissionMode}
          onPermissionModeChange={onPermissionModeChange}
          selectedRole={selectedRole}
          onRoleChange={onRoleChange}
          selectedModelOverride={selectedModelOverride}
          onModelOverrideChange={onModelOverrideChange}
          activeAutoModelLabel={activeAutoModelLabel}
          reasoningEffort={reasoningEffort}
          onReasoningEffortChange={onReasoningEffortChange}
          environment={activeProject ? environment : 'local'}
          onEnvironmentChange={onEnvironmentChange}
          availableModels={availableModels}
          workspaceFiles={activeProject ? workspaceFiles : []}
          attachedFiles={activeProject ? attachedFiles : []}
          onAttachFile={onAttachFile}
          onRemoveAttachedFile={onRemoveAttachedFile}
          isRunning={false}
          submitting={submitting}
          onSubmit={onStartNewSessionWithPrompt}
          onSlashAction={onSlashAction}
          onOpenFreeFinder={onOpenFreeFinder}
          onNotify={onNotify}
        />

        {/* Quick Workspace Actions in No-Project Mode (non-blocking, Antigravity style) */}
        {!activeProject && onCreateProject && (
          <div className="mt-4 flex flex-wrap items-center justify-between gap-2 text-[12px]">
            <span className="text-[var(--sx-text-muted)]">
              Tip: Ask in chat like{' '}
              <button
                type="button"
                onClick={() => onPromptChange('Create a new project folder called my-app and scaffold a clean starter project.')}
                className="font-mono text-[11.5px] text-[var(--sx-text-secondary)] underline decoration-[var(--sx-border-strong)] underline-offset-2 hover:text-[var(--sx-text-primary)]"
              >
                &ldquo;Create a folder called my-app...&rdquo;
              </button>
            </span>
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => onCreateProject('existing_folder')}
                className="inline-flex h-7 items-center gap-1.5 rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] px-2.5 text-[11.5px] text-[var(--sx-text-secondary)] transition-colors hover:border-[var(--sx-border-strong)] hover:bg-[var(--sx-hover)] hover:text-[var(--sx-text-primary)]"
              >
                <FolderOpen className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Open folder</span>
              </button>
              <button
                type="button"
                onClick={() => onCreateProject('new_folder')}
                className="inline-flex h-7 items-center gap-1.5 rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] px-2.5 text-[11.5px] text-[var(--sx-text-secondary)] transition-colors hover:border-[var(--sx-border-strong)] hover:bg-[var(--sx-hover)] hover:text-[var(--sx-text-primary)]"
              >
                <FolderPlus className="h-3.5 w-3.5" aria-hidden="true" />
                <span>New project</span>
              </button>
              <button
                type="button"
                onClick={() => onCreateProject('clone_github')}
                className="inline-flex h-7 items-center gap-1.5 rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] px-2.5 text-[11.5px] text-[var(--sx-text-secondary)] transition-colors hover:border-[var(--sx-border-strong)] hover:bg-[var(--sx-hover)] hover:text-[var(--sx-text-primary)]"
              >
                <FolderGit2 className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Clone repo</span>
              </button>
            </div>
          </div>
        )}

        {/* Recent Sessions Quick Resume */}
        {scopedSessions.length > 0 && (
          <section className="mt-9">
            <div className="mb-2.5 flex items-center justify-between text-xs">
              <h2 className="font-medium text-[var(--sx-text-muted)]">
                {activeProject ? `Recent sessions in ${activeProject.name}` : 'Recent No-Project chats'}
              </h2>
              <span className="font-mono text-[11px] text-[var(--sx-text-muted)] tabular-nums">
                {scopedSessions.length}
              </span>
            </div>
            <div className="divide-y divide-[var(--sx-border-subtle)] rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)]">
              {scopedSessions.slice(0, 4).map((s) => {
                const isDone = s.status === 'completed';
                const isActive = !['idle', 'completed', 'failed', 'cancelled', 'paused'].includes(s.status);
                return (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => onOpenSession(s.id)}
                    className="flex w-full items-center justify-between gap-4 px-3.5 py-2.5 text-left text-xs hover:bg-[var(--sx-hover)]/60 transition-colors"
                  >
                    <span className="flex items-center gap-2.5 min-w-0">
                      {isDone ? (
                        <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[var(--sx-success)]" aria-hidden="true" />
                      ) : isActive ? (
                        <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--sx-info)]" aria-hidden="true" />
                      ) : (
                        <Clock className="h-3.5 w-3.5 shrink-0 text-[var(--sx-text-muted)]" aria-hidden="true" />
                      )}
                      <span className="truncate font-medium text-[var(--sx-text-primary)]">{s.title}</span>
                    </span>
                    <span className="flex items-center gap-2 font-mono text-[11px] text-[var(--sx-text-muted)] shrink-0 tabular-nums">
                      {s.executionTarget === 'worktree' && <span>worktree ·</span>}
                      <span className="capitalize">{s.status.replace('_', ' ')}</span>
                      <span aria-hidden="true">·</span>
                      <span>{s.iterationCount} iter</span>
                    </span>
                  </button>
                );
              })}
            </div>
          </section>
        )}

        {/* Recent Projects quick switch when in No-Project mode */}
        {!activeProject && projects.length > 0 && (
          <section className="mt-7">
            <div className="mb-2.5 flex items-center justify-between text-xs">
              <h2 className="font-medium text-[var(--sx-text-muted)]">Recent projects</h2>
              <span className="font-mono text-[11px] text-[var(--sx-text-muted)] tabular-nums">
                {projects.length}
              </span>
            </div>
            <div className="divide-y divide-[var(--sx-border-subtle)] rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)]">
              {projects.slice(0, 5).map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => onSelectProject(p.id)}
                  className="flex w-full items-center justify-between gap-3 px-3.5 py-2.5 text-left transition-colors hover:bg-[var(--sx-hover)]/60"
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <ProjectIcon icon={p.icon} color={p.color} size="xs" />
                    <div className="min-w-0">
                      <div className="truncate text-[12.5px] font-medium text-[var(--sx-text-primary)]">
                        {p.name}
                      </div>
                      <div className="truncate font-mono text-[11px] text-[var(--sx-text-muted)]">
                        {p.rootPath}
                      </div>
                    </div>
                  </div>
                  <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--sx-text-muted)]" />
                </button>
              ))}
            </div>
          </section>
        )}
      </div>
    </div>
  );
};
