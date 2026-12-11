import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Bot,
  CheckCircle2,
  ChevronDown,
  FileCode2,
  FileDiff,
  FileText,
  GitBranch,
  Globe,
  History,
  ListChecks,
  Loader2,
  MessageSquare,
  MoreHorizontal,
  PanelLeft,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Settings,
  SlidersHorizontal,
  Square,
  Terminal,
  Trash2,
  X,
  FolderGit2,
  FolderOpen,
  FolderPlus,
  Sparkles,
} from 'lucide-react';
import {
  isNoProjectId,
  type AgentRole,
  type ApprovalRequest,
  type ApprovalScopeMode,
  type ArtifactRecord,
  type ArtifactReviewAction,
  type ExecutionEnvironment,
  type PermissionMode,
  type QuestionAnswerItem,
  type ReasoningEffort,
  type SessionMessage,
  type SessionRecord,
  type SubagentRun,
  type UserQuestionRequest,
} from '../core/types';
import { api, type EnrichedProjectClient, type WorkspaceFileEntry, type WorkspaceGitResponse } from '../api/client';
import {
  ecosystemApi,
  type BrowserPreviewEvent,
  type LiveCommandProgressEvent,
  type LiveFileActivityEvent,
  type LiveProgressItem,
  type LiveSessionSnapshot,
} from '../api/ecosystemClient';
import { ActivityStream, type ConversationDensity } from './ActivityStream';
import { ArtifactPreviewPane } from './ArtifactPreviewPane';
import { TaskComposer, type ComposerModelOption } from './TaskComposer';
import { CodeReviewPane } from './CodeReviewPane';
import { EditorPane, type LiveEditorFileUpdate } from './EditorPane';
import { TerminalPane, type TerminalEntry } from './TerminalPane';
import { BrowserPreviewPane } from './BrowserPreviewPane';
import { MultiAgentPane } from './MultiAgentPane';
import { ProjectIcon } from './ProjectIcon';
import { ProjectProgressBar } from './ProjectProgressBar';
import { WorkspaceApprovalBar } from './WorkspaceApprovalBar';
import { WorkspaceQuestionDock } from './WorkspaceQuestionDock';
import { ActionMenu, Button, SegmentedTabs } from './ui/Controls';
import { clampPaneWidth, clampTerminalHeight, type SlashCommandDef } from '../utils/workspaceUtils';

export type DockPaneId = 'plan' | 'agents' | 'review' | 'editor' | 'terminal' | 'browser' | 'artifact';
type WorkspaceTabId = 'chat' | 'agents' | 'artifact' | 'editor' | 'terminal' | 'browser' | 'review';

interface WorkspaceViewProps {
  project: EnrichedProjectClient;
  projects?: EnrichedProjectClient[];
  onSelectProject?: (projectId: string) => void;
  onAttachProjectToSession?: (projectId: string) => void;
  onCreateProject?: (tab?: 'new_folder' | 'existing_folder' | 'clone_github') => void;
  onCreateFolderForSession?: (tab?: 'new_folder' | 'existing_folder' | 'clone_github') => void;
  onProjectSwitched?: (info: { projectId: string; projectName: string; rootPath: string }) => void;
  onOpenProjectSettings?: (project: EnrichedProjectClient) => void;
  onOpenProjectsPage?: () => void;
  session: SessionRecord;
  messages: SessionMessage[];
  approvals: ApprovalRequest[];
  questions?: UserQuestionRequest[];
  artifacts?: ArtifactRecord[];
  subagents: SubagentRun[];
  totalMessageCount?: number;
  hasEarlierMessages?: boolean;
  onLoadEarlierMessages?: () => void;
  backups: Array<{ relativePath: string; timestamp: string }>;
  isRunning: boolean;
  gitState: WorkspaceGitResponse | null;
  currentDir: string;
  workspaceEntries: WorkspaceFileEntry[];
  allWorkspaceFiles: WorkspaceFileEntry[];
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
  attachedFiles: string[];
  onAttachFile: (relPath: string) => void;
  onRemoveAttachedFile: (relPath: string) => void;
  submitting: boolean;
  onSubmitPrompt: (e: React.FormEvent) => void;
  onQuickPrompt: (promptText: string) => void;
  onRetryContinue?: (promptText: string) => void;
  onPauseRun: () => void;
  onResumeRun: () => void;
  onCancelRun: () => void;
  onDeleteSession: () => void;
  onRedirectRun: (instruction: string) => Promise<void>;
  onResolveApproval: (
    approvalId: string,
    decision: 'approved' | 'denied',
    options?: { scopeMode?: ApprovalScopeMode }
  ) => Promise<{
    ok: boolean;
    message: string;
    toolOutput?: string;
    toolOk?: boolean;
    command?: string;
    resumed?: boolean;
    scopedPermissionSaved?: boolean;
  } | void> | void;
  onAnswerQuestion?: (
    requestId: string,
    answers: QuestionAnswerItem[],
    options?: { skipped?: boolean }
  ) => Promise<void> | void;
  onSpawnSubagent: (role: AgentRole, task: string) => Promise<void>;
  onCancelSubagent: (id: string) => Promise<void>;
  onRetrySubagent?: (id: string) => Promise<void>;
  onNavigateDir: (dir: string) => void;
  onRefreshWorkspaceFiles?: () => void;
  onRefreshGit: () => void;
  onCreateCheckpoint: () => void;
  onRollbackFile: (relPath: string) => void;
  onSlashAction: (action: SlashCommandDef['action']) => void;
  onOpenFreeFinder?: () => void;
  onNotify: (msg: string, tone?: 'info' | 'error' | 'success') => void;
  activeRightPane: DockPaneId | null;
  onChangeRightPane: (pane: DockPaneId | null) => void;
  activeEditorFile: string | null;
  onChangeEditorFile: (relPath: string | null) => void;
  sidebarCollapsed: boolean;
  onToggleSidebar: () => void;
  liveSnapshot?: LiveSessionSnapshot;
  onSessionRefresh?: () => void;
}

const DENSITY_ORDER: ConversationDensity[] = ['summary', 'normal', 'verbose'];

const PANE_META: Record<
  DockPaneId,
  { label: string; icon: React.ComponentType<{ className?: string }> }
> = {
  plan: { label: 'Execution Plan', icon: ListChecks },
  agents: { label: 'Parallel Agents', icon: Bot },
  review: { label: 'Code Review', icon: FileDiff },
  editor: { label: 'Editor', icon: FileCode2 },
  terminal: { label: 'Terminal', icon: Terminal },
  browser: { label: 'Browser Preview', icon: Globe },
  artifact: { label: 'Artifact Preview', icon: FileText },
};

export const WorkspaceView: React.FC<WorkspaceViewProps> = ({
  project,
  projects = [],
  onSelectProject,
  onAttachProjectToSession,
  onCreateProject,
  onCreateFolderForSession,
  onProjectSwitched,
  onOpenProjectSettings,
  onOpenProjectsPage,
  session,
  messages,
  approvals,
  questions = [],
  artifacts = [],
  subagents,
  totalMessageCount,
  hasEarlierMessages = false,
  onLoadEarlierMessages,
  backups,
  isRunning,
  gitState,
  currentDir,
  workspaceEntries,
  allWorkspaceFiles,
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
  attachedFiles,
  onAttachFile,
  onRemoveAttachedFile,
  submitting,
  onSubmitPrompt,
  onQuickPrompt,
  onRetryContinue,
  onPauseRun,
  onResumeRun,
  onCancelRun,
  onDeleteSession,
  onRedirectRun,
  onResolveApproval,
  onAnswerQuestion,
  onSpawnSubagent,
  onCancelSubagent,
  onRetrySubagent,
  onNavigateDir,
  onRefreshWorkspaceFiles,
  onRefreshGit,
  onCreateCheckpoint,
  onRollbackFile,
  onSlashAction,
  onOpenFreeFinder,
  onNotify,
  activeRightPane,
  onChangeRightPane,
  activeEditorFile,
  onChangeEditorFile,
  sidebarCollapsed,
  onToggleSidebar,
  liveSnapshot,
  onSessionRefresh,
}) => {
  const [density, setDensity] = useState<ConversationDensity>('normal');
  const [sideChatOpen, setSideChatOpen] = useState(false);
  const [sideChatInput, setSideChatInput] = useState('');
  const [sideChatNotes, setSideChatNotes] = useState<Array<{ id: string; text: string; sent: boolean }>>([]);

  const [rightPaneWidth, setRightPaneWidth] = useState(520);
  const [rightPaneMaximized, setRightPaneMaximized] = useState(false);
  const [openArtifactTabIds, setOpenArtifactTabIds] = useState<string[]>([]);
  const [activeArtifactId, setActiveArtifactId] = useState<string | null>(null);
  const [dismissedSettledApprovalId, setDismissedSettledApprovalId] = useState<string | null>(null);

  const [viewportWidth, setViewportWidth] = useState(
    typeof window !== 'undefined' ? window.innerWidth : 1440
  );
  const [terminalDock, setTerminalDock] = useState<'right' | 'bottom'>('right');
  const [bottomTerminalOpen, setBottomTerminalOpen] = useState(false);
  const [bottomTerminalHeight, setBottomTerminalHeight] = useState(230);
  const [terminalEntries, setTerminalEntries] = useState<TerminalEntry[]>([]);

  const [selectedSubagentId, setSelectedSubagentId] = useState<string | null>(null);
  const [mobileView, setMobileView] = useState<'chat' | 'pane'>('chat');

  // Restore per-session Artifact Preview panel state (open tabs, active artifact, width, maximized)
  useEffect(() => {
    setDismissedSettledApprovalId(null);
    try {
      const raw = window.localStorage.getItem(`shreyx:artifact-pane:${session.id}`);
      if (raw) {
        const parsed = JSON.parse(raw) as {
          openTabIds?: string[];
          activeArtifactId?: string | null;
          rightPaneWidth?: number;
          maximized?: boolean;
        };
        setOpenArtifactTabIds(Array.isArray(parsed.openTabIds) ? parsed.openTabIds : []);
        setActiveArtifactId(typeof parsed.activeArtifactId === 'string' ? parsed.activeArtifactId : null);
        if (typeof parsed.rightPaneWidth === 'number' && parsed.rightPaneWidth >= 320) {
          setRightPaneWidth(parsed.rightPaneWidth);
        }
        setRightPaneMaximized(Boolean(parsed.maximized));
        return;
      }
    } catch {
      // ignore storage errors
    }
    setOpenArtifactTabIds([]);
    setActiveArtifactId(null);
    setRightPaneMaximized(false);
  }, [session.id]);

  // Persist per-session Artifact Preview state
  useEffect(() => {
    try {
      window.localStorage.setItem(
        `shreyx:artifact-pane:${session.id}`,
        JSON.stringify({
          openTabIds: openArtifactTabIds,
          activeArtifactId,
          rightPaneWidth,
          maximized: rightPaneMaximized,
        })
      );
    } catch {
      // ignore storage errors
    }
  }, [session.id, openArtifactTabIds, activeArtifactId, rightPaneWidth, rightPaneMaximized]);

  // Keep artifact tab list synchronized when artifacts load or update
  useEffect(() => {
    if (artifacts.length === 0) return;
    const validIds = new Set(artifacts.map((a) => a.id));
    setOpenArtifactTabIds((prev) => {
      const filtered = prev.filter((id) => validIds.has(id));
      if (filtered.length > 0) return filtered;
      return [artifacts[0].id];
    });
    setActiveArtifactId((prev) => (prev && validIds.has(prev) ? prev : artifacts[0].id));
  }, [artifacts]);

  const onChangeRightPaneRef = useRef(onChangeRightPane);
  onChangeRightPaneRef.current = onChangeRightPane;
  const activeRightPaneRef = useRef(activeRightPane);
  activeRightPaneRef.current = activeRightPane;
  const onChangeEditorFileRef = useRef(onChangeEditorFile);
  onChangeEditorFileRef.current = onChangeEditorFile;
  const onRefreshWorkspaceFilesRef = useRef(onRefreshWorkspaceFiles);
  onRefreshWorkspaceFilesRef.current = onRefreshWorkspaceFiles;
  const onRefreshGitRef = useRef(onRefreshGit);
  onRefreshGitRef.current = onRefreshGit;

  // Real-time Editor sync state: follows agent writes/edits live as they happen
  const [liveFollowEditor, setLiveFollowEditor] = useState(true);
  const liveFollowEditorRef = useRef(liveFollowEditor);
  liveFollowEditorRef.current = liveFollowEditor;
  const editorDirtyRef = useRef(false);
  const [liveFileUpdate, setLiveFileUpdate] = useState<LiveEditorFileUpdate | null>(null);
  const liveFileRevRef = useRef(0);

  // Phase 5 Live Agent Experience state fed by SSE `/api/sessions/:id/stream`
  const [liveProgress, setLiveProgress] = useState<LiveProgressItem[]>(liveSnapshot?.progress ?? []);
  const [liveFileActivities, setLiveFileActivities] = useState<LiveFileActivityEvent[]>(
    liveSnapshot?.fileActivities ?? []
  );
  const [activeCommand, setActiveCommand] = useState<LiveCommandProgressEvent | null>(
    liveSnapshot?.activeCommand ?? null
  );
  const [browserPreview, setBrowserPreview] = useState<BrowserPreviewEvent | null>(
    liveSnapshot?.browserPreview ?? null
  );
  const commandClearTimerRef = useRef<number | null>(null);
  const [streamingAnswer, setStreamingAnswer] = useState<LiveSessionSnapshot['streamingAnswer']>(
    liveSnapshot?.streamingAnswer ?? {
      active: false,
      text: '',
      modelUsed: null,
      streamed: false,
      aborted: false,
    }
  );
  const [streamingThought, setStreamingThought] = useState<NonNullable<LiveSessionSnapshot['streamingThought']>>(
    liveSnapshot?.streamingThought ?? {
      active: false,
      text: '',
      startedAt: null,
      durationMs: null,
      modelUsed: null,
    }
  );
  const [liveSubagentMap, setLiveSubagentMap] = useState<Record<string, SubagentRun>>({});
  const [recentMergeSummaries, setRecentMergeSummaries] = useState<
    Array<{ batchId: string; summary: string; changedFiles: string[]; passedChecks: number; totalChecks: number }>
  >([]);
  const [sseConnected, setSseConnected] = useState(false);

  const mergedSubagents = useMemo(() => {
    const map = new Map<string, SubagentRun>();
    for (const s of subagents) map.set(s.id, s);
    for (const [id, live] of Object.entries(liveSubagentMap)) {
      const prev = map.get(id);
      if (!prev || new Date(live.updatedAt).getTime() >= new Date(prev.updatedAt).getTime()) {
        map.set(id, live);
      }
    }
    return Array.from(map.values()).sort(
      (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
    );
  }, [subagents, liveSubagentMap]);

  const streamEndRef = useRef<HTMLDivElement>(null);
  const draggingRef = useRef<'right' | 'bottom' | null>(null);
  const onSessionRefreshRef = useRef(onSessionRefresh);
  onSessionRefreshRef.current = onSessionRefresh;
  const onProjectSwitchedRef = useRef(onProjectSwitched);
  onProjectSwitchedRef.current = onProjectSwitched;
  const isNoProject = isNoProjectId(project.id);

  // Hydrate initial live snapshot when switching sessions
  useEffect(() => {
    setLiveFileUpdate(null);
    setLiveSubagentMap({});
    setRecentMergeSummaries([]);
    setLiveProgress(liveSnapshot?.progress ?? []);
    setLiveFileActivities(liveSnapshot?.fileActivities ?? []);
    setActiveCommand(liveSnapshot?.activeCommand ?? null);
    setBrowserPreview(liveSnapshot?.browserPreview ?? null);
    setStreamingAnswer(
      liveSnapshot?.streamingAnswer ?? {
        active: false,
        text: '',
        modelUsed: null,
        streamed: false,
        aborted: false,
      }
    );
    setStreamingThought(
      liveSnapshot?.streamingThought ?? {
        active: false,
        text: '',
        startedAt: null,
        durationMs: null,
        modelUsed: null,
      }
    );
    // Also check if a managed preview server is already running for this session
    let cancelled = false;
    ecosystemApi
      .getSessionPreview(session.id)
      .then((res) => {
        if (!cancelled && res.preview) {
          setBrowserPreview(res.preview);
        }
      })
      .catch(() => {
        // non-fatal
      });
    return () => {
      cancelled = true;
      if (commandClearTimerRef.current) {
        window.clearTimeout(commandClearTimerRef.current);
        commandClearTimerRef.current = null;
      }
    };
  }, [session.id]);

  // Safety guard: never leave active streaming/thinking indicators stuck after a run finishes or errors
  useEffect(() => {
    if (!isRunning) {
      setStreamingAnswer((prev) =>
        prev.active ? { ...prev, active: false, text: prev.aborted ? prev.text : '' } : prev
      );
      setStreamingThought((prev) => (prev.active ? { ...prev, active: false } : prev));
    }
  }, [isRunning]);

  // Subscribe to real SSE stream (server emits JSON envelopes on default `message` event)
  useEffect(() => {
    if (typeof EventSource === 'undefined') return;
    const es = new EventSource(`/api/sessions/${encodeURIComponent(session.id)}/stream`, {
      withCredentials: true,
    });

    let pendingThoughtDelta = '';
    let pendingThoughtModel: string | null | undefined;
    let thoughtFlushTimer: number | null = null;

    let pendingAnswerDelta = '';
    let pendingAnswerModel: string | null | undefined;
    let answerFlushTimer: number | null = null;

    let sessionRefreshTimer: number | null = null;
    let workspaceRefreshTimer: number | null = null;

    const flushThoughtDelta = () => {
      if (thoughtFlushTimer !== null) {
        window.clearTimeout(thoughtFlushTimer);
        thoughtFlushTimer = null;
      }
      if (!pendingThoughtDelta) return;
      const chunk = pendingThoughtDelta;
      const mdl = pendingThoughtModel;
      pendingThoughtDelta = '';
      setStreamingThought((prev) => ({
        ...prev,
        active: true,
        text: prev.text + chunk,
        modelUsed: mdl ?? prev.modelUsed,
      }));
    };

    const flushAnswerDelta = () => {
      if (answerFlushTimer !== null) {
        window.clearTimeout(answerFlushTimer);
        answerFlushTimer = null;
      }
      if (!pendingAnswerDelta) return;
      const chunk = pendingAnswerDelta;
      const mdl = pendingAnswerModel;
      pendingAnswerDelta = '';
      setStreamingAnswer((prev) => ({
        ...prev,
        active: true,
        streamed: true,
        modelUsed: mdl ?? prev.modelUsed,
        text: prev.text + chunk,
      }));
    };

    const scheduleSessionRefresh = (immediate = false) => {
      if (immediate) {
        if (sessionRefreshTimer !== null) {
          window.clearTimeout(sessionRefreshTimer);
          sessionRefreshTimer = null;
        }
        onSessionRefreshRef.current?.();
        return;
      }
      if (sessionRefreshTimer !== null) return;
      sessionRefreshTimer = window.setTimeout(() => {
        sessionRefreshTimer = null;
        onSessionRefreshRef.current?.();
      }, 350);
    };

    const scheduleWorkspaceRefresh = () => {
      if (workspaceRefreshTimer !== null) return;
      workspaceRefreshTimer = window.setTimeout(() => {
        workspaceRefreshTimer = null;
        onRefreshWorkspaceFilesRef.current?.();
        onRefreshGitRef.current?.();
      }, 750);
    };

    es.onopen = () => setSseConnected(true);
    es.onerror = () => setSseConnected(false);

    es.onmessage = (ev) => {
      let envelope: { type?: string; phase?: string; payload?: unknown } | null = null;
      try {
        envelope = JSON.parse(ev.data) as { type?: string; phase?: string; payload?: unknown };
      } catch {
        return;
      }
      if (!envelope || !envelope.type) return;

      switch (envelope.type) {
        case 'snapshot': {
          const snap = envelope.payload as LiveSessionSnapshot | undefined;
          if (!snap) return;
          setLiveProgress(snap.progress ?? []);
          setLiveFileActivities(snap.fileActivities ?? []);
          if (snap.activeCommand !== undefined) {
            setActiveCommand(snap.activeCommand ?? null);
          }
          if (snap.browserPreview) {
            setBrowserPreview(snap.browserPreview);
          }
          if (snap.streamingAnswer) {
            setStreamingAnswer(
              snap.running ? snap.streamingAnswer : { ...snap.streamingAnswer, active: false }
            );
          }
          if (snap.streamingThought) {
            setStreamingThought(
              snap.running ? snap.streamingThought : { ...snap.streamingThought, active: false }
            );
          }
          break;
        }
        case 'phase': {
          if (envelope.phase === 'understand') {
            pendingThoughtDelta = '';
            pendingAnswerDelta = '';
            setLiveProgress([]);
            setLiveFileActivities([]);
            setStreamingAnswer({
              active: false,
              text: '',
              modelUsed: null,
              streamed: false,
              aborted: false,
            });
            setStreamingThought({
              active: false,
              text: '',
              startedAt: null,
              durationMs: null,
              modelUsed: null,
            });
          }
          scheduleSessionRefresh(false);
          break;
        }
        case 'progress_update': {
          const item = envelope.payload as LiveProgressItem | undefined;
          if (!item) return;
          setLiveProgress((prev) => [...prev.slice(-40), item]);
          break;
        }
        case 'file_activity': {
          const act = envelope.payload as LiveFileActivityEvent | undefined;
          if (!act) return;
          const { content: writtenContent, ...metaAct } = act;
          setLiveFileActivities((prev) => {
            const idx = prev.findIndex((p) => p.id === metaAct.id);
            if (idx >= 0) {
              const copy = prev.slice();
              copy[idx] = metaAct;
              return copy;
            }
            return [...prev.slice(-40), metaAct];
          });

          // Real-time Editor & File Explorer sync whenever the agent writes, edits, or deletes a workspace file
          if (
            act.status === 'completed' &&
            Boolean(act.diffAvailable) &&
            act.relativePath &&
            (act.operation === 'creating' || act.operation === 'editing' || act.operation === 'deleting')
          ) {
            const revision = ++liveFileRevRef.current;
            setLiveFileUpdate({
              path: act.relativePath,
              content: writtenContent,
              revision,
              operation: act.operation,
            });
            scheduleWorkspaceRefresh();
            if (act.operation !== 'deleting' && liveFollowEditorRef.current && !editorDirtyRef.current) {
              onChangeEditorFileRef.current(act.relativePath);
              if (activeRightPaneRef.current === null) {
                onChangeRightPaneRef.current('editor');
              }
            }
          }
          break;
        }
        case 'thought_start': {
          pendingThoughtDelta = '';
          const payload = (envelope.payload ?? {}) as { modelUsed?: string | null; startedAt?: string | null };
          setStreamingThought({
            active: true,
            text: '',
            startedAt: payload.startedAt ?? new Date().toISOString(),
            durationMs: null,
            modelUsed: payload.modelUsed ?? null,
          });
          break;
        }
        case 'thought_delta': {
          const payload = (envelope.payload ?? {}) as { delta?: string; modelUsed?: string | null };
          if (!payload.delta) return;
          pendingThoughtDelta += payload.delta;
          pendingThoughtModel = payload.modelUsed ?? pendingThoughtModel;
          if (thoughtFlushTimer === null) {
            thoughtFlushTimer = window.setTimeout(flushThoughtDelta, 50);
          }
          break;
        }
        case 'thought_done': {
          flushThoughtDelta();
          const payload = (envelope.payload ?? {}) as {
            text?: string;
            durationMs?: number | null;
            modelUsed?: string | null;
          };
          setStreamingThought((prev) => ({
            active: false,
            text: payload.text !== undefined ? payload.text : prev.text,
            startedAt: prev.startedAt,
            durationMs: payload.durationMs ?? prev.durationMs,
            modelUsed: payload.modelUsed ?? prev.modelUsed,
          }));
          break;
        }
        case 'answer_start': {
          flushThoughtDelta();
          pendingAnswerDelta = '';
          const payload = (envelope.payload ?? {}) as { modelUsed?: string | null };
          setStreamingThought((prev) => (prev.active ? { ...prev, active: false } : prev));
          setStreamingAnswer({
            active: true,
            text: '',
            modelUsed: payload.modelUsed ?? null,
            streamed: true,
            aborted: false,
          });
          break;
        }
        case 'answer_delta': {
          const payload = (envelope.payload ?? {}) as { delta?: string; modelUsed?: string | null };
          if (!payload.delta) return;
          pendingAnswerDelta += payload.delta;
          pendingAnswerModel = payload.modelUsed ?? pendingAnswerModel;
          if (answerFlushTimer === null) {
            answerFlushTimer = window.setTimeout(flushAnswerDelta, 50);
          }
          break;
        }
        case 'answer_done': {
          flushAnswerDelta();
          const payload = (envelope.payload ?? {}) as { modelUsed?: string | null; streamed?: boolean };
          setStreamingAnswer({
            active: false,
            text: '',
            modelUsed: payload.modelUsed ?? null,
            streamed: Boolean(payload.streamed),
            aborted: false,
          });
          setStreamingThought((prev) => ({ ...prev, active: false }));
          scheduleSessionRefresh(true);
          break;
        }
        case 'answer_aborted': {
          flushAnswerDelta();
          const payload = (envelope.payload ?? {}) as { partialText?: string; modelUsed?: string | null };
          setStreamingAnswer((prev) => ({
            active: false,
            text: payload.partialText ?? prev.text,
            modelUsed: payload.modelUsed ?? prev.modelUsed,
            streamed: prev.streamed,
            aborted: true,
          }));
          setStreamingThought((prev) => ({ ...prev, active: false }));
          scheduleSessionRefresh(true);
          break;
        }
        case 'project_switched': {
          const payload = (envelope.payload ?? {}) as {
            projectId?: string;
            projectName?: string;
            rootPath?: string;
          };
          if (payload.projectId) {
            onProjectSwitchedRef.current?.({
              projectId: payload.projectId,
              projectName: payload.projectName || 'Project',
              rootPath: payload.rootPath || '',
            });
          }
          scheduleSessionRefresh(true);
          break;
        }
        case 'error':
        case 'completed':
        case 'cancelled':
        case 'approval_required':
        case 'question_required': {
          flushThoughtDelta();
          flushAnswerDelta();
          setStreamingAnswer((prev) => ({
            ...prev,
            active: false,
            text: prev.aborted ? prev.text : '',
          }));
          setStreamingThought((prev) => ({ ...prev, active: false }));
          scheduleSessionRefresh(true);
          break;
        }
        case 'artifact_created':
        case 'artifact_updated': {
          const payload = (envelope.payload ?? {}) as { artifactId?: string; id?: string };
          const aid = payload.artifactId ?? payload.id;
          if (aid) {
            setOpenArtifactTabIds((prev) => (prev.includes(aid) ? prev : [...prev, aid]));
            setActiveArtifactId(aid);
            if (envelope.type === 'artifact_created') {
              onChangeRightPaneRef.current('artifact');
            }
          }
          scheduleSessionRefresh(false);
          break;
        }
        case 'command_progress': {
          const cmd = envelope.payload as LiveCommandProgressEvent | undefined;
          if (!cmd) return;
          if (commandClearTimerRef.current) {
            window.clearTimeout(commandClearTimerRef.current);
            commandClearTimerRef.current = null;
          }
          setActiveCommand(cmd);
          if (cmd.status === 'completed' || cmd.status === 'failed') {
            commandClearTimerRef.current = window.setTimeout(() => {
              setActiveCommand((cur) =>
                cur && cur.id === cmd.id && (cur.status === 'completed' || cur.status === 'failed')
                  ? null
                  : cur
              );
              commandClearTimerRef.current = null;
            }, 8000);
          }
          break;
        }
        case 'browser_preview': {
          const preview = envelope.payload as BrowserPreviewEvent | undefined;
          if (!preview) return;
          setBrowserPreview(preview);
          if (preview.status === 'running' || preview.status === 'starting') {
            setRightPaneMaximized(false);
            onChangeRightPaneRef.current('browser');
            setMobileView('pane');
          }
          break;
        }
        case 'subagent_updated': {
          const sub = envelope.payload as SubagentRun | undefined;
          if (!sub || !sub.id) return;
          setLiveSubagentMap((prev) => ({ ...prev, [sub.id]: sub }));
          if (sub.status === 'completed' || sub.status === 'failed' || sub.status === 'cancelled') {
            scheduleWorkspaceRefresh();
            scheduleSessionRefresh(false);
          }
          break;
        }
        case 'subagent_merged': {
          const m = envelope.payload as
            | { batchId?: string; summary?: string; changedFiles?: string[]; passedChecks?: number; totalChecks?: number }
            | undefined;
          if (m?.batchId && m.summary) {
            setRecentMergeSummaries((prev) => [
              ...prev.filter((item) => item.batchId !== m.batchId),
              {
                batchId: m.batchId!,
                summary: m.summary!,
                changedFiles: m.changedFiles ?? [],
                passedChecks: m.passedChecks ?? 0,
                totalChecks: m.totalChecks ?? 0,
              },
            ]);
          }
          scheduleWorkspaceRefresh();
          scheduleSessionRefresh(false);
          break;
        }
        case 'message':
        case 'plan':
        case 'paused': {
          scheduleSessionRefresh(false);
          break;
        }
        default:
          break;
      }
    };

    return () => {
      if (thoughtFlushTimer !== null) window.clearTimeout(thoughtFlushTimer);
      if (answerFlushTimer !== null) window.clearTimeout(answerFlushTimer);
      if (sessionRefreshTimer !== null) window.clearTimeout(sessionRefreshTimer);
      if (workspaceRefreshTimer !== null) window.clearTimeout(workspaceRefreshTimer);
      setSseConnected(false);
      es.close();
    };
  }, [session.id]);

  useEffect(() => {
    const onResize = () => setViewportWidth(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const effectiveRightPaneWidth = useMemo(() => {
    if (viewportWidth < 1024) return undefined;
    const maxAllowed = viewportWidth < 1280 ? Math.floor(viewportWidth * 0.38) : Math.floor(viewportWidth * 0.5);
    return Math.max(300, Math.min(rightPaneWidth, maxAllowed));
  }, [rightPaneWidth, viewportWidth]);

  const pendingApprovals = useMemo(
    () => approvals.filter((a) => a.status === 'pending'),
    [approvals]
  );

  const recentSettledApproval = useMemo(() => {
    if (pendingApprovals.length > 0) return null;
    const latest = approvals.find((a) => a.status !== 'pending');
    if (!latest || latest.id === dismissedSettledApprovalId) return null;
    const resolvedTime = new Date(latest.resolvedAt ?? latest.createdAt).getTime();
    if (Date.now() - resolvedTime > 2 * 60 * 1000) return null;
    return latest;
  }, [approvals, pendingApprovals.length, dismissedSettledApprovalId]);

  const diffStats = useMemo(() => {
    const raw = gitState?.diff;
    if (!raw) return { additions: 0, deletions: 0 };
    let additions = 0;
    let deletions = 0;
    let idx = 0;
    while (idx < raw.length) {
      const nextNl = raw.indexOf('\n', idx);
      const end = nextNl === -1 ? raw.length : nextNl;
      const ch = raw[idx];
      if (ch === '+' && !raw.startsWith('+++', idx)) additions += 1;
      else if (ch === '-' && !raw.startsWith('---', idx)) deletions += 1;
      if (nextNl === -1) break;
      idx = nextNl + 1;
    }
    return { additions, deletions };
  }, [gitState?.diff]);

  const changedFileCount = useMemo(() => {
    const set = new Set<string>([
      ...(gitState?.status.staged ?? []),
      ...(gitState?.status.modified ?? []),
      ...(gitState?.status.untracked ?? []),
    ]);
    return set.size;
  }, [gitState]);

  const activeSubagentCount = useMemo(
    () => mergedSubagents.filter((s) => s.status === 'running' || s.status === 'queued').length,
    [mergedSubagents]
  );

  // Ordered most-recent-first list of files written or edited in this session for quick Editor access
  const recentSessionFiles = useMemo(() => {
    const ordered: string[] = [];
    const seen = new Set<string>();
    const addPath = (p?: string | null) => {
      if (!p || typeof p !== 'string') return;
      const clean = p.trim();
      if (!clean || seen.has(clean)) return;
      seen.add(clean);
      ordered.push(clean);
    };

    if (liveFileUpdate && liveFileUpdate.operation !== 'deleting') {
      addPath(liveFileUpdate.path);
    }
    for (let i = liveFileActivities.length - 1; i >= 0; i--) {
      const act = liveFileActivities[i];
      if (
        act.status === 'completed' &&
        act.diffAvailable &&
        (act.operation === 'creating' || act.operation === 'editing')
      ) {
        addPath(act.relativePath);
      }
    }
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i];
      if (
        m.role === 'tool' &&
        m.toolSuccess !== false &&
        (m.toolName === 'write_file' || m.toolName === 'edit_file')
      ) {
        addPath(typeof m.toolArgs?.path === 'string' ? m.toolArgs.path : null);
      }
    }
    for (let i = session.handoff.filesModified.length - 1; i >= 0; i--) {
      addPath(session.handoff.filesModified[i]);
    }
    return ordered;
  }, [liveFileUpdate, liveFileActivities, messages, session.handoff.filesModified]);

  // Whenever Editor pane opens (or files appear while Editor is empty), refresh explorer and open the latest written file
  useEffect(() => {
    if (activeRightPane !== 'editor') return;
    onRefreshWorkspaceFilesRef.current?.();
    if (!activeEditorFile && recentSessionFiles.length > 0) {
      onChangeEditorFileRef.current(recentSessionFiles[0]);
    }
  }, [activeRightPane, activeEditorFile, recentSessionFiles]);

  // Scrolling is managed locally inside ActivityStream via sticky bottom-pin detection
  // so scrolling up to read history never snaps back to the bottom on streaming chunks.

  // Keyboard shortcuts: Ctrl+O cycles density, ⌘; toggles Side Chat
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey && !e.metaKey && e.key.toLowerCase() === 'o') {
        e.preventDefault();
        setDensity((cur) => {
          const idx = DENSITY_ORDER.indexOf(cur);
          return DENSITY_ORDER[(idx + 1) % DENSITY_ORDER.length];
        });
      } else if ((e.metaKey || e.ctrlKey) && e.key === ';') {
        e.preventDefault();
        setSideChatOpen((v) => !v);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // Mouse-drag pane resizers
  useEffect(() => {
    const onMouseMove = (e: MouseEvent) => {
      if (draggingRef.current === 'right') {
        const nextWidth = window.innerWidth - e.clientX;
        setRightPaneWidth(clampPaneWidth(nextWidth, window.innerWidth));
      } else if (draggingRef.current === 'bottom') {
        const nextHeight = window.innerHeight - e.clientY;
        setBottomTerminalHeight(clampTerminalHeight(nextHeight, window.innerHeight));
      }
    };
    const onMouseUp = () => {
      if (draggingRef.current) {
        draggingRef.current = null;
        document.body.style.cursor = '';
        document.body.style.userSelect = '';
      }
    };
    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
    return () => {
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
    };
  }, []);

  // Unified Workspace Tab Switcher mapping
  const activeWorkspaceTab: WorkspaceTabId = useMemo(() => {
    if (activeRightPane === 'agents') return 'agents';
    if (activeRightPane === 'artifact') return 'artifact';
    if (activeRightPane === 'editor') return 'editor';
    if (activeRightPane === 'terminal' || (terminalDock === 'bottom' && bottomTerminalOpen)) return 'terminal';
    if (activeRightPane === 'browser') return 'browser';
    if (activeRightPane === 'review') return 'review';
    return 'chat';
  }, [activeRightPane, terminalDock, bottomTerminalOpen]);

  const handleSelectWorkspaceTab = (tab: WorkspaceTabId) => {
    if (tab === 'chat') {
      onChangeRightPane(null);
      setRightPaneMaximized(false);
      setBottomTerminalOpen(false);
      setMobileView('chat');
      return;
    }
    if (tab === 'terminal' && terminalDock === 'bottom') {
      setBottomTerminalOpen((v) => !v);
      return;
    }
    if (activeRightPane === tab) {
      onChangeRightPane(null);
      setRightPaneMaximized(false);
      setMobileView('chat');
    } else {
      if (tab !== 'artifact') setRightPaneMaximized(false);
      onChangeRightPane(tab);
      setMobileView('pane');
    }
  };

  const handleOpenArtifact = (artifactId: string) => {
    setOpenArtifactTabIds((prev) => (prev.includes(artifactId) ? prev : [...prev, artifactId]));
    setActiveArtifactId(artifactId);
    onChangeRightPane('artifact');
    setMobileView('pane');
  };

  const handleCloseArtifactTab = (artifactId: string) => {
    setOpenArtifactTabIds((prev) => {
      const next = prev.filter((id) => id !== artifactId);
      if (activeArtifactId === artifactId) {
        setActiveArtifactId(next[next.length - 1] ?? null);
      }
      if (next.length === 0) {
        onChangeRightPane(null);
        setRightPaneMaximized(false);
        setMobileView('chat');
      }
      return next;
    });
  };

  const handleToggleTerminalPosition = () => {
    if (terminalDock === 'right') {
      setTerminalDock('bottom');
      setBottomTerminalOpen(true);
      if (activeRightPane === 'terminal') {
        onChangeRightPane(null);
      }
    } else {
      setTerminalDock('right');
      setBottomTerminalOpen(false);
      onChangeRightPane('terminal');
    }
  };

  const handleOpenFileInEditor = (relPath: string) => {
    onChangeEditorFile(relPath);
    setRightPaneMaximized(false);
    onChangeRightPane('editor');
    setMobileView('pane');
  };

  const handleInspectSubagent = (subagentId: string) => {
    setSelectedSubagentId(subagentId);
    setRightPaneMaximized(false);
    onChangeRightPane('agents');
    setMobileView('pane');
  };

  const handleSideChatSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const text = sideChatInput.trim();
    if (!text) return;
    setSideChatInput('');
    if (isRunning) {
      await onRedirectRun(text);
      setSideChatNotes((prev) => [...prev, { id: `${Date.now()}`, text, sent: true }]);
    } else {
      setSideChatNotes((prev) => [...prev, { id: `${Date.now()}`, text, sent: false }]);
      onQuickPrompt(text);
    }
  };

  const renderRightPaneBody = () => {
    switch (activeRightPane) {
      case 'plan':
        return (
          <div className="flex h-full flex-col space-y-5 overflow-y-auto bg-[var(--sx-panel)] p-4">
            <div>
              <div className="text-[11px] font-medium text-[var(--sx-text-muted)]">Objective</div>
              <p className="mt-1 text-[13px] leading-[1.55] text-[var(--sx-text-primary)]">
                {session.handoff.originalObjective || session.title}
              </p>
            </div>

            <div>
              <div className="mb-2 flex items-center justify-between text-[11px] font-medium text-[var(--sx-text-muted)]">
                <span>Execution plan</span>
                <span className="font-mono tabular-nums">
                  {session.handoff.currentPlan.filter((s) => s.status === 'completed').length}/
                  {session.handoff.currentPlan.length}
                </span>
              </div>
              {session.handoff.currentPlan.length === 0 ? (
                <div className="rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-surface)] p-3 text-[12px] text-[var(--sx-text-muted)]">
                  No structured plan recorded yet. Switch Run Configuration to Plan First or run `/plan`.
                </div>
              ) : (
                <ol className="space-y-1.5">
                  {session.handoff.currentPlan.map((step, i) => (
                    <li
                      key={step.id}
                      className="rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-surface)] px-3 py-2"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex min-w-0 items-start gap-2">
                          <span className="mt-0.5 font-mono text-[11px] text-[var(--sx-text-muted)] tabular-nums">
                            {i + 1}.
                          </span>
                          <span className="text-[12.5px] font-medium text-[var(--sx-text-primary)]">{step.title}</span>
                        </div>
                        <span
                          className={`shrink-0 font-mono text-[10.5px] ${
                            step.status === 'completed'
                              ? 'text-[var(--sx-success)]'
                              : step.status === 'in_progress'
                              ? 'text-[var(--sx-accent)]'
                              : step.status === 'failed'
                              ? 'text-[var(--sx-danger)]'
                              : 'text-[var(--sx-text-muted)]'
                          }`}
                        >
                          {step.status.replace('_', ' ')}
                        </span>
                      </div>
                      {step.description && (
                        <p className="mt-1 pl-5 text-[11.5px] text-[var(--sx-text-secondary)]">{step.description}</p>
                      )}
                    </li>
                  ))}
                </ol>
              )}
            </div>

            {session.handoff.filesModified.length > 0 && (
              <div>
                <div className="mb-1.5 text-[11px] font-medium text-[var(--sx-text-muted)]">
                  Files touched ({session.handoff.filesModified.length})
                </div>
                <div className="space-y-1">
                  {session.handoff.filesModified.map((f) => (
                    <button
                      key={f}
                      type="button"
                      onClick={() => handleOpenFileInEditor(f)}
                      className="flex w-full items-center gap-2 rounded-[var(--sx-radius-sm)] px-2 py-1 text-left font-mono text-[11.5px] text-[var(--sx-text-secondary)] hover:bg-[var(--sx-hover)] hover:text-[var(--sx-text-primary)]"
                    >
                      <FileCode2 className="h-3.5 w-3.5 shrink-0 text-[var(--sx-text-muted)]" aria-hidden="true" />
                      <span className="truncate">{f}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {session.handoff.testsExecuted.length > 0 && (
              <div>
                <div className="mb-1.5 text-[11px] font-medium text-[var(--sx-text-muted)]">Verification log</div>
                <div className="space-y-1.5">
                  {session.handoff.testsExecuted.map((t, i) => (
                    <div
                      key={`${t.timestamp}-${i}`}
                      className="rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-surface)] px-2.5 py-2"
                    >
                      <div className="flex items-center justify-between gap-2 font-mono text-[11px]">
                        <span className="truncate text-[var(--sx-text-primary)]">{t.command}</span>
                        <span className={t.passed ? 'text-[var(--sx-success)]' : 'text-[var(--sx-danger)]'}>
                          {t.passed ? 'passed' : 'failed'}
                        </span>
                      </div>
                      <p className="mt-0.5 text-[11px] text-[var(--sx-text-muted)]">{t.summary}</p>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        );

      case 'agents':
        return (
          <MultiAgentPane
            subagents={mergedSubagents}
            selectedSubagentId={selectedSubagentId}
            onSelectSubagent={setSelectedSubagentId}
            onSpawnSubagent={onSpawnSubagent}
            onCancelSubagent={onCancelSubagent}
            onRetrySubagent={onRetrySubagent}
            onOpenFile={handleOpenFileInEditor}
          />
        );

      case 'review':
        return (
          <CodeReviewPane
            projectId={project.id}
            sessionId={!isNoProject ? session.id : undefined}
            gitState={gitState}
            backups={backups}
            onRefreshGit={onRefreshGit}
            onCreateCheckpoint={onCreateCheckpoint}
            onRollbackFile={onRollbackFile}
            onOpenFileInEditor={handleOpenFileInEditor}
            onSendReviewComments={(feedback) => onQuickPrompt(feedback)}
            onNotify={onNotify}
          />
        );

      case 'editor':
        return (
          <EditorPane
            projectId={project.id}
            sessionId={!isNoProject ? session.id : undefined}
            currentDir={currentDir}
            entries={workspaceEntries}
            activeFilePath={activeEditorFile}
            liveFileUpdate={liveFileUpdate}
            recentFiles={recentSessionFiles}
            liveFollow={liveFollowEditor}
            onToggleLiveFollow={() => setLiveFollowEditor((v) => !v)}
            onRefreshExplorer={() => onRefreshWorkspaceFiles?.()}
            onNavigateDir={onNavigateDir}
            onOpenFile={(relPath) => onChangeEditorFile(relPath)}
            onFileSaved={() => {
              onRefreshGit();
              onRefreshWorkspaceFiles?.();
            }}
            onDirtyChange={(dirty) => {
              editorDirtyRef.current = dirty;
            }}
            onNotify={onNotify}
          />
        );

      case 'terminal':
        return (
          <TerminalPane
            projectId={project.id}
            sessionId={session.id}
            entries={terminalEntries}
            onAddEntry={(entry) => setTerminalEntries((prev) => [...prev, entry])}
            onClearEntries={() => setTerminalEntries([])}
            onAfterCommand={onRefreshGit}
            onApprovalRequired={() => onSessionRefresh?.()}
            dockPosition="right"
            onToggleDockPosition={handleToggleTerminalPosition}
          />
        );

      case 'browser':
        return (
          <BrowserPreviewPane
            sessionId={session.id}
            previewState={browserPreview}
            onStopPreview={async () => {
              try {
                await ecosystemApi.stopSessionPreview(session.id);
                setBrowserPreview((prev) => (prev ? { ...prev, status: 'stopped' } : null));
                onNotify('Preview server stopped.', 'info');
              } catch (err) {
                onNotify(err instanceof Error ? err.message : 'Unable to stop preview server.', 'error');
              }
            }}
            onLogVerificationNote={(note) => {
              onPromptChange(prompt ? `${prompt}\n\n${note}` : note);
              onNotify('Added browser verification note to composer', 'info');
            }}
          />
        );

      case 'artifact':
        return (
          <ArtifactPreviewPane
            artifacts={artifacts}
            openTabIds={openArtifactTabIds}
            activeArtifactId={activeArtifactId}
            isMaximized={rightPaneMaximized}
            onSelectArtifact={(aid) => setActiveArtifactId(aid)}
            onCloseTab={handleCloseArtifactTab}
            onToggleMaximize={() => setRightPaneMaximized((v) => !v)}
            onClosePane={() => {
              onChangeRightPane(null);
              setRightPaneMaximized(false);
              setMobileView('chat');
            }}
            onAddComment={async (artifactId, sectionId, sectionTitle, content) => {
              await api.addArtifactComment(artifactId, { sectionId, sectionTitle, content });
              onNotify('Comment added to section.', 'success');
              onSessionRefresh?.();
            }}
            onResolveComment={async (artifactId, commentId, resolved) => {
              await api.resolveArtifactComment(artifactId, commentId, resolved);
              onSessionRefresh?.();
            }}
            onReviewArtifact={async (artifactId, action: ArtifactReviewAction, feedback?: string) => {
              const res = await api.reviewArtifact(artifactId, action, feedback);
              onNotify(res.message, action === 'reject' ? 'info' : 'success');
              onSessionRefresh?.();
            }}
            onExportArtifact={async (artifactId, relativePath) => {
              const res = await api.exportArtifact(artifactId, relativePath);
              onNotify(`Exported artifact to ${res.path}`, 'success');
              onRefreshGit();
              onSessionRefresh?.();
              return { path: res.path };
            }}
            onLoadVersions={async (artifactId) => {
              const res = await api.listArtifactVersions(artifactId);
              return res.versions;
            }}
          />
        );

      default:
        return null;
    }
  };

  const workspaceTabs = useMemo(
    () => [
      { id: 'chat' as const, label: 'Chat', icon: MessageSquare, hideLabelOnCompact: true },
      ...(mergedSubagents.length > 0 || activeRightPane === 'agents' || isRunning
        ? [
            {
              id: 'agents' as const,
              label: 'Agents',
              icon: Bot,
              badge:
                activeSubagentCount > 0
                  ? activeSubagentCount
                  : mergedSubagents.length > 0
                    ? mergedSubagents.length
                    : null,
              hideLabelOnCompact: true,
            },
          ]
        : []),
      ...(artifacts.length > 0 || activeRightPane === 'artifact'
        ? [
            {
              id: 'artifact' as const,
              label: 'Artifacts',
              icon: FileText,
              badge: artifacts.length > 0 ? artifacts.length : null,
              hideLabelOnCompact: true,
            },
          ]
        : []),
      { id: 'editor' as const, label: 'Editor', icon: FileCode2, hideLabelOnCompact: true },
      { id: 'terminal' as const, label: 'Terminal', icon: Terminal, hideLabelOnCompact: true },
      {
        id: 'browser' as const,
        label: 'Browser',
        icon: Globe,
        badge: browserPreview?.status === 'running' ? 'Live' : null,
        hideLabelOnCompact: true,
      },
      {
        id: 'review' as const,
        label: 'Review',
        icon: FileDiff,
        badge: changedFileCount > 0 ? changedFileCount : null,
        hideLabelOnCompact: true,
      },
    ],
    [changedFileCount, artifacts.length, activeRightPane, browserPreview?.status, mergedSubagents.length, activeSubagentCount, isRunning]
  );

  return (
    <div className="flex h-full min-h-0 flex-col bg-[var(--sx-canvas)]">
      {/* Clean Two-Zone Top Header: Left (Project / Session / Git Menu) | Right (Workspace Tabs + Session Menu) */}
      <header className="flex h-12 shrink-0 items-center justify-between gap-3 border-b border-[var(--sx-border-subtle)] bg-[var(--sx-canvas)] px-3 sm:px-4">
        {/* Left Zone: Sidebar Toggle + Breadcrumb + Contextual Git Menu */}
        <div className="flex min-w-0 items-center gap-2">
          <Button
            variant="icon"
            size="sm"
            onClick={onToggleSidebar}
            aria-label="Toggle sidebar"
            className={sidebarCollapsed ? 'inline-flex' : 'inline-flex md:hidden'}
          >
            <PanelLeft className="h-4 w-4" aria-hidden="true" />
          </Button>

          <div className="flex min-w-0 items-center gap-1.5 text-[13px]">
            {isNoProject ? (
              <ActionMenu
                align="left"
                widthClassName="w-64"
                triggerLabel="No project workspace options"
                triggerClassName="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] px-2 text-[12px] font-medium text-[var(--sx-text-secondary)] transition-colors hover:border-[var(--sx-border-strong)] hover:bg-[var(--sx-hover)] hover:text-[var(--sx-text-primary)]"
                trigger={
                  <>
                    <Sparkles className="h-3 w-3 text-[var(--sx-accent)]" aria-hidden="true" />
                    <span>No project</span>
                    <ChevronDown className="h-3 w-3 opacity-60" aria-hidden="true" />
                  </>
                }
                sections={[
                  {
                    id: 'ws-no-proj-attach-new',
                    label: 'Attach folder to this chat',
                    items: [
                      ...(onCreateFolderForSession
                        ? [
                            {
                              id: 'ws-create-folder-chat',
                              label: 'Create new folder...',
                              icon: FolderPlus,
                              onSelect: () => onCreateFolderForSession('new_folder'),
                            },
                            {
                              id: 'ws-open-folder-chat',
                              label: 'Open existing folder...',
                              icon: FolderOpen,
                              onSelect: () => onCreateFolderForSession('existing_folder'),
                            },
                            {
                              id: 'ws-clone-repo-chat',
                              label: 'Clone repository...',
                              icon: FolderGit2,
                              onSelect: () => onCreateFolderForSession('clone_github'),
                            },
                          ]
                        : []),
                    ],
                  },
                  ...(projects.length > 0 && onAttachProjectToSession
                    ? [
                        {
                          id: 'ws-no-proj-attach-existing',
                          label: 'Move chat into existing project',
                          items: projects.map((p) => ({
                            id: `attach-${p.id}`,
                            label: p.name,
                            description: p.rootPath,
                            onSelect: () => onAttachProjectToSession(p.id),
                          })),
                        },
                      ]
                    : []),
                ]}
              />
            ) : projects.length > 0 && onSelectProject ? (
              <ActionMenu
                align="left"
                widthClassName="w-64"
                triggerLabel={`Switch project (${project.name})`}
                triggerClassName="hidden h-7 shrink-0 items-center gap-1.5 rounded-[var(--sx-radius-sm)] px-1.5 text-[12.5px] font-medium text-[var(--sx-text-secondary)] transition-colors hover:bg-[var(--sx-hover)] hover:text-[var(--sx-text-primary)] sm:inline-flex"
                trigger={
                  <>
                    <ProjectIcon icon={project.icon} color={project.color} size="xs" />
                    <span className="max-w-[130px] truncate">{project.name}</span>
                    <ChevronDown className="h-3 w-3 opacity-60" aria-hidden="true" />
                  </>
                }
                sections={[
                  {
                    id: 'ws-header-projects',
                    label: 'Switch project',
                    items: projects.map((p) => ({
                      id: p.id,
                      label: p.name,
                      description: p.rootPath,
                      checked: p.id === project.id,
                      onSelect: () => onSelectProject(p.id),
                    })),
                  },
                  {
                    id: 'ws-header-project-actions',
                    items: [
                      ...(onCreateProject
                        ? [{ id: 'ws-new-proj', label: 'New project...', icon: Plus, onSelect: () => onCreateProject('new_folder') }]
                        : []),
                      ...(onOpenProjectSettings
                        ? [
                            {
                              id: 'ws-proj-settings',
                              label: 'Project settings',
                              icon: Settings,
                              onSelect: () => onOpenProjectSettings(project),
                            },
                          ]
                        : []),
                      ...(onOpenProjectsPage
                        ? [{ id: 'ws-all-projs', label: 'All projects', icon: FolderGit2, onSelect: onOpenProjectsPage }]
                        : []),
                    ],
                  },
                ]}
              />
            ) : (
              <span className="hidden shrink-0 text-[var(--sx-text-muted)] sm:inline">{project.name}</span>
            )}
            <span className="hidden shrink-0 text-[var(--sx-border-strong)] sm:inline">/</span>
            <h1 className="truncate font-medium text-[var(--sx-text-primary)]">{session.title}</h1>
          </div>

          {isRunning ? (
            <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--sx-accent)]" aria-hidden="true" />
          ) : session.status === 'completed' ? (
            <CheckCircle2 className="hidden h-3.5 w-3.5 shrink-0 text-[var(--sx-success)] sm:block" aria-hidden="true" />
          ) : null}

          {/* Contextual Git Menu (or quick Create Folder action in No-Project mode) */}
          {isNoProject ? (
            onCreateFolderForSession && (
              <Button
                variant="secondary"
                size="sm"
                onClick={() => onCreateFolderForSession('new_folder')}
                className="hidden sm:inline-flex"
                title="Create a local project folder and attach this chat to it"
              >
                <FolderPlus className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Create folder</span>
              </Button>
            )
          ) : (
            <div className="hidden md:block">
              <ActionMenu
                align="left"
                triggerLabel="Git operations"
                triggerClassName="inline-flex h-7 items-center gap-1.5 rounded-[var(--sx-radius-sm)] px-2 font-mono text-[11px] text-[var(--sx-text-muted)] transition-colors hover:bg-[var(--sx-hover)] hover:text-[var(--sx-text-primary)]"
                trigger={
                  <>
                    <GitBranch className="h-3 w-3 shrink-0" aria-hidden="true" />
                    <span className="max-w-[140px] truncate">
                      {session.worktreeBranch || gitState?.status.branch || project.defaultBranch}
                    </span>
                    {session.executionTarget === 'worktree' && (
                      <span className="text-[var(--sx-accent)]">wt</span>
                    )}
                    {changedFileCount > 0 && (
                      <span className="text-[var(--sx-accent)] tabular-nums">({changedFileCount})</span>
                    )}
                    <ChevronDown className="h-3 w-3 shrink-0 opacity-60" aria-hidden="true" />
                  </>
                }
                sections={[
                  {
                    id: 'git-ops',
                    label: 'Git workspace',
                    items: [
                      {
                        id: 'open-review',
                        label: 'Review changes',
                        shortcut: changedFileCount > 0 ? `${changedFileCount}` : undefined,
                        icon: FileDiff,
                        onSelect: () => {
                          onChangeRightPane('review');
                          setMobileView('pane');
                        },
                      },
                      {
                        id: 'checkpoint',
                        label: 'Create Git checkpoint',
                        icon: History,
                        onSelect: onCreateCheckpoint,
                      },
                      {
                        id: 'refresh-git',
                        label: 'Refresh Git status',
                        icon: RefreshCw,
                        onSelect: onRefreshGit,
                      },
                    ],
                  },
                ]}
              />
            </div>
          )}
        </div>

        {/* Right Zone: Unified Workspace View Switcher + Live Run Controls (when running) + Session Overflow Menu */}
        <div className="flex shrink-0 items-center gap-2">
          {/* Live Execution Controls (progressive disclosure — only visible during an active run) */}
          {isRunning && (
            <div className="flex items-center gap-1">
              {session.status === 'paused' ? (
                <Button variant="secondary" size="sm" onClick={onResumeRun} title="Resume session">
                  <Play className="h-3 w-3" aria-hidden="true" />
                  <span className="hidden sm:inline">Resume</span>
                </Button>
              ) : (
                <Button variant="secondary" size="sm" onClick={onPauseRun} title="Pause session">
                  <Pause className="h-3 w-3" aria-hidden="true" />
                  <span className="hidden sm:inline">Pause</span>
                </Button>
              )}
              <Button variant="danger" size="sm" onClick={onCancelRun} title="Stop session">
                <Square className="h-3 w-3 fill-current" aria-hidden="true" />
              </Button>
            </div>
          )}

          {/* Unified Workspace Tabs */}
          <SegmentedTabs
            ariaLabel="Workspace views"
            size="sm"
            value={activeWorkspaceTab}
            onChange={handleSelectWorkspaceTab}
            items={workspaceTabs}
          />

          {/* Session Overflow & Secondary Actions Menu */}
          <ActionMenu
            align="right"
            widthClassName="w-60"
            triggerLabel="Session menu"
            triggerClassName="inline-flex h-7 w-7 items-center justify-center rounded-[var(--sx-radius-sm)] text-[var(--sx-text-muted)] transition-colors hover:bg-[var(--sx-hover)] hover:text-[var(--sx-text-primary)]"
            trigger={<MoreHorizontal className="h-4 w-4" aria-hidden="true" />}
            sections={[
              {
                id: 'inspectors',
                label: 'Inspectors',
                items: [
                  {
                    id: 'artifact-inspector',
                    label: 'Artifacts & proposals',
                    shortcut: artifacts.length > 0 ? `${artifacts.length}` : undefined,
                    icon: FileText,
                    checked: activeRightPane === 'artifact',
                    onSelect: () => {
                      onChangeRightPane(activeRightPane === 'artifact' ? null : 'artifact');
                      setMobileView('pane');
                    },
                  },
                  {
                    id: 'plan',
                    label: 'Execution plan',
                    icon: ListChecks,
                    checked: activeRightPane === 'plan',
                    onSelect: () => {
                      setRightPaneMaximized(false);
                      onChangeRightPane(activeRightPane === 'plan' ? null : 'plan');
                      setMobileView('pane');
                    },
                  },
                  {
                    id: 'agents',
                    label: 'Parallel agents',
                    shortcut: activeSubagentCount > 0 ? `${activeSubagentCount} active` : undefined,
                    icon: Bot,
                    checked: activeRightPane === 'agents',
                    onSelect: () => {
                      setRightPaneMaximized(false);
                      onChangeRightPane(activeRightPane === 'agents' ? null : 'agents');
                      setMobileView('pane');
                    },
                  },
                ],
              },
              {
                id: 'conversation',
                label: 'Conversation',
                items: [
                  {
                    id: 'side-chat',
                    label: sideChatOpen ? 'Hide side chat' : 'Open side chat',
                    shortcut: '⌘;',
                    icon: MessageSquare,
                    checked: sideChatOpen,
                    onSelect: () => setSideChatOpen((v) => !v),
                  },
                  {
                    id: 'density-summary',
                    label: 'Density: Summary',
                    checked: density === 'summary',
                    onSelect: () => setDensity('summary'),
                  },
                  {
                    id: 'density-normal',
                    label: 'Density: Normal',
                    shortcut: 'Ctrl+O',
                    checked: density === 'normal',
                    onSelect: () => setDensity('normal'),
                  },
                  {
                    id: 'density-verbose',
                    label: 'Density: Verbose',
                    checked: density === 'verbose',
                    onSelect: () => setDensity('verbose'),
                  },
                ],
              },
              {
                id: 'session-ops',
                label: 'Session actions',
                items: [
                  {
                    id: 'checkpoint-sess',
                    label: 'Create Git checkpoint',
                    icon: History,
                    onSelect: onCreateCheckpoint,
                  },
                  {
                    id: 'refresh-ws',
                    label: 'Refresh workspace status',
                    icon: RefreshCw,
                    onSelect: onRefreshGit,
                  },
                  {
                    id: 'delete-session',
                    label: 'Delete session',
                    icon: Trash2,
                    danger: true,
                    onSelect: onDeleteSession,
                  },
                ],
              },
            ]}
          />
        </div>
      </header>

      {/* Main Flexible Desktop Split Surface */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Center Conversation + Composer + Optional Bottom Terminal */}
        <div
          className={`flex min-w-0 flex-1 flex-col overflow-hidden ${
            activeRightPane === 'artifact' && rightPaneMaximized
              ? 'hidden'
              : activeRightPane && mobileView === 'pane'
                ? 'hidden lg:flex'
                : 'flex'
          }`}
        >
          {/* Conversation Stream */}
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <ActivityStream
              messages={messages}
              totalMessageCount={totalMessageCount}
              hasEarlierMessages={hasEarlierMessages}
              onLoadEarlierMessages={onLoadEarlierMessages}
              pendingApprovals={pendingApprovals}
              artifacts={artifacts}
              activeArtifactId={activeRightPane === 'artifact' ? activeArtifactId : null}
              planSteps={session.handoff.currentPlan}
              subagents={mergedSubagents}
              mergeEvents={recentMergeSummaries}
              onCancelSubagent={onCancelSubagent}
              onRetrySubagent={onRetrySubagent}
              onOpenAgentsSidePane={() => {
                setRightPaneMaximized(false);
                onChangeRightPane('agents');
                setMobileView('pane');
              }}
              isRunning={isRunning}
              currentPhase={session.status}
              iterationCount={session.iterationCount}
              maxIterations={session.maxIterations}
              density={density}
              liveProgress={liveProgress}
              liveFileActivities={liveFileActivities}
              streamingAnswer={streamingAnswer}
              streamingThought={streamingThought}
              sseConnected={sseConnected}
              onStopGeneration={onCancelRun}
              onRetryLastPrompt={() => {
                const lastUser = [...messages].reverse().find((m) => m.role === 'user');
                const promptText = lastUser?.content ?? '';
                if (onRetryContinue) {
                  onRetryContinue(promptText);
                } else if (promptText) {
                  onQuickPrompt(promptText);
                }
              }}
              onResolveApproval={onResolveApproval}
              onOpenFile={handleOpenFileInEditor}
              onOpenArtifact={handleOpenArtifact}
              onOpenReview={() => {
                setRightPaneMaximized(false);
                onChangeRightPane('review');
                setMobileView('pane');
              }}
              onInspectSubagent={handleInspectSubagent}
              streamEndRef={streamEndRef}
            />
          </div>

          {/* Optional Collapsible Side Chat Drawer */}
          {sideChatOpen && (
            <div className="mx-auto mb-2 w-full max-w-[760px] px-4 sm:px-6">
              <div className="rounded-[var(--sx-radius-md)] border border-[var(--sx-border-strong)] bg-[var(--sx-panel)] p-3">
                <div className="mb-2 flex items-center justify-between text-[11.5px]">
                  <span className="font-medium text-[var(--sx-text-primary)]">
                    Side chat{' '}
                    <span className="font-normal text-[var(--sx-text-muted)]">
                      — {isRunning ? 'steer active run without stopping' : 'quick follow-up without clearing draft'}
                    </span>
                  </span>
                  <Button variant="icon" size="sm" onClick={() => setSideChatOpen(false)} aria-label="Close side chat">
                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                  </Button>
                </div>
                {sideChatNotes.length > 0 && (
                  <div className="mb-2 max-h-24 space-y-1 overflow-y-auto text-[12px]">
                    {sideChatNotes.slice(-3).map((n) => (
                      <div key={n.id} className="flex items-center justify-between gap-2 text-[var(--sx-text-secondary)]">
                        <span className="truncate">{n.text}</span>
                        <span className="shrink-0 font-mono text-[10px] text-[var(--sx-text-muted)]">
                          {n.sent ? 'redirected' : 'queued'}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
                <form onSubmit={handleSideChatSubmit} className="flex items-center gap-2">
                  <input
                    type="text"
                    value={sideChatInput}
                    onChange={(e) => setSideChatInput(e.target.value)}
                    placeholder={isRunning ? 'Steer the active agent...' : 'Ask a quick side question...'}
                    className="h-7 flex-1 rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-canvas)] px-2.5 text-[12px] text-[var(--sx-text-primary)] placeholder:text-[var(--sx-text-muted)] focus:border-[var(--sx-border-strong)] focus:outline-none"
                  />
                  <Button type="submit" variant="primary" size="sm" disabled={!sideChatInput.trim()}>
                    Send
                  </Button>
                </form>
              </div>
            </div>
          )}

          {/* Compact Project Progress + Composer-Docked Approvals & Live Command Progress + Unified Task Composer */}
          <div className="shrink-0 px-4 pb-4 pt-1 sm:px-6">
            <div className="mx-auto w-full max-w-[760px]">
              {/* Persistent Project Completion Progress Counter */}
              <ProjectProgressBar
                planSteps={session.handoff.currentPlan}
                artifacts={artifacts}
                subagents={mergedSubagents}
                isRunning={isRunning}
                onInspectSubagent={handleInspectSubagent}
                onCancelSubagent={onCancelSubagent}
                onRetrySubagent={onRetrySubagent}
                onOpenAgentsSidePane={() => {
                  setRightPaneMaximized(false);
                  onChangeRightPane('agents');
                  setMobileView('pane');
                }}
              />

              {/* Command Permission & Live Execution Progress Bar — anchored directly above the prompt box */}
              <WorkspaceApprovalBar
                pendingApprovals={pendingApprovals}
                recentSettledApproval={recentSettledApproval}
                activeCommand={activeCommand}
                onDismissCommand={() => setActiveCommand(null)}
                onDismissSettled={() => {
                  if (recentSettledApproval) setDismissedSettledApprovalId(recentSettledApproval.id);
                }}
                onResolveApproval={async (approvalId, decision, options) => {
                  const res = await onResolveApproval(approvalId, decision, options);
                  if (res && res.command && decision === 'approved') {
                    setTerminalEntries((prev) => [
                      ...prev,
                      {
                        id: `apr-${Date.now()}`,
                        command: res.command!,
                        output: res.toolOutput || res.message,
                        ok: res.toolOk !== false,
                      },
                    ]);
                    onRefreshGit();
                  }
                }}
              />

              {/* Antigravity-Style Clarifying Question Selector — anchored directly above the prompt box */}
              {onAnswerQuestion && (
                <WorkspaceQuestionDock
                  pendingQuestions={questions.filter((q) => q.status === 'pending')}
                  onSubmitAnswers={onAnswerQuestion}
                />
              )}

              {changedFileCount > 0 && (
                <div className="mb-2 flex items-center justify-between gap-2 rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] px-3 py-1.5 text-[12px]">
                  <div className="flex items-center gap-2 text-[var(--sx-text-secondary)]">
                    <FileDiff className="h-3.5 w-3.5 text-[var(--sx-text-muted)]" aria-hidden="true" />
                    <span>
                      {changedFileCount} {changedFileCount === 1 ? 'file' : 'files'} changed
                    </span>
                    {(diffStats.additions > 0 || diffStats.deletions > 0) && (
                      <span className="flex items-center gap-1.5 font-mono text-[11.5px] tabular-nums">
                        <span className="text-[var(--sx-diff-add-text)]">+{diffStats.additions}</span>
                        <span className="text-[var(--sx-diff-del-text)]">-{diffStats.deletions}</span>
                      </span>
                    )}
                  </div>
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      onChangeRightPane('review');
                      setMobileView('pane');
                    }}
                  >
                    Review
                  </Button>
                </div>
              )}

              <TaskComposer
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
                environment={environment}
                onEnvironmentChange={onEnvironmentChange}
                availableModels={availableModels}
                workspaceFiles={allWorkspaceFiles}
                attachedFiles={attachedFiles}
                onAttachFile={onAttachFile}
                onRemoveAttachedFile={onRemoveAttachedFile}
                isRunning={isRunning}
                submitting={submitting}
                onSubmit={onSubmitPrompt}
                onCancelRun={onCancelRun}
                onSlashAction={onSlashAction}
                onOpenFreeFinder={onOpenFreeFinder}
                onNotify={onNotify}
                variant="docked"
              />
            </div>
          </div>

          {/* Optional Resizable Bottom Terminal Dock */}
          {terminalDock === 'bottom' && bottomTerminalOpen && (
            <div style={{ height: bottomTerminalHeight }} className="relative flex shrink-0 flex-col border-t border-[var(--sx-border-subtle)]">
              <div
                role="separator"
                aria-orientation="horizontal"
                aria-label="Resize terminal height"
                onMouseDown={() => {
                  draggingRef.current = 'bottom';
                  document.body.style.cursor = 'row-resize';
                  document.body.style.userSelect = 'none';
                }}
                className="h-1 cursor-row-resize bg-transparent transition-colors hover:bg-[var(--sx-border-strong)]"
              />
              <div className="min-h-0 flex-1">
                <TerminalPane
                  projectId={project.id}
                  sessionId={session.id}
                  entries={terminalEntries}
                  onAddEntry={(entry) => setTerminalEntries((prev) => [...prev, entry])}
                  onClearEntries={() => setTerminalEntries([])}
                  onAfterCommand={onRefreshGit}
                  onApprovalRequired={() => onSessionRefresh?.()}
                  dockPosition="bottom"
                  onToggleDockPosition={handleToggleTerminalPosition}
                />
              </div>
            </div>
          )}
        </div>

        {/* Optional Resizable Right Dock Pane */}
        {activeRightPane && (
          <>
            {!(activeRightPane === 'artifact' && rightPaneMaximized) && (
              <div
                role="separator"
                aria-orientation="vertical"
                aria-label="Resize workspace pane"
                onMouseDown={() => {
                  draggingRef.current = 'right';
                  document.body.style.cursor = 'col-resize';
                  document.body.style.userSelect = 'none';
                }}
                className="hidden w-1 shrink-0 cursor-col-resize bg-[var(--sx-border-subtle)] transition-colors hover:bg-[var(--sx-border-strong)] lg:block"
              />
            )}
            <aside
              style={
                activeRightPane === 'artifact' && rightPaneMaximized
                  ? undefined
                  : { width: effectiveRightPaneWidth }
              }
              className={`flex min-h-0 flex-col bg-[var(--sx-panel)] ${
                activeRightPane === 'artifact' && rightPaneMaximized
                  ? 'w-full flex-1'
                  : `lg:shrink-0 ${mobileView === 'pane' ? 'flex w-full lg:w-auto' : 'hidden lg:flex'}`
              }`}
            >
              {/* Clean Dock Pane Header (ArtifactPreviewPane renders its own integrated multi-tab header) */}
              {activeRightPane !== 'artifact' && (
                <div className="flex h-10 shrink-0 items-center justify-between border-b border-[var(--sx-border-subtle)] bg-[var(--sx-sidebar)] px-3">
                  <div className="flex items-center gap-2 text-[12px] font-medium text-[var(--sx-text-primary)]">
                    {(() => {
                      const meta = PANE_META[activeRightPane];
                      const Icon = meta.icon;
                      return (
                        <>
                          <Icon className="h-3.5 w-3.5 text-[var(--sx-text-muted)]" aria-hidden="true" />
                          <span>{meta.label}</span>
                        </>
                      );
                    })()}
                  </div>
                  <Button
                    variant="icon"
                    size="sm"
                    onClick={() => {
                      onChangeRightPane(null);
                      setMobileView('chat');
                    }}
                    aria-label="Close workspace pane"
                  >
                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                  </Button>
                </div>
              )}

              <div className="min-h-0 flex-1 overflow-hidden">{renderRightPaneBody()}</div>

              {/* Mobile fallback: keep approvals, live command progress & clarifying questions visible when viewing full-screen Editor/Terminal pane */}
              {mobileView === 'pane' &&
                (pendingApprovals.length > 0 || Boolean(activeCommand) || questions.some((q) => q.status === 'pending')) && (
                  <div className="shrink-0 border-t border-[var(--sx-border-subtle)] bg-[var(--sx-canvas)] px-3 pt-2.5 pb-1 lg:hidden">
                    <WorkspaceApprovalBar
                      pendingApprovals={pendingApprovals}
                      recentSettledApproval={recentSettledApproval}
                      activeCommand={activeCommand}
                      onDismissCommand={() => setActiveCommand(null)}
                      onDismissSettled={() => {
                        if (recentSettledApproval) setDismissedSettledApprovalId(recentSettledApproval.id);
                      }}
                      onResolveApproval={async (approvalId, decision, options) => {
                        const res = await onResolveApproval(approvalId, decision, options);
                        if (res && res.command && decision === 'approved') {
                          setTerminalEntries((prev) => [
                            ...prev,
                            {
                              id: `apr-${Date.now()}`,
                              command: res.command!,
                              output: res.toolOutput || res.message,
                              ok: res.toolOk !== false,
                            },
                          ]);
                          onRefreshGit();
                        }
                      }}
                    />
                    {onAnswerQuestion && (
                      <WorkspaceQuestionDock
                        pendingQuestions={questions.filter((q) => q.status === 'pending')}
                        onSubmitAnswers={onAnswerQuestion}
                      />
                    )}
                  </div>
                )}
            </aside>
          </>
        )}
      </div>
    </div>
  );
};
