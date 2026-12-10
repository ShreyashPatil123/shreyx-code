import React from 'react';
import {
  CheckCircle2,
  ChevronDown,
  Clock,
  FolderGit2,
  GitBranch,
  Loader2,
  Plus,
  Settings,
} from 'lucide-react';
import type {
  AgentRole,
  ExecutionEnvironment,
  ReasoningEffort,
  SessionRecord,
} from '../core/types';
import type { EnrichedProjectClient, WorkspaceFileEntry } from '../api/client';
import { TaskComposer, type ComposerModelOption } from './TaskComposer';
import { ProjectIcon } from './ProjectIcon';
import type { SlashCommandDef } from '../utils/workspaceUtils';
import { ActionMenu } from './ui/Controls';

interface HomeViewProps {
  projects: EnrichedProjectClient[];
  activeProject: EnrichedProjectClient;
  activeBranch?: string;
  onSelectProject: (projectId: string) => void;
  onCreateProject?: () => void;
  onOpenProjectSettings?: (project: EnrichedProjectClient) => void;
  onOpenProjectsPage?: () => void;
  recentSessions: SessionRecord[];
  onOpenSession: (sessionId: string) => void;
  prompt: string;
  onPromptChange: (val: string) => void;
  runMode: 'autonomous' | 'plan_only';
  onRunModeChange: (mode: 'autonomous' | 'plan_only') => void;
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
  onCreateProject,
  onOpenProjectSettings,
  onOpenProjectsPage,
  recentSessions,
  onOpenSession,
  prompt,
  onPromptChange,
  runMode,
  onRunModeChange,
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
  const projectSessions = recentSessions.filter((s) => s.projectId === activeProject.id && !s.archived);
  const linkedFolderCount = activeProject.secondaryFolders?.length ?? 0;

  return (
    <div className="flex h-full flex-col overflow-y-auto px-4 sm:px-8">
      <div className="mx-auto flex w-full max-w-[740px] flex-1 flex-col justify-center py-10">
        {/* Clean Prompt-First Heading */}
        <div className="mb-6 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <h1 className="text-[26px] font-semibold tracking-tight text-[var(--sx-text-primary)] leading-tight">
              What are we building?
            </h1>
            <p className="mt-1 text-[13.5px] text-[var(--sx-text-secondary)]">
              Start an autonomous session in{' '}
              <span className="font-medium text-[var(--sx-text-primary)]">{activeProject.name}</span>
              {linkedFolderCount > 0
                ? ` (+${linkedFolderCount} linked ${linkedFolderCount === 1 ? 'folder' : 'folders'})`
                : ''}
              .
            </p>
          </div>

          {/* Interactive Header Project Switcher */}
          <div className="flex items-center gap-2 text-xs">
            <ActionMenu
              align="right"
              widthClassName="w-64"
              triggerLabel={`Active project: ${activeProject.name}`}
              triggerClassName="inline-flex h-8 items-center gap-2 rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] px-2.5 text-[12px] font-medium text-[var(--sx-text-primary)] transition-colors hover:border-[var(--sx-border-strong)] hover:bg-[var(--sx-hover)]"
              trigger={
                <>
                  <ProjectIcon icon={activeProject.icon} color={activeProject.color} size="xs" />
                  <span className="max-w-[140px] truncate">{activeProject.name}</span>
                  <span className="hidden items-center gap-1 font-mono text-[11px] font-normal text-[var(--sx-text-muted)] sm:inline-flex">
                    <GitBranch className="h-3 w-3" aria-hidden="true" />
                    {activeBranch || activeProject.git?.branch || activeProject.defaultBranch}
                  </span>
                  <ChevronDown className="h-3 w-3 shrink-0 text-[var(--sx-text-muted)]" aria-hidden="true" />
                </>
              }
              sections={[
                {
                  id: 'home-projects',
                  label: 'Switch project',
                  items: projects.map((p) => ({
                    id: p.id,
                    label: p.name,
                    description: p.category ? `${p.category} · ${p.rootPath}` : p.rootPath,
                    checked: p.id === activeProject.id,
                    onSelect: () => onSelectProject(p.id),
                  })),
                },
                {
                  id: 'home-project-actions',
                  items: [
                    ...(onCreateProject
                      ? [
                          {
                            id: 'new-project',
                            label: 'New project...',
                            icon: Plus,
                            onSelect: onCreateProject,
                          },
                        ]
                      : []),
                    ...(onOpenProjectSettings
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
          selectedRole={selectedRole}
          onRoleChange={onRoleChange}
          selectedModelOverride={selectedModelOverride}
          onModelOverrideChange={onModelOverrideChange}
          activeAutoModelLabel={activeAutoModelLabel}
          reasoningEffort={reasoningEffort}
          onReasoningEffortChange={onReasoningEffortChange}
          environment={environment}
          onEnvironmentChange={onEnvironmentChange}
          availableModels={availableModels}
          workspaceFiles={workspaceFiles}
          attachedFiles={attachedFiles}
          onAttachFile={onAttachFile}
          onRemoveAttachedFile={onRemoveAttachedFile}
          isRunning={false}
          submitting={submitting}
          onSubmit={onStartNewSessionWithPrompt}
          onSlashAction={onSlashAction}
          onOpenFreeFinder={onOpenFreeFinder}
          onNotify={onNotify}
        />

        {/* Recent Sessions Quick Resume (only shown when real sessions exist for this project) */}
        {projectSessions.length > 0 && (
          <section className="mt-10">
            <div className="mb-2.5 flex items-center justify-between text-xs">
              <h2 className="font-medium text-[var(--sx-text-muted)]">Recent sessions in {activeProject.name}</h2>
              <span className="font-mono text-[11px] text-[var(--sx-text-muted)] tabular-nums">
                {projectSessions.length}
              </span>
            </div>
            <div className="divide-y divide-[var(--sx-border-subtle)] rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)]">
              {projectSessions.slice(0, 4).map((s) => {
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
      </div>
    </div>
  );
};
