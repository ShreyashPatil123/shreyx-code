import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  ArchiveRestore,
  Bot,
  CalendarClock,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Cpu,
  Filter,
  FolderGit2,
  GitBranch,
  Loader2,
  LogIn,
  LogOut,
  MessageSquare,
  MoreHorizontal,
  Palette,
  PanelLeft,
  PanelLeftClose,
  Pencil,
  Pin,
  Plug,
  Plus,
  Search,
  Settings,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import {
  api,
  setApiUnauthorizedHandler,
  type EnrichedProjectClient,
  type HealthResponse,
  type SessionDetailResponse,
  type WorkspaceFileEntry,
  type WorkspaceGitResponse,
} from './api/client';
import { ecosystemApi, setEcosystemUnauthorizedHandler } from './api/ecosystemClient';
import type { AuthStateResponse } from './core/auth/types';
import type {
  AgentRole,
  ApprovalRequest,
  ApprovalScopeMode,
  AuditEvent,
  EvaluationRun,
  ExecutionEnvironment,
  ProviderWithStatus,
  QuestionAnswerItem,
  ReasoningEffort,
  RoutingMode,
  RoutingPolicy,
  ScheduledTaskRecord,
  SessionRecord,
  ShreyXTheme,
} from './core/types';
import { HomeView } from './components/HomeView';
import { WorkspaceView, type DockPaneId } from './components/WorkspaceView';
import { ProjectsView } from './components/ProjectsView';
import { CreateProjectModal } from './components/CreateProjectModal';
import { ProjectSettingsModal } from './components/ProjectSettingsModal';
import { ProjectIcon } from './components/ProjectIcon';
import { ModelsView } from './components/ModelsView';
import { ScheduledTasksView } from './components/ScheduledTasksView';
import { AgentsSkillsView } from './components/AgentsSkillsView';
import { SettingsView } from './components/SettingsView';
import { ConnectionsView, type ConnectionsTabId } from './components/ConnectionsView';
import { AuthScreen } from './components/AuthScreen';
import { LaunchSplash } from './components/LaunchSplash';
import { OnboardingView } from './components/OnboardingView';
import { CommandPalette, type NavSection } from './components/CommandPalette';
import { FreeModelFinderModal } from './components/FreeModelFinderModal';
import type { ComposerModelOption } from './components/TaskComposer';
import { ActionMenu, Button, CollapsibleNavGroup } from './components/ui/Controls';
import { normalizeTheme, type SlashCommandDef } from './utils/workspaceUtils';
import { onAuthStateChanged } from 'firebase/auth';
import {
  auth as firebaseAuth,
  isFirebaseConfigured,
  loadOrCreateFirestoreProfile,
  saveFirestoreOnboarding,
  signOutFirebase,
} from './lib/firebase';
import {
  buildWorkspacePath,
  parseAppRoute,
  resolveAppAuthPhase,
  resolveRouteForPhase,
} from './utils/authGate';

const THEME_LABELS: Record<ShreyXTheme, string> = {
  graphite: 'Graphite Dark',
  midnight: 'Midnight Dark',
  charcoal: 'Warm Charcoal',
  porcelain: 'Porcelain Light',
};

const DEFAULT_POLICY: RoutingPolicy = {
  mode: 'best-available',
  allowFallback: true,
  maxCostPerSessionUsd: null,
  roleOverrides: {},
  manualModelId: null,
};

type SessionFilter = 'all' | 'active' | 'paused' | 'completed' | 'archived';

export default function App() {
  // Theme state (persisted)
  const [theme, setTheme] = useState<ShreyXTheme>(() => {
    try {
      return normalizeTheme(window.localStorage.getItem('shreyx-theme'));
    } catch {
      return 'graphite';
    }
  });

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    if (theme === 'porcelain') {
      document.documentElement.classList.remove('dark');
    } else {
      document.documentElement.classList.add('dark');
    }
    try {
      window.localStorage.setItem('shreyx-theme', theme);
    } catch {
      // ignore storage failure in private contexts
    }
  }, [theme]);

  // Navigation & layout shell
  const [navSection, setNavSection] = useState<NavSection>('home');
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [freeFinderOpen, setFreeFinderOpen] = useState(false);
  const [createProjectModalOpen, setCreateProjectModalOpen] = useState(false);
  const [settingsProject, setSettingsProject] = useState<EnrichedProjectClient | null>(null);
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [authModalMode, setAuthModalMode] = useState<'signin' | 'signup'>('signin');
  const [connectionsTab, setConnectionsTab] = useState<ConnectionsTabId>('overview');
  const [authState, setAuthState] = useState<AuthStateResponse | null>(null);
  const [connectionIssuesCount, setConnectionIssuesCount] = useState(0);
  const [sessionFilter, setSessionFilter] = useState<SessionFilter>('all');
  const [sidebarSearch, setSidebarSearch] = useState('');
  const [collapsedProjects, setCollapsedProjects] = useState<Record<string, boolean>>({});
  const [renamingSessionId, setRenamingSessionId] = useState<string | null>(null);
  const [renameSessionDraft, setRenameSessionDraft] = useState('');

  // Core backend data
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [projects, setProjects] = useState<EnrichedProjectClient[]>([]);
  const [defaultProjectsDir, setDefaultProjectsDir] = useState<string>('');
  const [activeProjectId, setActiveProjectId] = useState<string>(() => {
    try {
      return window.localStorage.getItem('shreyx-active-project') || '';
    } catch {
      return '';
    }
  });
  const [providers, setProviders] = useState<ProviderWithStatus[]>([]);
  const [routingPolicy, setRoutingPolicy] = useState<RoutingPolicy>(DEFAULT_POLICY);
  const [sessions, setSessions] = useState<SessionRecord[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [sessionDetail, setSessionDetail] = useState<SessionDetailResponse | null>(null);
  const [approvals, setApprovals] = useState<ApprovalRequest[]>([]);
  const [auditEvents, setAuditEvents] = useState<AuditEvent[]>([]);
  const [evaluations, setEvaluations] = useState<EvaluationRun[]>([]);
  const [schedules, setSchedules] = useState<ScheduledTaskRecord[]>([]);

  // Workspace explorer & Git state
  const [currentDir, setCurrentDir] = useState('.');
  const [workspaceEntries, setWorkspaceEntries] = useState<WorkspaceFileEntry[]>([]);
  const [rootWorkspaceFiles, setRootWorkspaceFiles] = useState<WorkspaceFileEntry[]>([]);
  const [gitState, setGitState] = useState<WorkspaceGitResponse | null>(null);

  // Dockable session panes
  const [activeRightPane, setActiveRightPane] = useState<DockPaneId | null>(null);
  const [activeEditorFile, setActiveEditorFile] = useState<string | null>(null);

  // Composer state (shared seamlessly across Home and Active Session)
  const [prompt, setPrompt] = useState('');
  const [runMode, setRunMode] = useState<'autonomous' | 'plan_only'>('autonomous');
  const [selectedRole, setSelectedRole] = useState<AgentRole>('orchestrator');
  const [selectedModelOverride, setSelectedModelOverride] = useState('');
  const [reasoningEffort, setReasoningEffort] = useState<ReasoningEffort>('auto');
  const [environment, setEnvironment] = useState<ExecutionEnvironment>('local');
  const [attachedFiles, setAttachedFiles] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);

  // Loading, auth gate, & toast notification
  const [authChecking, setAuthChecking] = useState(true);
  const [workspaceLoading, setWorkspaceLoading] = useState(false);
  const [workspaceLoaded, setWorkspaceLoaded] = useState(false);
  const [authNotice, setAuthNotice] = useState<string | null>(null);
  const [deviceGitHubCount, setDeviceGitHubCount] = useState(0);
  const [deviceMcpCount, setDeviceMcpCount] = useState(0);
  const intendedRouteRef = useRef<{ section: NavSection; sessionId: string | null } | null>(null);
  const [toast, setToast] = useState<{ msg: string; tone: 'info' | 'error' | 'success' } | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const notify = useCallback((msg: string, tone: 'info' | 'error' | 'success' = 'info') => {
    setToast({ msg, tone });
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 3800);
  }, []);

  const authPhase = useMemo(
    () => resolveAppAuthPhase(authChecking, authState),
    [authChecking, authState]
  );

  // Completely clears all in-memory workspace state on sign-out, account deletion, or 401 session expiry
  const clearWorkspaceState = useCallback(() => {
    setHealth(null);
    setProjects([]);
    setActiveProjectId('');
    setProviders([]);
    setRoutingPolicy(DEFAULT_POLICY);
    setSessions([]);
    setActiveSessionId(null);
    setSessionDetail(null);
    setApprovals([]);
    setAuditEvents([]);
    setEvaluations([]);
    setSchedules([]);
    setCurrentDir('.');
    setWorkspaceEntries([]);
    setRootWorkspaceFiles([]);
    setGitState(null);
    setActiveRightPane(null);
    setActiveEditorFile(null);
    setPrompt('');
    setAttachedFiles([]);
    setPaletteOpen(false);
    setFreeFinderOpen(false);
    setCreateProjectModalOpen(false);
    setSettingsProject(null);
    setAuthModalOpen(false);
    setMobileDrawerOpen(false);
    setConnectionIssuesCount(0);
    setDeviceGitHubCount(0);
    setDeviceMcpCount(0);
    setWorkspaceLoaded(false);
    setWorkspaceLoading(false);
  }, []);

  const activeProject = useMemo(
    () => projects.find((p) => p.id === activeProjectId) ?? projects[0] ?? null,
    [projects, activeProjectId]
  );

  // Build model options for Composer dropdown
  const availableModels = useMemo<ComposerModelOption[]>(() => {
    const list: ComposerModelOption[] = [];
    for (const p of providers) {
      if (!p.enabled) continue;
      const ready = p.locality === 'local' ? p.lastStatus !== 'error' : p.credentialConfigured;
      for (const m of p.models) {
        if (!m.enabled) continue;
        list.push({
          id: m.id,
          label: m.displayName,
          providerName: p.name,
          locality: p.locality,
          ready,
          reasoning: m.capabilities.reasoning,
        });
      }
    }
    return list;
  }, [providers]);

  const activeAutoModelLabel = useMemo(() => {
    const readyFirst = availableModels.find((m) => m.ready);
    if (routingPolicy.mode === 'manual' && routingPolicy.manualModelId) {
      return availableModels.find((m) => m.id === routingPolicy.manualModelId)?.label ?? routingPolicy.mode;
    }
    return readyFirst ? readyFirst.label : routingPolicy.mode;
  }, [availableModels, routingPolicy]);

  // Core data fetchers
  const refreshCoreData = useCallback(async () => {
    const [
      healthRes,
      projRes,
      provRes,
      policyRes,
      sessRes,
      appRes,
      auditRes,
      evalRes,
      schedRes,
    ] = await Promise.all([
      api.getHealth(),
      api.listProjects(),
      api.listProviders(),
      api.getRoutingPolicy(),
      api.listSessions(),
      api.listApprovals(),
      api.listAudit(80),
      api.listEvaluations(),
      api.listSchedules(),
    ]);

    setHealth(healthRes);
    setProjects(projRes.projects);
    setDefaultProjectsDir(projRes.defaultProjectsDir || '');
    setProviders(provRes.providers);
    setRoutingPolicy(policyRes.policy);
    setSessions(sessRes.sessions);
    setApprovals(appRes.approvals);
    setAuditEvents(auditRes.events);
    setEvaluations(evalRes.evaluations);
    setSchedules(schedRes.schedules);

    setActiveProjectId((prev) => {
      if (prev && projRes.projects.some((p) => p.id === prev)) return prev;
      const nextId = projRes.projects[0]?.id ?? '';
      try {
        if (nextId) window.localStorage.setItem('shreyx-active-project', nextId);
      } catch {
        // ignore storage errors
      }
      return nextId;
    });
  }, []);

  const refreshAuthAndDevice = useCallback(async () => {
    const authRes = await ecosystemApi.getAuthState();
    setAuthState(authRes);

    if (!authRes.authenticated || !authRes.account) {
      clearWorkspaceState();
      return authRes;
    }

    // Apply account-preferred default run mode & theme if present
    if (authRes.account.workspacePreferences?.defaultRunMode) {
      setRunMode(authRes.account.workspacePreferences.defaultRunMode);
    }
    if (authRes.account.workspacePreferences?.preferredTheme) {
      setTheme(normalizeTheme(authRes.account.workspacePreferences.preferredTheme));
    }

    try {
      const devRes = await ecosystemApi.getDeviceSummary();
      setConnectionIssuesCount(devRes.healthIssues.length);
      setDeviceGitHubCount(devRes.counts.githubConnections);
      setDeviceMcpCount(devRes.counts.mcpServers);
    } catch {
      // ignore transient device summary error
    }
    return authRes;
  }, [clearWorkspaceState]);

  const handleSignOut = useCallback(
    async (noticeMessage = 'Signed out of your ShreyX account. Device-level GitHub and MCP connections remain intact.') => {
      try {
        await Promise.allSettled([ecosystemApi.signOut(), signOutFirebase()]);
      } catch {
        // always tear down local auth state even if network call fails
      }
      clearWorkspaceState();
      setAuthState((prev) => ({
        authenticated: false,
        offlineLocalMode: false,
        account: null,
        sessionId: null,
        onboardingCompleted: false,
        deviceAccounts: [],
        googleOAuthConfigured: prev?.googleOAuthConfigured ?? false,
        firebaseAuthConfigured: prev?.firebaseAuthConfigured ?? isFirebaseConfigured,
      }));
      setAuthNotice(noticeMessage);
      window.history.replaceState(null, '', '/signin');
      notify('Signed out. Device connections were preserved.', 'info');
    },
    [clearWorkspaceState, notify]
  );

  // Global 401 unauthorized listener: immediately evicts workspace and returns to /signin if session expires or is revoked
  useEffect(() => {
    const onUnauthorized = () => {
      clearWorkspaceState();
      setAuthState((prev) => ({
        authenticated: false,
        offlineLocalMode: false,
        account: null,
        sessionId: null,
        onboardingCompleted: false,
        deviceAccounts: [],
        googleOAuthConfigured: prev?.googleOAuthConfigured ?? false,
      }));
      setAuthNotice('Your session expired or was revoked. Sign in again to continue.');
      if (window.location.pathname !== '/signin' && window.location.pathname !== '/signup') {
        window.history.replaceState(null, '', '/signin');
      }
    };
    setApiUnauthorizedHandler(onUnauthorized);
    setEcosystemUnauthorizedHandler(onUnauthorized);
    return () => {
      setApiUnauthorizedHandler(null);
      setEcosystemUnauthorizedHandler(null);
    };
  }, [clearWorkspaceState]);

  const loadWorkspaceFiles = useCallback(async (projectId: string, dir = '.', sessionId?: string) => {
    try {
      const res = await api.listWorkspaceFiles(projectId, dir, sessionId);
      setCurrentDir(res.directory);
      setWorkspaceEntries(res.entries);
      if (dir === '.') {
        setRootWorkspaceFiles(res.entries);
      }
    } catch {
      // ignore if workspace unavailable
    }
  }, []);

  const loadWorkspaceGit = useCallback(async (projectId: string, sessionId?: string) => {
    try {
      const res = await api.getWorkspaceGit(projectId, sessionId);
      setGitState(res);
    } catch {
      setGitState(null);
    }
  }, []);

  const loadSessionDetail = useCallback(async (sessionId: string) => {
    try {
      const detail = await api.getSession(sessionId);
      setSessionDetail(detail);
      setSessions((prev) => prev.map((s) => (s.id === detail.session.id ? detail.session : s)));
    } catch {
      // ignore transient error
    }
  }, []);

  // Step 1: On application launch, ONLY verify the authentication session (never fetch workspace data pre-auth)
  useEffect(() => {
    let active = true;
    const initialParsed = parseAppRoute(window.location.pathname);
    if (initialParsed.kind === 'workspace' && initialParsed.section) {
      intendedRouteRef.current = {
        section: initialParsed.section,
        sessionId: initialParsed.sessionId ?? null,
      };
    } else if (initialParsed.kind === 'auth' && initialParsed.authMode) {
      setAuthModalMode(initialParsed.authMode);
    }

    (async () => {
      try {
        const authRes = await refreshAuthAndDevice();
        // If backend session was reset (e.g. container cold-start) but Firebase Auth has a persisted user,
        // transparently restore both their server session and Firestore profile.
        if (!authRes.authenticated && isFirebaseConfigured) {
          const firebaseUser = await new Promise<import('firebase/auth').User | null>((resolve) => {
            const unsub = onAuthStateChanged(firebaseAuth, (u) => {
              unsub();
              resolve(u);
            });
          });
          if (firebaseUser && active) {
            try {
              const profile = await loadOrCreateFirestoreProfile(firebaseUser);
              const idToken = await firebaseUser.getIdToken();
              await ecosystemApi.syncFirebaseSession({
                idToken,
                profile: {
                  displayName: profile.displayName,
                  bio: profile.bio,
                  avatarColor: profile.avatarColor,
                  onboardingCompleted: profile.onboardingCompleted,
                  roleFocus: profile.roleFocus,
                  defaultRunMode: profile.defaultRunMode,
                  preferredTheme: profile.preferredTheme,
                },
              });
              if (active) {
                await refreshAuthAndDevice();
              }
            } catch {
              // Fall back cleanly to sign-in screen if token sync fails
            }
          }
        }
      } catch {
        if (active) {
          setAuthState({
            authenticated: false,
            offlineLocalMode: false,
            account: null,
            sessionId: null,
            onboardingCompleted: false,
            deviceAccounts: [],
            googleOAuthConfigured: false,
            firebaseAuthConfigured: isFirebaseConfigured,
          });
        }
      } finally {
        if (active) setAuthChecking(false);
      }
    })();

    return () => {
      active = false;
    };
  }, [refreshAuthAndDevice]);

  // Step 2: Enforce URL route guarding whenever authPhase changes (and handle browser back/forward)
  useEffect(() => {
    const syncRoute = () => {
      const resolution = resolveRouteForPhase(authPhase, window.location.pathname);
      if (resolution.shouldRedirect) {
        window.history.replaceState(null, '', resolution.targetPath);
      }
      if (authPhase === 'unauthenticated' && resolution.authMode) {
        setAuthModalMode(resolution.authMode);
      }
      if (authPhase === 'authenticated') {
        const target = intendedRouteRef.current;
        if (target) {
          intendedRouteRef.current = null;
          setNavSection(target.section);
          if (target.sessionId) setActiveSessionId(target.sessionId);
          window.history.replaceState(null, '', buildWorkspacePath(target.section, target.sessionId));
        } else if (resolution.section) {
          setNavSection(resolution.section);
          if (resolution.sessionId) setActiveSessionId(resolution.sessionId);
        }
      }
    };

    syncRoute();
    window.addEventListener('popstate', syncRoute);
    return () => window.removeEventListener('popstate', syncRoute);
  }, [authPhase]);

  // Step 3: Load protected workspace data ONLY after full authentication & onboarding completion
  useEffect(() => {
    if (authPhase !== 'authenticated') return;
    let active = true;
    setWorkspaceLoading(true);
    (async () => {
      try {
        await refreshCoreData();
        if (active) setWorkspaceLoaded(true);
      } catch (err) {
        if (active) {
          const typed = err as Error & { status?: number };
          if (typed.status !== 401) {
            notify(typed.message || 'Failed to load ShreyX workspace.', 'error');
          }
        }
      } finally {
        if (active) setWorkspaceLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [authPhase, authState?.account?.id, refreshCoreData, notify]);

  // Keep browser URL synchronized with authenticated workspace navigation
  useEffect(() => {
    if (authPhase !== 'authenticated' || !workspaceLoaded) return;
    const nextPath = buildWorkspacePath(navSection, navSection === 'session' ? activeSessionId : null);
    if (window.location.pathname !== nextPath) {
      window.history.replaceState(null, '', nextPath);
    }
  }, [authPhase, workspaceLoaded, navSection, activeSessionId]);

  // Load workspace files & git ONLY when authenticated and activeProject is ready
  const activeWorktreeSessionId =
    navSection === 'session' && sessionDetail?.session.projectId === activeProject?.id
      ? sessionDetail?.session.id
      : undefined;

  useEffect(() => {
    if (authPhase !== 'authenticated' || !activeProject) return;
    void loadWorkspaceFiles(activeProject.id, '.', activeWorktreeSessionId);
    void loadWorkspaceGit(activeProject.id, activeWorktreeSessionId);
  }, [authPhase, activeProject?.id, activeWorktreeSessionId, loadWorkspaceFiles, loadWorkspaceGit]);

  // Load session detail ONLY when authenticated and activeSessionId changes
  useEffect(() => {
    if (authPhase !== 'authenticated') return;
    if (!activeSessionId) {
      setSessionDetail(null);
      return;
    }
    void loadSessionDetail(activeSessionId);
  }, [authPhase, activeSessionId, loadSessionDetail]);

  // Live polling while authenticated session or any subagent is running
  const isSessionRunning = Boolean(
    authPhase === 'authenticated' &&
      sessionDetail &&
      (sessionDetail.running ||
        ['understand', 'gather_context', 'plan', 'execute', 'observe', 'evaluate', 'correct', 'verify'].includes(
          sessionDetail.session.status
        ) ||
        sessionDetail.subagents.some((s) => s.status === 'running' || s.status === 'queued'))
  );

  useEffect(() => {
    if (authPhase !== 'authenticated' || !activeSessionId || !isSessionRunning) return;
    const id = window.setInterval(() => {
      void loadSessionDetail(activeSessionId);
      if (activeProject) {
        void loadWorkspaceGit(activeProject.id, activeSessionId);
      }
    }, 1500);
    return () => window.clearInterval(id);
  }, [authPhase, activeSessionId, isSessionRunning, activeProject, loadSessionDetail, loadWorkspaceGit]);

  // Global workspace keyboard shortcuts ONLY active when authenticated
  useEffect(() => {
    if (authPhase !== 'authenticated') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((v) => !v);
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        setSidebarCollapsed((v) => !v);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [authPhase]);

  // Switch active project cleanly without mixing file context or session state across projects
  const selectProject = useCallback(
    (projectId: string, opts?: { navigateHome?: boolean; keepSession?: boolean }) => {
      const target = projects.find((p) => p.id === projectId);
      if (!target) return;

      setActiveProjectId(projectId);
      try {
        window.localStorage.setItem('shreyx-active-project', projectId);
      } catch {
        // ignore storage failure
      }

      // Reset transient per-project workspace context so files never bleed between projects
      setCurrentDir('.');
      setAttachedFiles([]);
      setActiveEditorFile(null);
      setCollapsedProjects((prev) => ({ ...prev, [projectId]: false }));

      // Apply per-project composer defaults when defined
      if (target.settings?.defaultRunMode) {
        setRunMode(target.settings.defaultRunMode);
      }
      if (target.settings?.defaultExecutionTarget) {
        setEnvironment(target.settings.defaultExecutionTarget);
      }
      if (target.settings?.preferredModelId) {
        setSelectedModelOverride(target.settings.preferredModelId);
      }

      if (!opts?.keepSession) {
        const currentSession = sessions.find((s) => s.id === activeSessionId);
        if (currentSession && currentSession.projectId !== projectId) {
          setActiveSessionId(null);
          setSessionDetail(null);
          if (navSection === 'session') {
            setNavSection('home');
          }
        }
      }

      if (opts?.navigateHome) {
        setNavSection('home');
      }

      void api
        .markProjectOpened(projectId)
        .then((res) => {
          setProjects((prev) => prev.map((p) => (p.id === projectId ? res.project : p)));
        })
        .catch(() => {
          // non-blocking lastOpenedAt update
        });
    },
    [projects, sessions, activeSessionId, navSection]
  );

  // Open a session cleanly (always aligns active project to session's original project)
  const openSession = useCallback(
    (sessionId: string) => {
      const target = sessions.find((s) => s.id === sessionId);
      if (target && target.projectId !== activeProjectId) {
        selectProject(target.projectId, { keepSession: true });
      }
      setActiveSessionId(sessionId);
      setNavSection('session');
      setMobileDrawerOpen(false);
    },
    [sessions, activeProjectId, selectProject]
  );

  const openSessionsNav = useCallback(() => {
    const projectSessions = sessions.filter((s) => s.projectId === activeProject?.id && !s.archived);
    if (activeSessionId && sessions.some((s) => s.id === activeSessionId && s.projectId === activeProject?.id)) {
      setNavSection('session');
    } else if (projectSessions[0]) {
      openSession(projectSessions[0].id);
    } else if (sessions[0]) {
      openSession(sessions[0].id);
    } else {
      setNavSection('home');
    }
    setMobileDrawerOpen(false);
  }, [activeSessionId, sessions, activeProject?.id, openSession]);

  // Format prompt with attached files & target environment when non-default
  const buildDispatchedPrompt = useCallback(
    (rawText: string) => {
      const parts: string[] = [];
      if (attachedFiles.length > 0) {
        parts.push(`Context files: ${attachedFiles.map((f) => `@${f}`).join(', ')}`);
      }
      if (environment !== 'local') {
        parts.push(`Target environment: ${environment}`);
      }
      parts.push(rawText.trim());
      return parts.join('\n\n');
    },
    [attachedFiles, environment]
  );

  // Start a new session straight from Home screen prompt
  const handleStartNewSessionWithPrompt = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeProject || !prompt.trim() || submitting) return;
    setSubmitting(true);
    const rawText = prompt.trim();
    const title = rawText.length > 56 ? `${rawText.slice(0, 56).trim()}…` : rawText;
    const dispatched = buildDispatchedPrompt(rawText);
    try {
      const { session } = await api.createSession({
        projectId: activeProject.id,
        title,
        mode: runMode,
        routingMode: activeProject.settings?.routingModeOverride || routingPolicy.mode,
        executionTarget: environment === 'worktree' ? 'worktree' : 'local',
      });
      setSessions((prev) => [session, ...prev]);
      setActiveSessionId(session.id);
      setNavSection('session');
      setPrompt('');
      setAttachedFiles([]);

      await api.runSessionTurn(session.id, {
        prompt: dispatched,
        mode: runMode,
        role: selectedRole,
        modelOverrideId: selectedModelOverride || null,
        reasoningEffort,
      });
      await loadSessionDetail(session.id);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to start session.', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  // Send a turn inside an existing session
  const dispatchTurnToActiveSession = async (rawText: string) => {
    if (!activeSessionId || !rawText.trim() || submitting) return;
    setSubmitting(true);
    const dispatched = buildDispatchedPrompt(rawText);
    try {
      await api.runSessionTurn(activeSessionId, {
        prompt: dispatched,
        mode: runMode,
        role: selectedRole,
        modelOverrideId: selectedModelOverride || null,
        reasoningEffort,
      });
      setPrompt('');
      setAttachedFiles([]);
      await loadSessionDetail(activeSessionId);
      if (activeProject) void loadWorkspaceGit(activeProject.id);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to run session turn.', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmitSessionPrompt = async (e: React.FormEvent) => {
    e.preventDefault();
    await dispatchTurnToActiveSession(prompt);
  };

  const handleDeleteSession = async (sessionId: string) => {
    try {
      await api.deleteSession(sessionId);
      setSessions((prev) => prev.filter((s) => s.id !== sessionId));
      if (activeSessionId === sessionId) {
        setActiveSessionId(null);
        setSessionDetail(null);
        setNavSection('home');
      }
      notify('Session deleted.', 'info');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to delete session.', 'error');
    }
  };

  const handleRenameSession = async (sessionId: string, nextTitle: string) => {
    const trimmed = nextTitle.trim();
    setRenamingSessionId(null);
    if (!trimmed) return;
    try {
      const { session } = await api.updateSession(sessionId, { title: trimmed });
      setSessions((prev) => prev.map((s) => (s.id === sessionId ? session : s)));
      if (sessionDetail?.session.id === sessionId) {
        setSessionDetail((prev) => (prev ? { ...prev, session } : prev));
      }
      notify('Session renamed.', 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to rename session.', 'error');
    }
  };

  const handleArchiveSession = async (sessionId: string, archived: boolean) => {
    try {
      const { session } = await api.updateSession(sessionId, { archived });
      setSessions((prev) => prev.map((s) => (s.id === sessionId ? session : s)));
      if (sessionDetail?.session.id === sessionId) {
        setSessionDetail((prev) => (prev ? { ...prev, session } : prev));
      }
      notify(archived ? 'Session archived.' : 'Session restored.', 'info');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to update session.', 'error');
    }
  };

  const handleCreateCheckpoint = async (projectId?: string) => {
    const pid = projectId || activeProject?.id;
    if (!pid) return;
    try {
      const res = await api.createCheckpoint(pid, `shreyx-${new Date().toISOString().slice(11, 19).replace(/:/g, '')}`);
      notify(res.message || 'Checkpoint created.', 'success');
      void loadWorkspaceGit(pid);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Checkpoint failed.', 'error');
    }
  };

  const handleRollbackFile = async (relPath: string) => {
    if (!activeProject || !activeSessionId) return;
    try {
      const res = await api.rollbackFile(activeProject.id, activeSessionId, relPath);
      notify(res.message, 'success');
      await loadSessionDetail(activeSessionId);
      void loadWorkspaceGit(activeProject.id);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Rollback failed.', 'error');
    }
  };

  const handleResolveApproval = async (
    approvalId: string,
    decision: 'approved' | 'denied',
    options?: { scopeMode?: ApprovalScopeMode }
  ) => {
    try {
      const res = await api.resolveApproval(approvalId, decision, undefined, {
        autoResume: decision === 'approved',
        scopeMode: options?.scopeMode,
      });
      notify(
        res.resumed ? `${res.message} Continuing task...` : res.message,
        decision === 'approved' ? (res.toolOk === false ? 'error' : 'success') : 'info'
      );
      if (activeSessionId) await loadSessionDetail(activeSessionId);
      await refreshCoreData();
      return res;
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to resolve approval.', 'error');
      return undefined;
    }
  };

  const handleAnswerQuestion = async (
    requestId: string,
    answers: QuestionAnswerItem[],
    options?: { skipped?: boolean }
  ) => {
    try {
      const res = await api.answerQuestionRequest(requestId, answers, {
        skipped: Boolean(options?.skipped),
        autoResume: true,
      });
      notify(res.message, 'success');
      if (activeSessionId) await loadSessionDetail(activeSessionId);
      await refreshCoreData();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to submit answers.', 'error');
    }
  };

  const handleChangeRoutingMode = async (mode: RoutingMode) => {
    try {
      const res = await api.updateRoutingPolicy({ mode });
      setRoutingPolicy(res.policy);
      notify(`Routing switched to ${mode}.`, 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to change routing mode.', 'error');
    }
  };

  const handleSlashAction = (action: SlashCommandDef['action']) => {
    switch (action) {
      case 'plan':
        setRunMode('plan_only');
        notify('Switched Run Configuration to Plan First.', 'info');
        break;
      case 'review':
        if (navSection === 'session') setActiveRightPane('review');
        else notify('Open a session to inspect Git code review.', 'info');
        break;
      case 'terminal':
        if (navSection === 'session') setActiveRightPane('terminal');
        else notify('Open a session to launch the integrated terminal.', 'info');
        break;
      case 'browser':
        if (navSection === 'session') setActiveRightPane('browser');
        else notify('Open a session to launch browser preview.', 'info');
        break;
      case 'agents':
        if (navSection === 'session') setActiveRightPane('agents');
        else setNavSection('agents');
        break;
      case 'checkpoint':
        void handleCreateCheckpoint();
        break;
      case 'schedule':
        setNavSection('schedules');
        break;
      case 'test':
        setPrompt('Run the workspace test suite and lint checks, then report exact pass/fail results.');
        break;
    }
  };

  const handleInspectFileFromPalette = (relPath: string) => {
    setActiveEditorFile(relPath);
    setActiveRightPane('editor');
    if (activeSessionId) {
      setNavSection('session');
    } else if (sessions[0]) {
      setActiveSessionId(sessions[0].id);
      setNavSection('session');
    }
  };

  // Filtered project-grouped sessions for sidebar Projects & Sessions tree
  const filteredSessions = useMemo(() => {
    const q = sidebarSearch.trim().toLowerCase();
    return sessions.filter((s) => {
      if (sessionFilter === 'archived') {
        if (!s.archived) return false;
      } else {
        if (s.archived) return false;
        if (sessionFilter === 'active') {
          if (['completed', 'failed', 'cancelled', 'paused'].includes(s.status)) return false;
        } else if (sessionFilter === 'paused') {
          if (s.status !== 'paused') return false;
        } else if (sessionFilter === 'completed') {
          if (!['completed', 'failed', 'cancelled'].includes(s.status)) return false;
        }
      }
      if (!q) return true;
      return s.title.toLowerCase().includes(q);
    });
  }, [sessions, sessionFilter, sidebarSearch]);

  const sidebarProjects = useMemo(() => {
    const q = sidebarSearch.trim().toLowerCase();
    if (!q) return projects;
    return projects.filter((p) => {
      if (p.name.toLowerCase().includes(q) || (p.category || '').toLowerCase().includes(q)) return true;
      return filteredSessions.some((s) => s.projectId === p.id);
    });
  }, [projects, sidebarSearch, filteredSessions]);

  const sessionsByProject = useMemo(() => {
    const map = new Map<string, SessionRecord[]>();
    for (const p of projects) map.set(p.id, []);
    for (const s of filteredSessions) {
      const arr = map.get(s.projectId) ?? [];
      arr.push(s);
      map.set(s.projectId, arr);
    }
    return map;
  }, [projects, filteredSessions]);

  const existingProjectCategories = useMemo(() => {
    const set = new Set<string>();
    for (const p of projects) {
      if (p.category?.trim()) set.add(p.category.trim());
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [projects]);

  const pendingApprovalCount = useMemo(
    () => approvals.filter((a) => a.status === 'pending').length,
    [approvals]
  );

  // Reusable Sidebar Navigation Row
  const renderNavRow = (
    id: string,
    label: string,
    Icon: React.ComponentType<{ className?: string }>,
    active: boolean,
    onClick: () => void,
    count?: number | null
  ) => (
    <button
      key={id}
      type="button"
      onClick={onClick}
      className={`flex h-8 w-full items-center justify-between gap-2 rounded-[var(--sx-radius-sm)] px-2.5 text-[12.5px] transition-colors ${
        active
          ? 'bg-[var(--sx-hover)] font-medium text-[var(--sx-text-primary)]'
          : 'text-[var(--sx-text-secondary)] hover:bg-[var(--sx-hover)]/65 hover:text-[var(--sx-text-primary)]'
      }`}
    >
      <span className="flex min-w-0 items-center gap-2.5">
        <Icon className="h-3.5 w-3.5 shrink-0 text-[var(--sx-text-muted)]" aria-hidden="true" />
        <span className="truncate">{label}</span>
      </span>
      {count !== undefined && count !== null && count > 0 && (
        <span className="font-mono text-[10.5px] text-[var(--sx-text-muted)] tabular-nums">{count}</span>
      )}
    </button>
  );

  // Reusable Sidebar Body (Desktop + Mobile Drawer)
  const renderSidebarContent = () => (
    <div className="flex h-full flex-col bg-[var(--sx-sidebar)] text-[var(--sx-text-secondary)]">
      {/* Top Brand + Utility Icons */}
      <div className="flex h-12 shrink-0 items-center justify-between px-3">
        <button
          type="button"
          onClick={() => {
            setNavSection('home');
            setMobileDrawerOpen(false);
          }}
          className="flex items-center gap-2 rounded-[var(--sx-radius-sm)] px-1.5 py-1 text-left transition-colors hover:bg-[var(--sx-hover)]"
        >
          <span className="flex h-5 w-5 items-center justify-center rounded-[5px] bg-[var(--sx-cta-bg)] font-mono text-[10px] font-bold tracking-tighter text-[var(--sx-cta-fg)]">
            SX
          </span>
          <span className="text-[13.5px] font-semibold tracking-tight text-[var(--sx-text-primary)]">
            ShreyX Code
          </span>
        </button>

        <div className="flex items-center gap-0.5">
          <Button
            variant="icon"
            size="sm"
            onClick={() => setPaletteOpen(true)}
            title="Command palette (⌘K)"
            aria-label="Open command palette"
          >
            <Search className="h-3.5 w-3.5" aria-hidden="true" />
          </Button>
          <Button
            variant="icon"
            size="sm"
            onClick={() => {
              setSidebarCollapsed(true);
              setMobileDrawerOpen(false);
            }}
            title="Collapse sidebar (⌘B)"
            aria-label="Collapse sidebar"
            className="hidden md:inline-flex"
          >
            <PanelLeftClose className="h-3.5 w-3.5" aria-hidden="true" />
          </Button>
          <Button
            variant="icon"
            size="sm"
            onClick={() => setMobileDrawerOpen(false)}
            aria-label="Close navigation menu"
            className="md:hidden"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </Button>
        </div>
      </div>

      {/* Primary Sidebar Action: New Session */}
      <div className="px-3 pb-3 pt-0.5">
        <Button
          variant="primary"
          size="md"
          onClick={() => {
            setNavSection('home');
            setMobileDrawerOpen(false);
          }}
          className="w-full justify-center"
        >
          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
          <span>New session</span>
        </Button>
      </div>

      {/* Organized Functional Navigation Groups + Separate Recent Sessions */}
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-2.5 pb-4">
        <nav aria-label="Primary navigation" className="space-y-3.5">
          {/* Group 1: Workspace */}
          <CollapsibleNavGroup
            label="Workspace"
            rightSlot={
              <button
                type="button"
                onClick={() => setCreateProjectModalOpen(true)}
                title="New project"
                aria-label="Create new project"
                className="inline-flex h-5 w-5 items-center justify-center rounded text-[var(--sx-text-muted)] transition-colors hover:bg-[var(--sx-hover)] hover:text-[var(--sx-text-primary)]"
              >
                <Plus className="h-3 w-3" aria-hidden="true" />
              </button>
            }
          >
            {renderNavRow(
              'projects',
              'Projects',
              FolderGit2,
              navSection === 'projects',
              () => {
                setNavSection('projects');
                setMobileDrawerOpen(false);
              },
              projects.length
            )}
            {renderNavRow(
              'sessions',
              'Sessions',
              MessageSquare,
              navSection === 'session',
              openSessionsNav,
              sessions.filter((s) => !s.archived).length
            )}
          </CollapsibleNavGroup>

          {/* Group 2: Automation */}
          <CollapsibleNavGroup label="Automation">
            {renderNavRow(
              'schedules',
              'Scheduled tasks',
              CalendarClock,
              navSection === 'schedules',
              () => {
                setNavSection('schedules');
                setMobileDrawerOpen(false);
              },
              schedules.length
            )}
            {renderNavRow('agents', 'Agents & skills', Bot, navSection === 'agents', () => {
              setNavSection('agents');
              setMobileDrawerOpen(false);
            })}
          </CollapsibleNavGroup>

          {/* Group 3: Configuration */}
          <CollapsibleNavGroup label="Configuration">
            {renderNavRow(
              'connections',
              'Connections',
              Plug,
              navSection === 'connections',
              () => {
                setConnectionsTab('overview');
                setNavSection('connections');
                setMobileDrawerOpen(false);
              },
              connectionIssuesCount > 0 ? connectionIssuesCount : null
            )}
            {renderNavRow(
              'models',
              'Models & providers',
              Cpu,
              navSection === 'models',
              () => {
                setNavSection('models');
                setMobileDrawerOpen(false);
              },
              availableModels.filter((m) => m.ready).length
            )}
            {renderNavRow(
              'settings',
              'Settings',
              Settings,
              navSection === 'settings',
              () => {
                setNavSection('settings');
                setMobileDrawerOpen(false);
              },
              pendingApprovalCount > 0 ? pendingApprovalCount : null
            )}
          </CollapsibleNavGroup>
        </nav>

        {/* Separate Collapsible Projects & Sessions Tree */}
        <div className="border-t border-[var(--sx-border-subtle)] pt-3">
          <CollapsibleNavGroup
            label="Projects & sessions"
            rightSlot={
              <ActionMenu
                align="right"
                widthClassName="w-40"
                triggerLabel="Filter sessions"
                triggerClassName="inline-flex h-5 items-center gap-1 rounded px-1.5 text-[10.5px] capitalize text-[var(--sx-text-muted)] hover:bg-[var(--sx-hover)] hover:text-[var(--sx-text-primary)]"
                trigger={
                  <>
                    <Filter className="h-2.5 w-2.5" aria-hidden="true" />
                    <span>{sessionFilter}</span>
                  </>
                }
                sections={[
                  {
                    id: 'sess-filter',
                    items: (
                      [
                        { id: 'all', label: 'All sessions' },
                        { id: 'active', label: 'Active' },
                        { id: 'paused', label: 'Paused' },
                        { id: 'completed', label: 'Completed' },
                        { id: 'archived', label: 'Archived' },
                      ] as const
                    ).map((f) => ({
                      id: f.id,
                      label: f.label,
                      checked: sessionFilter === f.id,
                      onSelect: () => setSessionFilter(f.id),
                    })),
                  },
                ]}
              />
            }
          >
            {(projects.length > 4 || sessions.length > 6) && (
              <div className="mb-1.5 px-1">
                <label htmlFor="sidebar-project-search" className="sr-only">
                  Filter projects and sessions
                </label>
                <input
                  id="sidebar-project-search"
                  type="text"
                  value={sidebarSearch}
                  onChange={(e) => setSidebarSearch(e.target.value)}
                  placeholder="Filter projects or sessions..."
                  className="h-7 w-full rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-surface)] px-2 text-[11.5px] text-[var(--sx-text-primary)] placeholder:text-[var(--sx-text-muted)] focus:border-[var(--sx-border-strong)] focus:outline-none"
                />
              </div>
            )}

            {sidebarProjects.length === 0 ? (
              <div className="px-2.5 py-2 text-[11.5px] text-[var(--sx-text-muted)]">No matching projects</div>
            ) : (
              sidebarProjects.map((proj) => {
                const projSessions = sessionsByProject.get(proj.id) ?? [];
                const isActiveProj = proj.id === activeProject?.id;
                const defaultCollapsed = projects.length > 3 && !isActiveProj && !sidebarSearch.trim();
                const collapsed =
                  collapsedProjects[proj.id] !== undefined ? collapsedProjects[proj.id] : defaultCollapsed;

                return (
                  <div key={proj.id} className="mb-1">
                    <div
                      className={`group flex items-center justify-between gap-1 rounded-[var(--sx-radius-sm)] pr-1 transition-colors ${
                        isActiveProj
                          ? 'bg-[var(--sx-hover)]/55 text-[var(--sx-text-primary)]'
                          : 'text-[var(--sx-text-muted)] hover:bg-[var(--sx-hover)]/45 hover:text-[var(--sx-text-secondary)]'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          if (!isActiveProj) {
                            selectProject(proj.id);
                          }
                          setCollapsedProjects((prev) => ({ ...prev, [proj.id]: !collapsed }));
                        }}
                        className="flex min-w-0 flex-1 items-center gap-1.5 px-1.5 py-1 text-left text-[11.5px] font-medium"
                      >
                        {collapsed ? (
                          <ChevronRight className="h-3 w-3 shrink-0 opacity-70" aria-hidden="true" />
                        ) : (
                          <ChevronDown className="h-3 w-3 shrink-0 opacity-70" aria-hidden="true" />
                        )}
                        <ProjectIcon icon={proj.icon} color={proj.color} size="xs" />
                        <span className="truncate">{proj.name}</span>
                        {proj.pinned && <Pin className="h-2.5 w-2.5 shrink-0 opacity-70" aria-hidden="true" />}
                        {!proj.pinned && proj.favorite && (
                          <Star className="h-2.5 w-2.5 shrink-0 fill-current opacity-70" aria-hidden="true" />
                        )}
                      </button>

                      <div className="flex shrink-0 items-center gap-0.5">
                        <span className="font-mono text-[10px] opacity-70 tabular-nums">{projSessions.length}</span>
                        <div className="opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
                          <ActionMenu
                            align="right"
                            widthClassName="w-44"
                            triggerLabel={`Project actions for ${proj.name}`}
                            triggerClassName="inline-flex h-5 w-5 items-center justify-center rounded text-[var(--sx-text-muted)] hover:bg-[var(--sx-surface)] hover:text-[var(--sx-text-primary)]"
                            trigger={<MoreHorizontal className="h-3 w-3" aria-hidden="true" />}
                            sections={[
                              {
                                id: 'sidebar-proj-actions',
                                items: [
                                  {
                                    id: 'new-sess',
                                    label: 'New session',
                                    icon: Plus,
                                    onSelect: () => {
                                      selectProject(proj.id, { navigateHome: true });
                                      setMobileDrawerOpen(false);
                                    },
                                  },
                                  {
                                    id: 'settings',
                                    label: 'Project settings',
                                    icon: Settings,
                                    onSelect: () => setSettingsProject(proj),
                                  },
                                  {
                                    id: 'pin',
                                    label: proj.pinned ? 'Unpin project' : 'Pin project',
                                    icon: Pin,
                                    onSelect: () => {
                                      void api.updateProject(proj.id, { pinned: !proj.pinned }).then(() => refreshCoreData());
                                    },
                                  },
                                ],
                              },
                            ]}
                          />
                        </div>
                      </div>
                    </div>

                    {!collapsed && (
                      <div className="mt-0.5 space-y-0.5 pl-4">
                        {projSessions.length === 0 ? (
                          <div className="px-2 py-1 text-[11px] text-[var(--sx-text-muted)]">
                            {sessionFilter === 'all' ? 'No sessions yet' : `No ${sessionFilter} sessions`}
                          </div>
                        ) : (
                          projSessions.map((s) => {
                            const isSelected = navSection === 'session' && activeSessionId === s.id;
                            const isRenaming = renamingSessionId === s.id;
                            const running = [
                              'understand',
                              'gather_context',
                              'plan',
                              'execute',
                              'observe',
                              'evaluate',
                              'correct',
                              'verify',
                            ].includes(s.status);
                            return (
                              <div
                                key={s.id}
                                className={`group flex items-center justify-between gap-1 rounded-[var(--sx-radius-sm)] pr-1 transition-colors ${
                                  isSelected
                                    ? 'bg-[var(--sx-hover)] text-[var(--sx-text-primary)]'
                                    : 'text-[var(--sx-text-secondary)] hover:bg-[var(--sx-hover)]/60 hover:text-[var(--sx-text-primary)]'
                                }`}
                              >
                                {isRenaming ? (
                                  <form
                                    onSubmit={(e) => {
                                      e.preventDefault();
                                      void handleRenameSession(s.id, renameSessionDraft);
                                    }}
                                    className="flex flex-1 items-center gap-1 px-1.5 py-1"
                                  >
                                    <label htmlFor={`rename-sess-${s.id}`} className="sr-only">
                                      Rename session
                                    </label>
                                    <input
                                      id={`rename-sess-${s.id}`}
                                      type="text"
                                      autoFocus
                                      value={renameSessionDraft}
                                      onChange={(e) => setRenameSessionDraft(e.target.value)}
                                      onKeyDown={(e) => {
                                        if (e.key === 'Escape') setRenamingSessionId(null);
                                      }}
                                      className="h-6 min-w-0 flex-1 rounded border border-[var(--sx-border-strong)] bg-[var(--sx-surface)] px-1.5 text-[11.5px] text-[var(--sx-text-primary)] focus:outline-none"
                                    />
                                    <button
                                      type="submit"
                                      aria-label="Confirm session rename"
                                      className="inline-flex h-5 w-5 items-center justify-center rounded text-[var(--sx-accent)] hover:bg-[var(--sx-surface)]"
                                    >
                                      <Check className="h-3 w-3" aria-hidden="true" />
                                    </button>
                                  </form>
                                ) : (
                                  <>
                                    <button
                                      type="button"
                                      onClick={() => openSession(s.id)}
                                      className="flex min-w-0 flex-1 items-center gap-2 px-2 py-1.5 text-left text-[12px]"
                                    >
                                      {running ? (
                                        <Loader2 className="h-3 w-3 shrink-0 animate-spin text-[var(--sx-accent)]" aria-hidden="true" />
                                      ) : s.status === 'completed' ? (
                                        <CheckCircle2 className="h-3 w-3 shrink-0 text-[var(--sx-success)]" aria-hidden="true" />
                                      ) : (
                                        <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--sx-border-strong)]" />
                                      )}
                                      <span className="truncate">{s.title}</span>
                                    </button>
                                    <div className="opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
                                      <ActionMenu
                                        align="right"
                                        widthClassName="w-44"
                                        triggerLabel={`Actions for ${s.title}`}
                                        triggerClassName="inline-flex h-6 w-6 items-center justify-center rounded text-[var(--sx-text-muted)] hover:bg-[var(--sx-surface)] hover:text-[var(--sx-text-primary)]"
                                        trigger={<MoreHorizontal className="h-3.5 w-3.5" aria-hidden="true" />}
                                        sections={[
                                          {
                                            id: 'sess-row',
                                            items: [
                                              {
                                                id: 'open',
                                                label: 'Open session',
                                                icon: MessageSquare,
                                                onSelect: () => openSession(s.id),
                                              },
                                              {
                                                id: 'rename',
                                                label: 'Rename session',
                                                icon: Pencil,
                                                onSelect: () => {
                                                  setRenamingSessionId(s.id);
                                                  setRenameSessionDraft(s.title);
                                                },
                                              },
                                              {
                                                id: 'archive',
                                                label: s.archived ? 'Restore session' : 'Archive session',
                                                icon: s.archived ? ArchiveRestore : Archive,
                                                onSelect: () => void handleArchiveSession(s.id, !s.archived),
                                              },
                                              {
                                                id: 'delete',
                                                label: 'Delete session',
                                                icon: Trash2,
                                                danger: true,
                                                onSelect: () => void handleDeleteSession(s.id),
                                              },
                                            ],
                                          },
                                        ]}
                                      />
                                    </div>
                                  </>
                                )}
                              </div>
                            );
                          })
                        )}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </CollapsibleNavGroup>
        </div>
      </div>

      {/* Pinned Bottom Account & Active Workspace Footer */}
      <div className="shrink-0 border-t border-[var(--sx-border-subtle)] p-2.5">
        <ActionMenu
          side="top"
          align="left"
          widthClassName="w-60"
          triggerLabel="Account, workspace, and appearance menu"
          triggerClassName="flex w-full items-center justify-between gap-2 rounded-[var(--sx-radius-sm)] px-2 py-1.5 text-left transition-colors hover:bg-[var(--sx-hover)]"
          trigger={
            <>
              <div className="flex min-w-0 items-center gap-2.5">
                {authState?.authenticated && authState.account ? (
                  <span
                    className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[10.5px] font-semibold text-white"
                    style={{ backgroundColor: authState.account.avatarColor }}
                  >
                    {authState.account.displayName.slice(0, 2).toUpperCase()}
                  </span>
                ) : (
                  <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-surface)] font-mono text-[11px] font-medium text-[var(--sx-text-primary)]">
                    {(activeProject?.name || 'W').slice(0, 2).toUpperCase()}
                  </span>
                )}
                <div className="min-w-0">
                  <div className="truncate text-[12px] font-medium text-[var(--sx-text-primary)]">
                    {authState?.authenticated && authState.account
                      ? authState.account.displayName
                      : activeProject?.name || 'Workspace'}
                  </div>
                  <div className="flex items-center gap-1 truncate font-mono text-[10.5px] text-[var(--sx-text-muted)]">
                    <GitBranch className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
                    <span className="truncate">
                      {gitState?.status.branch || activeProject?.defaultBranch || 'main'}
                    </span>
                    {!authState?.authenticated && (
                      <span className="shrink-0 text-[var(--sx-text-muted)]">
                        · {authState?.offlineLocalMode ? 'local' : 'sign in'}
                      </span>
                    )}
                  </div>
                </div>
              </div>
              <MoreHorizontal className="h-3.5 w-3.5 shrink-0 text-[var(--sx-text-muted)]" aria-hidden="true" />
            </>
          }
          sections={[
            {
              id: 'account-quick',
              label: authState?.authenticated && authState.account ? authState.account.email : 'ShreyX Account',
              items: [
                {
                  id: 'auth-action',
                  label: authState?.authenticated ? 'Switch account' : 'Sign in / Create account',
                  icon: LogIn,
                  onSelect: () => {
                    setAuthModalMode('signin');
                    setAuthModalOpen(true);
                    setMobileDrawerOpen(false);
                  },
                },
                {
                  id: 'open-connections',
                  label: 'Connections Center',
                  icon: Plug,
                  onSelect: () => {
                    setConnectionsTab('overview');
                    setNavSection('connections');
                    setMobileDrawerOpen(false);
                  },
                },
                ...(authState?.authenticated
                  ? [
                      {
                        id: 'signout-action',
                        label: 'Sign out',
                        description: 'Preserves device GitHub & MCP',
                        icon: LogOut,
                        onSelect: () => {
                          void handleSignOut();
                        },
                      },
                    ]
                  : []),
              ],
            },
            {
              id: 'theme-quick',
              label: 'Theme',
              items: (['graphite', 'midnight', 'charcoal', 'porcelain'] as const).map((t) => ({
                id: `t-${t}`,
                label: THEME_LABELS[t],
                checked: theme === t,
                onSelect: () => {
                  setTheme(t);
                  notify(`Switched theme to ${THEME_LABELS[t]}.`, 'info');
                },
              })),
            },
            {
              id: 'workspace-footer-ops',
              items: [
                {
                  id: 'cmd-k',
                  label: 'Command palette',
                  shortcut: '⌘K',
                  icon: Search,
                  onSelect: () => setPaletteOpen(true),
                },
                {
                  id: 'open-settings',
                  label: 'Workspace settings',
                  icon: Palette,
                  onSelect: () => {
                    setNavSection('settings');
                    setMobileDrawerOpen(false);
                  },
                },
              ],
            },
          ]}
        />
      </div>
    </div>
  );

  const renderToast = () =>
    toast ? (
      <div
        role="status"
        aria-live="polite"
        className="fixed bottom-4 right-4 z-50 flex items-center gap-2.5 rounded-[var(--sx-radius-md)] border border-[var(--sx-border-strong)] bg-[var(--sx-panel)] px-3.5 py-2 text-[12.5px] text-[var(--sx-text-primary)]"
        style={{ boxShadow: 'var(--sx-shadow-floating)' }}
      >
        <span
          className={`h-1.5 w-1.5 rounded-full ${
            toast.tone === 'error'
              ? 'bg-[var(--sx-danger)]'
              : toast.tone === 'success'
              ? 'bg-[var(--sx-success)]'
              : 'bg-[var(--sx-accent)]'
          }`}
        />
        <span>{toast.msg}</span>
      </div>
    ) : null;

  // STATE 1: Launching — check existing session before rendering anything else
  if (authPhase === 'launching') {
    return <LaunchSplash statusText="Verifying session" />;
  }

  // STATE 2: Unauthenticated — render ONLY the dedicated full-window ShreyX authentication screen
  if (authPhase === 'unauthenticated') {
    return (
      <>
        <AuthScreen
          variant="fullscreen"
          open={true}
          authState={authState}
          initialMode={authModalMode}
          notice={authNotice}
          onModeChange={(nextMode) => {
            setAuthModalMode(nextMode);
            window.history.replaceState(null, '', nextMode === 'signup' ? '/signup' : '/signin');
          }}
          onAuthenticated={async () => {
            setAuthNotice(null);
            await refreshAuthAndDevice();
          }}
          onNotify={notify}
        />
        {renderToast()}
      </>
    );
  }

  // STATE 3: First-time authenticated user — short optional workspace onboarding
  if (authPhase === 'onboarding' && authState?.account) {
    return (
      <>
        <OnboardingView
          account={authState.account}
          theme={theme}
          deviceGitHubCount={deviceGitHubCount}
          deviceMcpCount={deviceMcpCount}
          onPreviewTheme={(nextTheme) => setTheme(nextTheme)}
          onComplete={async (prefs) => {
            const res = await ecosystemApi.completeOnboarding(prefs);
            if (firebaseAuth.currentUser) {
              try {
                await saveFirestoreOnboarding(firebaseAuth.currentUser.uid, prefs);
              } catch {
                // Backend onboarding succeeded; Firestore sync will retry on next profile save
              }
            }
            setTheme(prefs.preferredTheme);
            setRunMode(prefs.defaultRunMode);
            setAuthState((prev) =>
              prev
                ? {
                    ...prev,
                    onboardingCompleted: true,
                    account: res.account,
                  }
                : prev
            );
            notify('Workspace ready.', 'success');
          }}
          onSignOut={async () => {
            await handleSignOut();
          }}
        />
        {renderToast()}
      </>
    );
  }

  // Brief workspace hydration state right after sign-in before main workspace renders
  if (workspaceLoading && !workspaceLoaded) {
    return <LaunchSplash statusText="Loading workspace" />;
  }

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-[var(--sx-canvas)] text-[var(--sx-text-primary)]">
      {/* Desktop Left Sidebar */}
      {!sidebarCollapsed && (
        <aside className="hidden w-[248px] shrink-0 border-r border-[var(--sx-border-subtle)] md:block">
          {renderSidebarContent()}
        </aside>
      )}

      {/* Mobile Drawer Sidebar */}
      {mobileDrawerOpen && (
        <div
          className="fixed inset-0 z-40 flex bg-black/50 md:hidden"
          onClick={(e) => {
            if (e.target === e.currentTarget) setMobileDrawerOpen(false);
          }}
        >
          <aside className="h-full w-[264px] border-r border-[var(--sx-border-subtle)]">
            {renderSidebarContent()}
          </aside>
        </div>
      )}

      {/* Main Content Region */}
      <main className="flex min-w-0 flex-1 flex-col overflow-hidden bg-[var(--sx-canvas)]">
        {/* Minimal Re-open Sidebar / Mobile Menu Header on non-session views */}
        {navSection !== 'session' && (
          <div
            className={`flex h-11 shrink-0 items-center justify-between px-3 sm:px-4 ${
              sidebarCollapsed ? 'flex' : 'flex md:hidden'
            }`}
          >
            <Button
              variant="tertiary"
              size="sm"
              onClick={() => {
                if (window.innerWidth < 768) setMobileDrawerOpen(true);
                else setSidebarCollapsed(false);
              }}
              aria-label="Open sidebar"
            >
              <PanelLeft className="h-4 w-4" aria-hidden="true" />
              <span className="font-medium text-[var(--sx-text-primary)]">ShreyX Code</span>
            </Button>
            <Button
              variant="icon"
              size="sm"
              onClick={() => setPaletteOpen(true)}
              aria-label="Open command palette"
            >
              <Search className="h-4 w-4" aria-hidden="true" />
            </Button>
          </div>
        )}

        {/* Active View Router */}
        <div className="min-h-0 flex-1 overflow-hidden">
          {navSection === 'home' && activeProject && (
            <HomeView
              projects={projects}
              activeProject={activeProject}
              activeBranch={gitState?.status.branch}
              onSelectProject={(pid) => selectProject(pid)}
              onCreateProject={() => setCreateProjectModalOpen(true)}
              onOpenProjectSettings={(p) => setSettingsProject(p)}
              onOpenProjectsPage={() => setNavSection('projects')}
              recentSessions={sessions}
              onOpenSession={openSession}
              prompt={prompt}
              onPromptChange={setPrompt}
              runMode={runMode}
              onRunModeChange={setRunMode}
              selectedRole={selectedRole}
              onRoleChange={setSelectedRole}
              selectedModelOverride={selectedModelOverride}
              onModelOverrideChange={setSelectedModelOverride}
              activeAutoModelLabel={activeAutoModelLabel}
              reasoningEffort={reasoningEffort}
              onReasoningEffortChange={setReasoningEffort}
              environment={environment}
              onEnvironmentChange={setEnvironment}
              availableModels={availableModels}
              workspaceFiles={rootWorkspaceFiles}
              attachedFiles={attachedFiles}
              onAttachFile={(f) => setAttachedFiles((prev) => (prev.includes(f) ? prev : [...prev, f]))}
              onRemoveAttachedFile={(f) => setAttachedFiles((prev) => prev.filter((item) => item !== f))}
              submitting={submitting}
              onStartNewSessionWithPrompt={handleStartNewSessionWithPrompt}
              onSlashAction={handleSlashAction}
              onOpenFreeFinder={() => setFreeFinderOpen(true)}
              onNotify={notify}
            />
          )}

          {navSection === 'home' && !activeProject && (
            <div className="flex h-full flex-col items-center justify-center px-6 text-center">
              <h1 className="text-[22px] font-semibold text-[var(--sx-text-primary)]">Welcome to ShreyX Code</h1>
              <p className="mt-1.5 max-w-md text-[13px] text-[var(--sx-text-secondary)]">
                Create a new local workspace, open an existing directory, or clone a GitHub repository to start coding.
              </p>
              <div className="mt-5">
                <Button variant="primary" size="md" onClick={() => setCreateProjectModalOpen(true)}>
                  <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>New Project</span>
                </Button>
              </div>
            </div>
          )}

          {navSection === 'session' && activeProject && sessionDetail && (
            <WorkspaceView
              project={activeProject}
              projects={projects}
              onSelectProject={(pid) => selectProject(pid, { navigateHome: true })}
              onCreateProject={() => setCreateProjectModalOpen(true)}
              onOpenProjectSettings={(p) => setSettingsProject(p)}
              onOpenProjectsPage={() => setNavSection('projects')}
              session={sessionDetail.session}
              messages={sessionDetail.messages}
              approvals={sessionDetail.approvals}
              questions={sessionDetail.questions ?? []}
              artifacts={sessionDetail.artifacts ?? []}
              subagents={sessionDetail.subagents}
              backups={sessionDetail.backups}
              isRunning={isSessionRunning}
              gitState={gitState}
              currentDir={currentDir}
              workspaceEntries={workspaceEntries}
              allWorkspaceFiles={rootWorkspaceFiles}
              prompt={prompt}
              onPromptChange={setPrompt}
              runMode={runMode}
              onRunModeChange={setRunMode}
              selectedRole={selectedRole}
              onRoleChange={setSelectedRole}
              selectedModelOverride={selectedModelOverride}
              onModelOverrideChange={setSelectedModelOverride}
              activeAutoModelLabel={activeAutoModelLabel}
              reasoningEffort={reasoningEffort}
              onReasoningEffortChange={setReasoningEffort}
              environment={environment}
              onEnvironmentChange={setEnvironment}
              availableModels={availableModels}
              attachedFiles={attachedFiles}
              onAttachFile={(f) => setAttachedFiles((prev) => (prev.includes(f) ? prev : [...prev, f]))}
              onRemoveAttachedFile={(f) => setAttachedFiles((prev) => prev.filter((item) => item !== f))}
              submitting={submitting}
              onSubmitPrompt={handleSubmitSessionPrompt}
              onQuickPrompt={(text) => void dispatchTurnToActiveSession(text)}
              onPauseRun={() => {
                if (activeSessionId) void api.pauseSession(activeSessionId).then(() => loadSessionDetail(activeSessionId));
              }}
              onResumeRun={() => {
                if (activeSessionId) void api.resumeSession(activeSessionId).then(() => loadSessionDetail(activeSessionId));
              }}
              onCancelRun={() => {
                if (activeSessionId) void api.cancelSession(activeSessionId).then(() => loadSessionDetail(activeSessionId));
              }}
              onDeleteSession={() => {
                if (activeSessionId) void handleDeleteSession(activeSessionId);
              }}
              onRedirectRun={async (instruction) => {
                if (!activeSessionId) return;
                await api.redirectSession(activeSessionId, instruction);
                notify('Redirect sent to active session.', 'info');
                await loadSessionDetail(activeSessionId);
              }}
              onResolveApproval={handleResolveApproval}
              onAnswerQuestion={handleAnswerQuestion}
              onSpawnSubagent={async (role, task) => {
                if (!activeSessionId) return;
                await api.spawnSubagent(activeSessionId, { role, task });
                notify(`Launched ${role.replace('_', ' ')} specialist.`, 'success');
                await loadSessionDetail(activeSessionId);
              }}
              onCancelSubagent={async (id) => {
                await api.cancelSubagent(id);
                if (activeSessionId) await loadSessionDetail(activeSessionId);
              }}
              onNavigateDir={(dir) => {
                if (activeProject) void loadWorkspaceFiles(activeProject.id, dir, activeWorktreeSessionId);
              }}
              onRefreshGit={() => {
                if (activeProject) void loadWorkspaceGit(activeProject.id, activeWorktreeSessionId);
              }}
              onCreateCheckpoint={() => void handleCreateCheckpoint(activeProject.id)}
              onRollbackFile={(relPath) => void handleRollbackFile(relPath)}
              onSlashAction={handleSlashAction}
              onOpenFreeFinder={() => setFreeFinderOpen(true)}
              onNotify={notify}
              activeRightPane={activeRightPane}
              onChangeRightPane={setActiveRightPane}
              activeEditorFile={activeEditorFile}
              onChangeEditorFile={setActiveEditorFile}
              sidebarCollapsed={sidebarCollapsed}
              onToggleSidebar={() => {
                if (window.innerWidth < 768) setMobileDrawerOpen(true);
                else setSidebarCollapsed((v) => !v);
              }}
              liveSnapshot={sessionDetail.liveSnapshot}
              onSessionRefresh={() => {
                if (activeSessionId) void loadSessionDetail(activeSessionId);
                if (activeProject) void loadWorkspaceGit(activeProject.id, activeWorktreeSessionId);
              }}
            />
          )}

          {navSection === 'projects' && (
            <ProjectsView
              projects={projects}
              activeProjectId={activeProject?.id ?? ''}
              defaultProjectsDir={defaultProjectsDir}
              onSelectProject={(pid) => {
                selectProject(pid);
                notify(`Switched active project.`, 'info');
              }}
              onOpenProjectWorkspace={(pid) => selectProject(pid, { navigateHome: true })}
              onCreateNewProject={() => setCreateProjectModalOpen(true)}
              onOpenProjectSettings={(p) => setSettingsProject(p)}
              onCheckpoint={(pid) => void handleCreateCheckpoint(pid)}
              onRefresh={refreshCoreData}
              onDefaultProjectsDirChanged={(nextDir) => setDefaultProjectsDir(nextDir)}
              onNotify={notify}
            />
          )}

          {navSection === 'schedules' && activeProject && (
            <ScheduledTasksView
              projects={projects}
              activeProjectId={activeProject.id}
              schedules={schedules}
              onRefresh={refreshCoreData}
              onOpenSession={openSession}
              onNotify={notify}
            />
          )}

          {navSection === 'agents' && (
            <AgentsSkillsView
              providers={providers}
              routingPolicy={routingPolicy}
              health={health}
              subagents={sessionDetail?.subagents ?? []}
              onRefresh={refreshCoreData}
              onNotify={notify}
            />
          )}

          {navSection === 'models' && (
            <ModelsView
              providers={providers}
              routingPolicy={routingPolicy}
              onRefresh={refreshCoreData}
              onOpenFreeFinder={() => setFreeFinderOpen(true)}
              onNotify={notify}
            />
          )}

          {navSection === 'connections' && (
            <ConnectionsView
              authState={authState}
              providers={providers}
              activeProjectId={activeProject?.id}
              initialTab={connectionsTab}
              onRefreshAuth={async () => {
                await refreshAuthAndDevice();
              }}
              onRefreshCore={refreshCoreData}
              onOpenAuthModal={(mode = 'signin') => {
                setAuthModalMode(mode);
                setAuthModalOpen(true);
              }}
              onOpenModelsView={() => setNavSection('models')}
              onOpenFreeFinder={() => setFreeFinderOpen(true)}
              onNotify={(kind, text) => notify(text, kind)}
            />
          )}

          {navSection === 'settings' && activeProject && (
            <SettingsView
              theme={theme}
              onChangeTheme={(next) => {
                setTheme(next);
                notify(`Switched theme to ${THEME_LABELS[next]}.`, 'info');
              }}
              project={activeProject}
              sandbox={health?.sandbox ?? null}
              approvals={approvals}
              auditEvents={auditEvents}
              evaluations={evaluations}
              health={health}
              activeSession={sessionDetail?.session ?? null}
              onRefresh={refreshCoreData}
              onNotify={notify}
            />
          )}
        </div>
      </main>

      {/* Command Palette (⌘K) */}
      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        projects={projects}
        activeProjectId={activeProject?.id ?? ''}
        sessions={sessions}
        workspaceFiles={rootWorkspaceFiles}
        onNavigate={setNavSection}
        onSelectProject={(pid) => {
          selectProject(pid, { navigateHome: navSection === 'session' });
          notify('Switched project.', 'info');
        }}
        onCreateProject={() => setCreateProjectModalOpen(true)}
        onSelectSession={openSession}
        onCreateSession={() => setNavSection('home')}
        onCreateCheckpoint={() => void handleCreateCheckpoint()}
        onChangeRoutingMode={(mode) => void handleChangeRoutingMode(mode)}
        onChangeTheme={(next) => {
          setTheme(next);
          notify(`Switched theme to ${THEME_LABELS[next]}.`, 'info');
        }}
        onInspectFile={handleInspectFileFromPalette}
      />

      {/* Create New / Open / Clone Project Modal */}
      <CreateProjectModal
        open={createProjectModalOpen}
        defaultProjectsDir={defaultProjectsDir}
        existingCategories={existingProjectCategories}
        onClose={() => setCreateProjectModalOpen(false)}
        onCreated={async (created) => {
          await refreshCoreData();
          setActiveProjectId(created.id);
          try {
            window.localStorage.setItem('shreyx-active-project', created.id);
          } catch {
            // ignore storage errors
          }
          setNavSection('home');
          notify(`Project "${created.name}" ready.`, 'success');
        }}
        onOpenGitHubConnections={() => {
          setConnectionsTab('github');
          setNavSection('connections');
        }}
      />

      {/* Per-Project Settings Modal */}
      <ProjectSettingsModal
        open={Boolean(settingsProject)}
        project={settingsProject}
        availableModels={availableModels}
        defaultProjectsDir={defaultProjectsDir}
        onClose={() => setSettingsProject(null)}
        onUpdated={(updated) => {
          setProjects((prev) => prev.map((p) => (p.id === updated.id ? updated : p)));
          setSettingsProject((prev) => (prev && prev.id === updated.id ? updated : prev));
        }}
        onNotify={notify}
      />

      {/* ShreyX Account Switcher Modal (authenticated workspace only) */}
      <AuthScreen
        variant="modal"
        open={authModalOpen}
        authState={authState}
        initialMode={authModalMode}
        onClose={() => setAuthModalOpen(false)}
        onAuthenticated={async () => {
          setAuthNotice(null);
          await refreshAuthAndDevice();
          await refreshCoreData();
        }}
        onNotify={notify}
      />

      {/* ShreyX Free Model Finder Modal */}
      <FreeModelFinderModal
        open={freeFinderOpen}
        onClose={() => setFreeFinderOpen(false)}
        registeredProviders={providers}
        onSelectModel={(modelDbId, label) => {
          setSelectedModelOverride(modelDbId);
          notify(`Selected free model: ${label}`, 'success');
        }}
        onProvidersChanged={refreshCoreData}
        onNotify={notify}
      />

      {renderToast()}
    </div>
  );
}
