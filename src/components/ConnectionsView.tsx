import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Cpu,
  Download,
  ExternalLink,
  FolderGit2,
  GitBranch,
  GitPullRequest,
  Github,
  KeyRound,
  Laptop,
  LayoutGrid,
  Lock,
  LogOut,
  MoreHorizontal,
  Package,
  Plug,
  Plus,
  RefreshCw,
  Search,
  Shield,
  Sliders,
  Sparkles,
  Trash2,
  Upload,
  UserCircle2,
  X,
} from 'lucide-react';
import {
  ecosystemApi,
  type DeviceSummaryResponse,
  type GitHubRepoDetailsResponse,
  type GitHubStatusResponse,
} from '../api/ecosystemClient';
import type { AuthSessionRecord, AuthStateResponse } from '../core/auth/types';
import type { UnifiedConnectionHealthReport } from '../core/connections/types';
import type { DeviceGitHubConnection, GitHubDeviceFlowStart, GitHubRepoSummary } from '../core/github/types';
import type { ProviderWithStatus } from '../core/types';
import { McpMarketplacePanel } from './McpMarketplacePanel';
import { PluginsMarketplacePanel } from './PluginsMarketplacePanel';
import { ActionMenu, Button, VerticalSectionNav, type VerticalNavItem } from './ui/Controls';
import { auth as firebaseAuth, deleteFirebaseAccountData, saveFirestoreProfile, signOutFirebase } from '../lib/firebase';

export type ConnectionsTab = 'overview' | 'accounts' | 'github' | 'mcp' | 'plugins' | 'providers' | 'device';
export type ConnectionsTabId = ConnectionsTab;

interface ConnectionsViewProps {
  authState: AuthStateResponse | null;
  providers: ProviderWithStatus[];
  activeProjectId?: string;
  initialTab?: ConnectionsTab;
  onRefreshAuth: () => Promise<void>;
  onRefreshCore: () => Promise<void>;
  onOpenAuthModal: (mode?: 'signin' | 'signup') => void;
  onOpenModelsView: () => void;
  onOpenFreeFinder: () => void;
  onNotify: (kind: 'info' | 'success' | 'error', text: string) => void;
}

export const ConnectionsView: React.FC<ConnectionsViewProps> = ({
  authState,
  providers,
  activeProjectId,
  initialTab = 'overview',
  onRefreshAuth,
  onRefreshCore,
  onOpenModelsView,
  onOpenFreeFinder,
  onNotify,
}) => {
  const [tab, setTab] = useState<ConnectionsTab>(initialTab);
  const [deviceSummary, setDeviceSummary] = useState<DeviceSummaryResponse | null>(null);
  const [overview, setOverview] = useState<UnifiedConnectionHealthReport | null>(null);
  const [ghStatus, setGhStatus] = useState<GitHubStatusResponse | null>(null);
  const [ghRepos, setGhRepos] = useState<GitHubRepoSummary[]>([]);
  const [ghSearch, setGhSearch] = useState('');
  const [ghLoadingRepos, setGhLoadingRepos] = useState(false);
  const [selectedRepo, setSelectedRepo] = useState<GitHubRepoSummary | null>(null);
  const [repoDetails, setRepoDetails] = useState<GitHubRepoDetailsResponse | null>(null);
  const [loadingDetails, setLoadingDetails] = useState(false);

  // GitHub connection state
  const [ghConnectingOAuth, setGhConnectingOAuth] = useState(false);
  const [ghOAuthNotice, setGhOAuthNotice] = useState<string | null>(null);
  const [advancedGhOpen, setAdvancedGhOpen] = useState(false);
  const ghOAuthPollRef = useRef<number | null>(null);
  const ghOAuthPopupRef = useRef<Window | null>(null);
  const ghOAuthHandledFlowRef = useRef<string | null>(null);
  const [patInput, setPatInput] = useState('');
  const [patShared, setPatShared] = useState(true);
  const [patConnecting, setPatConnecting] = useState(false);
  const [deviceFlow, setDeviceFlow] = useState<GitHubDeviceFlowStart | null>(null);
  const [pollingDevice, setPollingDevice] = useState(false);

  // GitHub MCP Toolset Manager
  const [toolsetsOpen, setToolsetsOpen] = useState(false);
  const [selectedToolsets, setSelectedToolsets] = useState<string[]>([]);
  const [mcpReadOnly, setMcpReadOnly] = useState(false);
  const [savingToolsets, setSavingToolsets] = useState(false);

  // New GitHub repo modal
  const [newRepoOpen, setNewRepoOpen] = useState(false);
  const [newRepoName, setNewRepoName] = useState('');
  const [newRepoDesc, setNewRepoDesc] = useState('');
  const [newRepoPrivate, setNewRepoPrivate] = useState(true);
  const [creatingRepo, setCreatingRepo] = useState(false);

  // Account management state
  const [authSessions, setAuthSessions] = useState<AuthSessionRecord[]>([]);
  const [profileName, setProfileName] = useState('');
  const [profileBio, setProfileBio] = useState('');
  const [showChangePassword, setShowChangePassword] = useState(false);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [showDangerZone, setShowDangerZone] = useState(false);
  const [deletePassword, setDeletePassword] = useState('');
  const [accountBusy, setAccountBusy] = useState(false);

  // Device management state
  const [deviceNameInput, setDeviceNameInput] = useState('');
  const [showBackupSection, setShowBackupSection] = useState(false);
  const [backupJson, setBackupJson] = useState('');
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => {
    setTab(initialTab);
  }, [initialTab]);

  useEffect(() => {
    if (authState?.account) {
      setProfileName(authState.account.displayName);
      setProfileBio(authState.account.bio);
    }
  }, [authState?.account]);

  const loadOverviewData = useCallback(async () => {
    setRefreshing(true);
    try {
      const [devRes, ghRes, ovRes] = await Promise.all([
        ecosystemApi.getDeviceSummary(),
        ecosystemApi.getGitHubStatus(),
        ecosystemApi.getConnectionsOverview(activeProjectId),
      ]);
      setDeviceSummary(devRes);
      setDeviceNameInput(devRes.device.deviceName);
      setGhStatus(ghRes);
      setOverview(ovRes);
      if (ghRes.capabilities?.mcpServer) {
        setSelectedToolsets(ghRes.capabilities.mcpServer.enabledToolsets);
        setMcpReadOnly(ghRes.capabilities.mcpServer.readOnly);
      } else if (ghRes.capabilities?.availableToolsets) {
        setSelectedToolsets(
          ghRes.capabilities.availableToolsets
            .filter((t) => t.group === 'default' || t.group === 'opt_in')
            .map((t) => t.id)
        );
      }
      if (authState?.authenticated) {
        const sessRes = await ecosystemApi.listAuthSessions().catch(() => ({ sessions: [] }));
        setAuthSessions(sessRes.sessions);
      }
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to refresh connection state.');
    } finally {
      setRefreshing(false);
    }
  }, [activeProjectId, authState?.authenticated, onNotify]);

  useEffect(() => {
    void loadOverviewData();
  }, [loadOverviewData]);

  const stopGitHubOAuthWatchers = useCallback(() => {
    if (ghOAuthPollRef.current !== null) {
      window.clearInterval(ghOAuthPollRef.current);
      ghOAuthPollRef.current = null;
    }
  }, []);

  const handleGitHubOAuthConnected = useCallback(
    (info: { flowId?: string | null; login?: string; discoveredRepoCount?: number; mcpStatus?: string; mcpToolCount?: number }) => {
      const flowKey = info.flowId || info.login || 'connected';
      if (ghOAuthHandledFlowRef.current === flowKey) return;
      ghOAuthHandledFlowRef.current = flowKey;

      stopGitHubOAuthWatchers();
      setGhConnectingOAuth(false);
      setGhOAuthNotice(null);
      try {
        if (ghOAuthPopupRef.current && !ghOAuthPopupRef.current.closed) {
          ghOAuthPopupRef.current.close();
        }
      } catch {
        // COOP may prevent cross-origin close
      }
      ghOAuthPopupRef.current = null;

      const login = info.login || 'GitHub';
      const repoCount = typeof info.discoveredRepoCount === 'number' ? info.discoveredRepoCount : null;
      const mcpInfo =
        info.mcpStatus === 'connected'
          ? ` · GitHub MCP connected (${info.mcpToolCount} tools)`
          : ' · Syncing repositories & GitHub MCP...';
      onNotify(
        'success',
        `Connected @${login}${repoCount !== null ? ` (${repoCount} repos)` : ''}${mcpInfo}`
      );
      void loadOverviewData();
      // Quiet follow-up refresh to surface background GitHub Official MCP tool discovery
      window.setTimeout(() => void loadOverviewData(), 4000);
    },
    [loadOverviewData, onNotify, stopGitHubOAuthWatchers]
  );

  // Listen for real GitHub OAuth popup callback (origin-validated postMessage + BroadcastChannel)
  useEffect(() => {
    const handleEventData = (data: Record<string, unknown> | null | undefined) => {
      if (!data) return;
      if (data.type === 'SHREYX_GITHUB_OAUTH_SUCCESS') {
        handleGitHubOAuthConnected({
          flowId: typeof data.flowId === 'string' ? data.flowId : null,
          login: typeof data.login === 'string' ? data.login : undefined,
          discoveredRepoCount: typeof data.discoveredRepoCount === 'number' ? data.discoveredRepoCount : undefined,
          mcpStatus: typeof data.mcpStatus === 'string' ? data.mcpStatus : undefined,
          mcpToolCount: typeof data.mcpToolCount === 'number' ? data.mcpToolCount : undefined,
        });
      } else if (data.type === 'SHREYX_GITHUB_OAUTH_ERROR') {
        stopGitHubOAuthWatchers();
        setGhConnectingOAuth(false);
        onNotify('error', typeof data.error === 'string' ? data.error : 'GitHub OAuth failed.');
      }
    };

    const onMessage = (event: MessageEvent) => {
      const origin = event.origin;
      const trustedOrigin =
        origin === window.location.origin ||
        origin.endsWith('.run.app') ||
        origin.startsWith('http://localhost') ||
        origin.startsWith('http://127.0.0.1');
      if (!trustedOrigin) return;
      handleEventData(event.data as Record<string, unknown>);
    };

    window.addEventListener('message', onMessage);

    let bc: BroadcastChannel | null = null;
    try {
      bc = new BroadcastChannel('shreyx_github_oauth');
      bc.onmessage = (evt) => handleEventData(evt.data as Record<string, unknown>);
    } catch {
      // BroadcastChannel unavailable
    }

    return () => {
      window.removeEventListener('message', onMessage);
      try {
        bc?.close();
      } catch {
        // ignore
      }
      stopGitHubOAuthWatchers();
    };
  }, [handleGitHubOAuthConnected, onNotify, stopGitHubOAuthWatchers]);

  const loadGitHubRepos = useCallback(async () => {
    if (!ghStatus?.activeConnection) {
      setGhRepos([]);
      return;
    }
    setGhLoadingRepos(true);
    try {
      const res = await ecosystemApi.listGitHubRepos(ghSearch.trim() || undefined);
      setGhRepos(res.repos);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to fetch GitHub repositories.');
    } finally {
      setGhLoadingRepos(false);
    }
  }, [ghStatus?.activeConnection, ghSearch, onNotify]);

  useEffect(() => {
    if (tab === 'github' && ghStatus?.activeConnection) {
      const timer = window.setTimeout(() => void loadGitHubRepos(), 180);
      return () => window.clearTimeout(timer);
    }
  }, [tab, ghStatus?.activeConnection, loadGitHubRepos]);

  // ---- One-Click GitHub OAuth (with automatic GitHub App Manifest provisioning & server-side polling) ----
  const handleStartGitHubOAuth = async (selectAccount = false) => {
    stopGitHubOAuthWatchers();
    ghOAuthHandledFlowRef.current = null;
    setGhConnectingOAuth(true);
    setGhOAuthNotice(null);

    // Open popup synchronously inside the click gesture so browsers never block it
    const popupName = `shreyx_github_oauth_${Date.now()}`;
    const popup = window.open('about:blank', popupName, 'width=680,height=780');
    if (!popup) {
      setGhConnectingOAuth(false);
      setGhOAuthNotice('Pop-up blocked by browser. Allow pop-ups for this site and click Connect GitHub again.');
      return;
    }
    ghOAuthPopupRef.current = popup;
    try {
      popup.document.title = 'Connecting to GitHub...';
      popup.document.body.style.background = '#0e0f12';
      popup.document.body.style.color = '#e5e7eb';
      popup.document.body.style.fontFamily = 'system-ui, sans-serif';
      popup.document.body.style.padding = '24px';
      popup.document.body.textContent = 'Opening GitHub authorization...';
    } catch {
      // Cross-origin guard
    }

    try {
      const started = await ecosystemApi.startGitHubOAuth(true, selectAccount);
      if (started.mode === 'oauth') {
        popup.location.href = started.authorizeUrl;
      } else {
        // Submit pre-filled public GitHub App Manifest directly to github.com inside the popup
        const form = document.createElement('form');
        form.method = 'POST';
        form.action = started.actionUrl;
        form.target = popupName;
        form.style.display = 'none';
        const input = document.createElement('input');
        input.type = 'hidden';
        input.name = 'manifest';
        input.value = started.manifestJson;
        form.appendChild(input);
        document.body.appendChild(form);
        form.submit();
        form.remove();
      }

      // Poll server-side flow status every 1s (works reliably even when GitHub COOP headers sever window.opener)
      const startedAt = Date.now();
      ghOAuthPollRef.current = window.setInterval(async () => {
        if (Date.now() - startedAt > 5 * 60 * 1000) {
          stopGitHubOAuthWatchers();
          setGhConnectingOAuth(false);
          return;
        }
        try {
          const statusRes = await ecosystemApi.getGitHubOAuthStatus(started.flowId);
          if (statusRes.status === 'connected') {
            handleGitHubOAuthConnected({
              flowId: started.flowId,
              login: statusRes.login,
              discoveredRepoCount: statusRes.discoveredRepoCount,
              mcpStatus: statusRes.mcpStatus,
              mcpToolCount: statusRes.mcpToolCount,
            });
            return;
          }
          if (statusRes.status === 'error') {
            stopGitHubOAuthWatchers();
            setGhConnectingOAuth(false);
            const errMsg = statusRes.error || 'GitHub authorization failed.';
            setGhOAuthNotice(errMsg);
            onNotify('error', errMsg);
            return;
          }
        } catch {
          // Transient poll error; keep waiting
        }

        if (popup.closed) {
          stopGitHubOAuthWatchers();
          setGhConnectingOAuth(false);
          void loadOverviewData();
        }
      }, 1000);
    } catch (err) {
      popup.close();
      ghOAuthPopupRef.current = null;
      setGhConnectingOAuth(false);
      const msg = err instanceof Error ? err.message : 'Unable to start GitHub connection.';
      setGhOAuthNotice(msg);
      onNotify('error', msg);
    }
  };

  const handleConnectPat = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!patInput.trim()) return;
    setPatConnecting(true);
    try {
      const res = await ecosystemApi.connectGitHubToken({
        token: patInput.trim(),
        sharedAcrossAccounts: patShared,
      });
      setPatInput('');
      setAdvancedGhOpen(false);
      onNotify(
        'success',
        `Connected @${res.connection.login} (${res.discoveredRepoCount} repos) · ${
          res.mcp.status === 'connected'
            ? `GitHub MCP ready (${res.mcp.toolCount} tools)`
            : 'REST & GraphQL capabilities active'
        }`
      );
      await loadOverviewData();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'GitHub token verification failed.');
    } finally {
      setPatConnecting(false);
    }
  };

  const handleStartDeviceFlow = async () => {
    try {
      const started = await ecosystemApi.startGitHubDeviceFlow(true);
      setDeviceFlow(started);
      onNotify('info', `Enter code ${started.userCode} on github.com/login/device`);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to start GitHub Device Flow.');
    }
  };

  const handlePollDeviceFlow = async () => {
    if (!deviceFlow) return;
    setPollingDevice(true);
    try {
      const res = await ecosystemApi.pollGitHubDeviceFlow(deviceFlow.flowId);
      if (res.status === 'connected') {
        setDeviceFlow(null);
        setAdvancedGhOpen(false);
        onNotify('success', `Connected @${res.connection.login} via GitHub Device Flow.`);
        await loadOverviewData();
      } else {
        onNotify('info', res.message || 'Waiting for GitHub authorization...');
      }
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Polling failed.');
    } finally {
      setPollingDevice(false);
    }
  };

  const handleSwitchGitHubActive = async (conn: DeviceGitHubConnection) => {
    try {
      await ecosystemApi.setActiveGitHubConnection(conn.id);
      onNotify('success', `Switched active GitHub identity to @${conn.login}.`);
      await loadOverviewData();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to switch identity.');
    }
  };

  const handleToggleGitHubSharing = async (conn: DeviceGitHubConnection) => {
    try {
      await ecosystemApi.updateGitHubSharing(conn.id, !conn.sharedAcrossAccounts);
      onNotify(
        'info',
        !conn.sharedAcrossAccounts
          ? `@${conn.login} is now shared across ShreyX accounts on this device.`
          : `@${conn.login} is now restricted to the active account.`
      );
      await loadOverviewData();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to update sharing policy.');
    }
  };

  const handleVerifyGitHubHealth = async (conn: DeviceGitHubConnection) => {
    try {
      const res = await ecosystemApi.verifyGitHubHealth(conn.id);
      onNotify(
        res.connection.status === 'connected' ? 'success' : 'error',
        res.connection.status === 'connected'
          ? `Verified @${res.connection.login} (${res.connection.scopes.length} scopes).`
          : res.connection.lastError || `Connection status: ${res.connection.status}`
      );
      await loadOverviewData();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Verification failed.');
    }
  };

  const handleDisconnectGitHub = async (conn: DeviceGitHubConnection) => {
    try {
      await ecosystemApi.disconnectGitHub(conn.id);
      setSelectedRepo(null);
      setRepoDetails(null);
      onNotify('info', `Disconnected @${conn.login} and revoked stored device credential.`);
      await loadOverviewData();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to disconnect.');
    }
  };

  const handleSaveGitHubToolsets = async () => {
    setSavingToolsets(true);
    try {
      const res = await ecosystemApi.updateGitHubMcpToolsets({
        toolsets: selectedToolsets,
        readOnly: mcpReadOnly,
      });
      onNotify(
        res.server.status === 'connected' ? 'success' : 'info',
        res.server.status === 'connected'
          ? `Updated GitHub MCP (${res.server.toolsets.length} toolsets, ${res.server.tools.length} tools).`
          : `Saved GitHub MCP toolset configuration (${res.server.toolsets.length} toolsets).`
      );
      await loadOverviewData();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to update GitHub MCP toolsets.');
    } finally {
      setSavingToolsets(false);
    }
  };

  const handleInspectRepo = async (repo: GitHubRepoSummary) => {
    setSelectedRepo(repo);
    setLoadingDetails(true);
    try {
      const details = await ecosystemApi.getGitHubRepoDetails(repo.owner, repo.name);
      setRepoDetails(details);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to inspect repository.');
    } finally {
      setLoadingDetails(false);
    }
  };

  const handleCloneRepo = async (repo: GitHubRepoSummary) => {
    try {
      const res = await ecosystemApi.cloneGitHubRepo({ fullName: repo.fullName, registerAsProject: true });
      onNotify('success', `Cloned ${repo.fullName} into ${res.clonedPath}.`);
      await onRefreshCore();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Clone failed.');
    }
  };

  const handleCreateRepo = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newRepoName.trim()) return;
    setCreatingRepo(true);
    try {
      const res = await ecosystemApi.createGitHubRepo({
        name: newRepoName.trim(),
        description: newRepoDesc.trim() || undefined,
        private: newRepoPrivate,
        autoInit: true,
      });
      setNewRepoName('');
      setNewRepoDesc('');
      setNewRepoOpen(false);
      onNotify('success', `Created repository ${res.repo.fullName}.`);
      await loadGitHubRepos();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to create repository.');
    } finally {
      setCreatingRepo(false);
    }
  };

  // ---- Account Handlers ----
  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setAccountBusy(true);
    try {
      await ecosystemApi.updateProfile({ displayName: profileName, bio: profileBio });
      if (firebaseAuth.currentUser) {
        await saveFirestoreProfile(firebaseAuth.currentUser.uid, {
          displayName: profileName,
          bio: profileBio,
        });
      }
      await onRefreshAuth();
      onNotify('success', 'Account profile updated.');
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to save profile.');
    } finally {
      setAccountBusy(false);
    }
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setAccountBusy(true);
    try {
      await ecosystemApi.changePassword({ currentPassword, newPassword });
      setCurrentPassword('');
      setNewPassword('');
      setShowChangePassword(false);
      onNotify('success', 'Password updated. Other sessions were signed out.');
      await loadOverviewData();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to change password.');
    } finally {
      setAccountBusy(false);
    }
  };

  const handleSignOut = async () => {
    setAccountBusy(true);
    try {
      await Promise.allSettled([ecosystemApi.signOut(), signOutFirebase()]);
      await onRefreshAuth();
      onNotify('info', 'Signed out. Device-level GitHub and MCP connections remain preserved on this machine.');
    } finally {
      setAccountBusy(false);
    }
  };

  const handleDeleteAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    const isPasswordAccount = authState?.account?.authProvider === 'password';
    if (!deletePassword.trim()) return;
    if (!isPasswordAccount && deletePassword.trim().toUpperCase() !== 'DELETE') {
      onNotify('error', 'Type DELETE to confirm deleting your account.');
      return;
    }
    setAccountBusy(true);
    try {
      await ecosystemApi.deleteAccount(
        isPasswordAccount
          ? { currentPassword: deletePassword }
          : { confirmPhrase: deletePassword.trim() }
      );
      await deleteFirebaseAccountData();
      setDeletePassword('');
      await onRefreshAuth();
      onNotify('info', 'ShreyX account deleted. Device connections were preserved.');
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to delete account.');
    } finally {
      setAccountBusy(false);
    }
  };

  // ---- Device Handlers ----
  const handleRenameDevice = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!deviceNameInput.trim()) return;
    try {
      await ecosystemApi.renameDevice(deviceNameInput.trim());
      onNotify('success', 'Device name updated.');
      await loadOverviewData();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to rename device.');
    }
  };

  const handleExportBackup = async () => {
    try {
      const data = await ecosystemApi.exportNonSecretBackup();
      setBackupJson(JSON.stringify(data, null, 2));
      setShowBackupSection(true);
      onNotify('success', 'Exported non-secret configuration backup.');
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Export failed.');
    }
  };

  const handleImportBackup = async () => {
    try {
      const parsed = JSON.parse(backupJson) as Record<string, unknown>;
      const res = await ecosystemApi.importNonSecretBackup(parsed);
      onNotify('success', `Restored configuration (${res.importedMcp} MCP server(s) imported).`);
      await loadOverviewData();
      await onRefreshCore();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Invalid backup JSON.');
    }
  };

  const configuredProvidersCount = useMemo(
    () => providers.filter((p) => p.enabled && (p.credentialConfigured || p.locality === 'local')).length,
    [providers]
  );

  const navItems: Array<VerticalNavItem<ConnectionsTab>> = useMemo(
    () => [
      {
        id: 'overview',
        label: 'Overview',
        icon: LayoutGrid,
        statusDot: overview && overview.issues.length > 0 ? 'warn' : null,
      },
      {
        id: 'accounts',
        label: 'Accounts',
        icon: UserCircle2,
        group: 'Identity',
        statusDot: authState?.authenticated ? 'ok' : null,
      },
      {
        id: 'github',
        label: 'GitHub',
        icon: Github,
        group: 'Identity',
        meta: ghStatus?.connections.length ? ghStatus.connections.length : null,
        statusDot: ghStatus?.activeConnection
          ? ghStatus.activeConnection.status === 'connected'
            ? 'ok'
            : 'error'
          : null,
      },
      {
        id: 'mcp',
        label: 'MCP Servers',
        icon: Plug,
        group: 'Integrations',
        meta: deviceSummary?.counts.mcpConnected ? deviceSummary.counts.mcpConnected : null,
        statusDot: deviceSummary && deviceSummary.counts.mcpConnected > 0 ? 'ok' : null,
      },
      {
        id: 'plugins',
        label: 'Plugins',
        icon: Package,
        group: 'Integrations',
        meta: deviceSummary?.counts.pluginsEnabled ? deviceSummary.counts.pluginsEnabled : null,
      },
      {
        id: 'providers',
        label: 'Model Providers',
        icon: Cpu,
        group: 'Integrations',
        meta: configuredProvidersCount > 0 ? configuredProvidersCount : null,
      },
      {
        id: 'device',
        label: 'Device & Permissions',
        icon: Laptop,
        group: 'System',
      },
    ],
    [authState?.authenticated, configuredProvidersCount, deviceSummary, ghStatus, overview]
  );

  const activeGh = ghStatus?.activeConnection ?? null;
  const ghCapabilities = ghStatus?.capabilities ?? null;

  return (
    <div className="h-full overflow-y-auto px-5 py-6 sm:px-8">
      <div className="mx-auto max-w-6xl space-y-6">
        {/* Clean Minimal Page Header */}
        <header className="flex items-center justify-between gap-4 border-b border-[var(--sx-border-subtle)] pb-4">
          <div>
            <h1 className="text-[18px] font-semibold tracking-tight text-[var(--sx-text-primary)]">Connections</h1>
            <p className="mt-0.5 text-[12.5px] text-[var(--sx-text-secondary)]">
              Manage your account, device-level GitHub authorization, MCP integrations, plugins, and model providers.
            </p>
          </div>
          <Button
            variant="secondary"
            size="sm"
            disabled={refreshing}
            onClick={() => void loadOverviewData()}
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} aria-hidden="true" />
            Refresh
          </Button>
        </header>

        {/* Settings-Style Vertical Navigation + Focused Content Pane */}
        <div className="md:flex md:items-start md:gap-8">
          <VerticalSectionNav
            ariaLabel="Connections sections"
            items={navItems}
            value={tab}
            onChange={setTab}
          />

          <div className="min-w-0 flex-1">
            {/* ==================== OVERVIEW ==================== */}
            {tab === 'overview' && (
              <div className="space-y-6">
                {/* Compact Health Strip */}
                <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
                  <button
                    type="button"
                    onClick={() => setTab('github')}
                    className="rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] p-3.5 text-left transition-colors hover:border-[var(--sx-border-strong)]"
                  >
                    <div className="flex items-center justify-between text-[11.5px] text-[var(--sx-text-muted)]">
                      <span>GitHub</span>
                      <span
                        className={`h-2 w-2 rounded-full ${
                          activeGh?.status === 'connected' ? 'bg-[var(--sx-success)]' : 'bg-[var(--sx-text-muted)]'
                        }`}
                      />
                    </div>
                    <div className="mt-1.5 truncate text-[14px] font-semibold text-[var(--sx-text-primary)]">
                      {activeGh ? `@${activeGh.login}` : 'Not connected'}
                    </div>
                    <div className="mt-0.5 text-[11px] text-[var(--sx-text-muted)]">
                      {activeGh ? 'Device-scoped' : 'One-click OAuth'}
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => setTab('mcp')}
                    className="rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] p-3.5 text-left transition-colors hover:border-[var(--sx-border-strong)]"
                  >
                    <div className="flex items-center justify-between text-[11.5px] text-[var(--sx-text-muted)]">
                      <span>MCP Servers</span>
                      <Plug className="h-3.5 w-3.5 text-[var(--sx-text-muted)]" aria-hidden="true" />
                    </div>
                    <div className="mt-1.5 font-mono text-[16px] font-semibold text-[var(--sx-text-primary)] tabular-nums">
                      {deviceSummary?.counts.mcpConnected ?? 0}
                      <span className="text-[12px] font-normal text-[var(--sx-text-muted)]">
                        /{deviceSummary?.counts.mcpServers ?? 0}
                      </span>
                    </div>
                    <div className="mt-0.5 text-[11px] text-[var(--sx-text-muted)]">Connected servers</div>
                  </button>

                  <button
                    type="button"
                    onClick={() => setTab('providers')}
                    className="rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] p-3.5 text-left transition-colors hover:border-[var(--sx-border-strong)]"
                  >
                    <div className="flex items-center justify-between text-[11.5px] text-[var(--sx-text-muted)]">
                      <span>Model Providers</span>
                      <Cpu className="h-3.5 w-3.5 text-[var(--sx-text-muted)]" aria-hidden="true" />
                    </div>
                    <div className="mt-1.5 font-mono text-[16px] font-semibold text-[var(--sx-text-primary)] tabular-nums">
                      {configuredProvidersCount}
                    </div>
                    <div className="mt-0.5 text-[11px] text-[var(--sx-text-muted)]">Active inference routes</div>
                  </button>

                  <button
                    type="button"
                    onClick={() => setTab('plugins')}
                    className="rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] p-3.5 text-left transition-colors hover:border-[var(--sx-border-strong)]"
                  >
                    <div className="flex items-center justify-between text-[11.5px] text-[var(--sx-text-muted)]">
                      <span>Plugins</span>
                      <Package className="h-3.5 w-3.5 text-[var(--sx-text-muted)]" aria-hidden="true" />
                    </div>
                    <div className="mt-1.5 font-mono text-[16px] font-semibold text-[var(--sx-text-primary)] tabular-nums">
                      {deviceSummary?.counts.pluginsEnabled ?? 0}
                    </div>
                    <div className="mt-0.5 text-[11px] text-[var(--sx-text-muted)]">Enabled extensions</div>
                  </button>
                </div>

                {/* Health Warnings (Only rendered when real issues exist) */}
                {overview && overview.issues.length > 0 && (
                  <div className="rounded-[var(--sx-radius-md)] border border-[var(--sx-warning)]/35 bg-[var(--sx-warning)]/5 px-4 py-3">
                    <div className="flex items-center gap-2 text-[12.5px] font-medium text-[var(--sx-warning)]">
                      <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
                      <span>Attention needed ({overview.issues.length})</span>
                    </div>
                    <div className="mt-2 space-y-1 text-[12px] text-[var(--sx-text-secondary)]">
                      {overview.issues.map((issue) => (
                        <div key={`${issue.kind}_${issue.id}`}>
                          <span className="font-medium text-[var(--sx-text-primary)]">{issue.name}</span> —{' '}
                          {issue.message}
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Unified Connections Summary List */}
                <section className="space-y-2.5">
                  <h2 className="text-[12.5px] font-medium text-[var(--sx-text-secondary)]">Connected & Available</h2>
                  <div className="divide-y divide-[var(--sx-border-subtle)] rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)]">
                    {/* GitHub row */}
                    <div className="flex items-center justify-between gap-3 px-4 py-3">
                      <div className="flex min-w-0 items-center gap-3">
                        <Github className="h-4 w-4 shrink-0 text-[var(--sx-text-primary)]" aria-hidden="true" />
                        <div className="min-w-0">
                          <div className="text-[13px] font-medium text-[var(--sx-text-primary)]">GitHub</div>
                          <div className="truncate text-[12px] text-[var(--sx-text-muted)]">
                            {activeGh
                              ? `Connected as @${activeGh.login} · Device-scoped · ${
                                  ghCapabilities?.mcpServer?.status === 'connected'
                                    ? `MCP (${ghCapabilities.mcpServer.toolCount} tools)`
                                    : 'REST & GraphQL ready'
                                }`
                              : 'Repositories, pull requests, issues, Actions, security alerts, and Official GitHub MCP.'}
                          </div>
                        </div>
                      </div>
                      <Button
                        variant={activeGh ? 'secondary' : 'primary'}
                        size="sm"
                        onClick={() => (activeGh ? setTab('github') : void handleStartGitHubOAuth())}
                      >
                        {activeGh ? 'Manage' : 'Connect GitHub'}
                      </Button>
                    </div>

                    {/* MCP Marketplace row */}
                    <div className="flex items-center justify-between gap-3 px-4 py-3">
                      <div className="flex min-w-0 items-center gap-3">
                        <Plug className="h-4 w-4 shrink-0 text-[var(--sx-text-muted)]" aria-hidden="true" />
                        <div className="min-w-0">
                          <div className="text-[13px] font-medium text-[var(--sx-text-primary)]">MCP Ecosystem</div>
                          <div className="truncate text-[12px] text-[var(--sx-text-muted)]">
                            {deviceSummary?.counts.mcpConnected
                              ? `${deviceSummary.counts.mcpConnected} connected · Official MCP Registry across 12 categories`
                              : 'Browse Official MCP Registry integrations across databases, browsers, cloud, and docs.'}
                          </div>
                        </div>
                      </div>
                      <Button variant="secondary" size="sm" onClick={() => setTab('mcp')}>
                        Browse MCP
                      </Button>
                    </div>

                    {/* Model Providers row */}
                    <div className="flex items-center justify-between gap-3 px-4 py-3">
                      <div className="flex min-w-0 items-center gap-3">
                        <Sparkles className="h-4 w-4 shrink-0 text-[var(--sx-text-muted)]" aria-hidden="true" />
                        <div className="min-w-0">
                          <div className="text-[13px] font-medium text-[var(--sx-text-primary)]">Model Providers</div>
                          <div className="truncate text-[12px] text-[var(--sx-text-muted)]">
                            {configuredProvidersCount} active provider(s) configured · Free Model Finder available
                          </div>
                        </div>
                      </div>
                      <Button variant="secondary" size="sm" onClick={onOpenFreeFinder}>
                        Find free models
                      </Button>
                    </div>

                    {/* ShreyX Account row */}
                    <div className="flex items-center justify-between gap-3 px-4 py-3">
                      <div className="flex min-w-0 items-center gap-3">
                        <UserCircle2 className="h-4 w-4 shrink-0 text-[var(--sx-text-muted)]" aria-hidden="true" />
                        <div className="min-w-0">
                          <div className="text-[13px] font-medium text-[var(--sx-text-primary)]">
                            {authState?.account?.displayName || 'ShreyX Account'}
                          </div>
                          <div className="truncate text-[12px] text-[var(--sx-text-muted)]">
                            {authState?.account?.email || 'Signed in'} · Account-scoped profile & sessions
                          </div>
                        </div>
                      </div>
                      <Button variant="secondary" size="sm" onClick={() => setTab('accounts')}>
                        Manage
                      </Button>
                    </div>
                  </div>
                </section>
              </div>
            )}

            {/* ==================== GITHUB (ONE-CLICK FIRST) ==================== */}
            {tab === 'github' && (
              <div className="space-y-6">
                {!activeGh ? (
                  /* CLEAN MINIMAL DISCONNECTED STATE */
                  <div className="space-y-4">
                    <div className="rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] p-6">
                      <div className="flex items-start gap-4">
                        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-canvas)]">
                          <Github className="h-5 w-5 text-[var(--sx-text-primary)]" aria-hidden="true" />
                        </div>
                        <div className="min-w-0 flex-1">
                          <h2 className="text-[16px] font-semibold text-[var(--sx-text-primary)]">GitHub</h2>
                          <p className="mt-1 max-w-xl text-[13px] leading-relaxed text-[var(--sx-text-secondary)]">
                            Connect once to authorize repositories, pull requests, Actions, security alerts, and the official GitHub MCP server across this device.
                          </p>

                          <div className="mt-4 flex flex-wrap items-center gap-3">
                            <Button
                              variant="primary"
                              size="md"
                              disabled={ghConnectingOAuth}
                              onClick={() => void handleStartGitHubOAuth(false)}
                            >
                              <Github className="h-4 w-4" aria-hidden="true" />
                              {ghConnectingOAuth ? 'Waiting for GitHub...' : 'Connect GitHub'}
                            </Button>
                            <span className="text-[11.5px] text-[var(--sx-text-muted)]">
                              Works with any GitHub account · Persists on this device
                            </span>
                          </div>

                          {ghOAuthNotice && (
                            <p className="mt-3 text-[12px] text-[var(--sx-warning)]">{ghOAuthNotice}</p>
                          )}
                        </div>
                      </div>
                    </div>

                    {/* Collapsible Advanced Connection Options (Hidden by default!) */}
                    <div className="rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)]">
                      <button
                        type="button"
                        onClick={() => setAdvancedGhOpen((v) => !v)}
                        aria-expanded={advancedGhOpen}
                        className="flex w-full items-center justify-between px-4 py-3 text-left text-[12.5px] font-medium text-[var(--sx-text-secondary)] hover:text-[var(--sx-text-primary)]"
                      >
                        <span className="inline-flex items-center gap-2">
                          {advancedGhOpen ? (
                            <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                          ) : (
                            <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
                          )}
                          Advanced connection options
                        </span>
                        <span className="text-[11px] font-normal text-[var(--sx-text-muted)]">
                          Personal Access Token · Device Flow
                        </span>
                      </button>

                      {advancedGhOpen && (
                        <div className="space-y-5 border-t border-[var(--sx-border-subtle)] px-4 py-4">
                          {/* Fine-Grained PAT */}
                          <form onSubmit={handleConnectPat} className="space-y-3">
                            <div>
                              <div className="text-[12.5px] font-medium text-[var(--sx-text-primary)]">
                                Fine-Grained Personal Access Token
                              </div>
                              <p className="mt-0.5 text-[11.5px] text-[var(--sx-text-muted)]">
                                Useful for restricted enterprise policies or air-gapped testing. Stored encrypted in your device vault.
                              </p>
                            </div>
                            <div className="flex flex-wrap items-center gap-2">
                              <input
                                type="password"
                                value={patInput}
                                onChange={(e) => setPatInput(e.target.value)}
                                placeholder="github_pat_... or ghp_..."
                                className="h-8 min-w-[220px] flex-1 rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-canvas)] px-3 font-mono text-[12px] text-[var(--sx-text-primary)] focus:border-[var(--sx-border-strong)] focus:outline-none"
                              />
                              <Button
                                type="submit"
                                variant="secondary"
                                size="sm"
                                disabled={patConnecting || !patInput.trim()}
                              >
                                <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
                                {patConnecting ? 'Verifying...' : 'Connect token'}
                              </Button>
                            </div>
                            <label className="inline-flex items-center gap-2 text-[11.5px] text-[var(--sx-text-secondary)]">
                              <input
                                type="checkbox"
                                checked={patShared}
                                onChange={(e) => setPatShared(e.target.checked)}
                                className="accent-[var(--sx-accent)]"
                              />
                              Available across ShreyX accounts on this device
                            </label>
                          </form>

                          {/* GitHub Device Flow */}
                          <div className="border-t border-[var(--sx-border-subtle)] pt-4">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div>
                                <div className="text-[12.5px] font-medium text-[var(--sx-text-primary)]">
                                  GitHub Device Code Flow
                                </div>
                                <p className="text-[11.5px] text-[var(--sx-text-muted)]">
                                  Authorize from a separate browser or device using a one-time code.
                                </p>
                              </div>
                              <Button variant="secondary" size="sm" onClick={() => void handleStartDeviceFlow()}>
                                Start device flow
                              </Button>
                            </div>

                            {deviceFlow && (
                              <div className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-canvas)] px-3.5 py-2.5 text-[12px]">
                                <div>
                                  Code:{' '}
                                  <span className="font-mono text-[14px] font-semibold tracking-wider text-[var(--sx-text-primary)]">
                                    {deviceFlow.userCode}
                                  </span>
                                  <a
                                    href={deviceFlow.verificationUri}
                                    target="_blank"
                                    rel="noreferrer"
                                    className="ml-3 inline-flex items-center gap-1 text-[var(--sx-accent)] hover:underline"
                                  >
                                    Open GitHub <ExternalLink className="h-3 w-3" />
                                  </a>
                                </div>
                                <Button
                                  variant="primary"
                                  size="sm"
                                  disabled={pollingDevice}
                                  onClick={() => void handlePollDeviceFlow()}
                                >
                                  {pollingDevice ? 'Checking...' : 'Complete check'}
                                </Button>
                              </div>
                            )}
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                ) : (
                  /* CONNECTED STATE */
                  <div className="space-y-5">
                    {/* Active Identity Card */}
                    <div className="rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] p-4">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div className="flex min-w-0 items-center gap-3">
                          {activeGh.avatarUrl ? (
                            <img
                              src={activeGh.avatarUrl}
                              alt={activeGh.login}
                              className="h-10 w-10 rounded-full border border-[var(--sx-border-subtle)]"
                            />
                          ) : (
                            <div className="flex h-10 w-10 items-center justify-center rounded-full border border-[var(--sx-border-subtle)] bg-[var(--sx-canvas)]">
                              <Github className="h-5 w-5 text-[var(--sx-text-primary)]" />
                            </div>
                          )}
                          <div className="min-w-0">
                            <div className="flex items-center gap-2">
                              <span className="text-[14px] font-semibold text-[var(--sx-text-primary)]">
                                @{activeGh.login}
                              </span>
                              <span className="inline-flex items-center gap-1 text-[11.5px] text-[var(--sx-success)]">
                                <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                                Connected
                              </span>
                            </div>
                            <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[11.5px] text-[var(--sx-text-muted)]">
                              <span>{activeGh.sharedAcrossAccounts ? 'Device-scoped' : 'Account-scoped'}</span>
                              <span>·</span>
                              <span>{activeGh.scopes.length} scopes</span>
                              {activeGh.organizations.length > 0 && (
                                <>
                                  <span>·</span>
                                  <span>{activeGh.organizations.length} orgs</span>
                                </>
                              )}
                              <span>·</span>
                              <span>Verified {new Date(activeGh.lastVerifiedAt).toLocaleDateString()}</span>
                            </div>
                          </div>
                        </div>

                        <div className="flex items-center gap-2">
                          <Button variant="secondary" size="sm" onClick={() => setNewRepoOpen(true)}>
                            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                            New repo
                          </Button>
                          <ActionMenu
                            align="right"
                            triggerLabel="GitHub account actions"
                            triggerClassName="inline-flex h-7 w-7 items-center justify-center rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-raised)] text-[var(--sx-text-muted)] hover:bg-[var(--sx-hover)] hover:text-[var(--sx-text-primary)]"
                            trigger={<MoreHorizontal className="h-3.5 w-3.5" aria-hidden="true" />}
                            sections={[
                              {
                                id: 'gh-actions',
                                items: [
                                  {
                                    id: 'verify',
                                    label: 'Verify connection health',
                                    icon: RefreshCw,
                                    onSelect: () => void handleVerifyGitHubHealth(activeGh),
                                  },
                                  {
                                    id: 'toolsets',
                                    label: 'Configure GitHub MCP toolsets',
                                    icon: Sliders,
                                    onSelect: () => setToolsetsOpen((v) => !v),
                                  },
                                  {
                                    id: 'sharing',
                                    label: activeGh.sharedAcrossAccounts
                                      ? 'Restrict to active ShreyX account'
                                      : 'Share across accounts on this device',
                                    icon: Shield,
                                    onSelect: () => void handleToggleGitHubSharing(activeGh),
                                  },
                                  {
                                    id: 'add-another',
                                    label: 'Add another GitHub account',
                                    icon: Plus,
                                    onSelect: () => void handleStartGitHubOAuth(true),
                                  },
                                  {
                                    id: 'disconnect',
                                    label: 'Disconnect & revoke token',
                                    icon: Trash2,
                                    danger: true,
                                    onSelect: () => void handleDisconnectGitHub(activeGh),
                                  },
                                ],
                              },
                            ]}
                          />
                        </div>
                      </div>

                      {/* Additional Connected Identities Switcher (if more than 1) */}
                      {ghStatus && ghStatus.connections.length > 1 && (
                        <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-[var(--sx-border-subtle)] pt-3 text-[11.5px]">
                          <span className="text-[var(--sx-text-muted)]">Switch identity:</span>
                          {ghStatus.connections.map((c) => (
                            <button
                              key={c.id}
                              type="button"
                              onClick={() => void handleSwitchGitHubActive(c)}
                              className={`rounded-[var(--sx-radius-xs)] px-2 py-0.5 transition-colors ${
                                c.id === activeGh.id
                                  ? 'bg-[var(--sx-surface)] font-medium text-[var(--sx-text-primary)]'
                                  : 'text-[var(--sx-text-muted)] hover:bg-[var(--sx-hover)] hover:text-[var(--sx-text-primary)]'
                              }`}
                            >
                              @{c.login}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>

                    {/* GitHub Official MCP & Unified Capabilities Strip */}
                    <div className="rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)]">
                      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                        <div className="min-w-0">
                          <div className="flex items-center gap-2 text-[13px] font-medium text-[var(--sx-text-primary)]">
                            <span>GitHub Official MCP & API Capabilities</span>
                            <span
                              className={`text-[11.5px] font-normal ${
                                ghCapabilities?.mcpServer?.status === 'connected'
                                  ? 'text-[var(--sx-success)]'
                                  : 'text-[var(--sx-text-muted)]'
                              }`}
                            >
                              ·{' '}
                              {ghCapabilities?.mcpServer?.status === 'connected'
                                ? `MCP connected (${ghCapabilities.mcpServer.toolCount} tools)`
                                : 'REST & GraphQL active'}
                            </span>
                          </div>
                          <p className="mt-0.5 text-[11.5px] text-[var(--sx-text-muted)]">
                            {selectedToolsets.length} toolsets configured ·{' '}
                            {ghCapabilities?.actions.length ?? 43} unified REST/GraphQL actions ready
                            {ghCapabilities?.ghCli.available ? ` · ${ghCapabilities.ghCli.version}` : ''}
                          </p>
                        </div>
                        <Button variant="secondary" size="sm" onClick={() => setToolsetsOpen((v) => !v)}>
                          <Sliders className="h-3.5 w-3.5" aria-hidden="true" />
                          {toolsetsOpen ? 'Hide toolsets' : 'Configure toolsets'}
                        </Button>
                      </div>

                      {toolsetsOpen && ghCapabilities && (
                        <div className="space-y-4 border-t border-[var(--sx-border-subtle)] px-4 py-4">
                          <div className="flex flex-wrap items-center justify-between gap-3">
                            <label className="inline-flex items-center gap-2 text-[12px] text-[var(--sx-text-secondary)]">
                              <input
                                type="checkbox"
                                checked={mcpReadOnly}
                                onChange={(e) => setMcpReadOnly(e.target.checked)}
                                className="accent-[var(--sx-accent)]"
                              />
                              Enforce read-only mode (<code className="font-mono text-[11px]">X-MCP-Readonly</code>)
                            </label>
                            <Button
                              variant="primary"
                              size="sm"
                              disabled={savingToolsets}
                              onClick={() => void handleSaveGitHubToolsets()}
                            >
                              {savingToolsets ? 'Applying...' : 'Apply & reconnect MCP'}
                            </Button>
                          </div>

                          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                            {ghCapabilities.availableToolsets.map((ts) => {
                              const checked = selectedToolsets.includes(ts.id);
                              return (
                                <label
                                  key={ts.id}
                                  className="flex cursor-pointer items-start gap-2 rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-canvas)] px-2.5 py-2 text-[11.5px] hover:border-[var(--sx-border-strong)]"
                                >
                                  <input
                                    type="checkbox"
                                    checked={checked}
                                    onChange={(e) => {
                                      setSelectedToolsets((prev) =>
                                        e.target.checked ? [...prev, ts.id] : prev.filter((id) => id !== ts.id)
                                      );
                                    }}
                                    className="mt-0.5 accent-[var(--sx-accent)]"
                                  />
                                  <span className="min-w-0">
                                    <span className="block font-medium text-[var(--sx-text-primary)]">{ts.label}</span>
                                    <span className="block text-[10.5px] text-[var(--sx-text-muted)]">
                                      {ts.requiresEntitlement ? ts.requiresEntitlement : ts.description}
                                    </span>
                                  </span>
                                </label>
                              );
                            })}
                          </div>
                        </div>
                      )}
                    </div>

                    {/* Authorized Repositories Explorer */}
                    <section className="space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <h3 className="text-[12.5px] font-medium text-[var(--sx-text-secondary)]">
                          Repositories ({ghRepos.length})
                        </h3>
                        <div className="relative w-full sm:w-64">
                          <Search
                            className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--sx-text-muted)]"
                            aria-hidden="true"
                          />
                          <input
                            type="text"
                            value={ghSearch}
                            onChange={(e) => setGhSearch(e.target.value)}
                            placeholder="Filter repositories..."
                            className="h-8 w-full rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] pl-8 pr-3 text-[12px] text-[var(--sx-text-primary)] placeholder:text-[var(--sx-text-muted)] focus:border-[var(--sx-border-strong)] focus:outline-none"
                          />
                        </div>
                      </div>

                      {ghLoadingRepos ? (
                        <div className="rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] px-4 py-8 text-center text-[12.5px] text-[var(--sx-text-muted)]">
                          Loading repositories...
                        </div>
                      ) : ghRepos.length === 0 ? (
                        <div className="rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] px-4 py-8 text-center text-[12.5px] text-[var(--sx-text-muted)]">
                          No accessible repositories matched your filter.
                        </div>
                      ) : (
                        <div className="divide-y divide-[var(--sx-border-subtle)] rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)]">
                          {ghRepos.slice(0, 25).map((repo) => (
                            <div
                              key={repo.id}
                              className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
                            >
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-2">
                                  <FolderGit2 className="h-3.5 w-3.5 shrink-0 text-[var(--sx-text-muted)]" />
                                  <button
                                    type="button"
                                    onClick={() => void handleInspectRepo(repo)}
                                    className="truncate text-left text-[13px] font-medium text-[var(--sx-text-primary)] hover:underline"
                                  >
                                    {repo.fullName}
                                  </button>
                                  <span className="font-mono text-[10.5px] text-[var(--sx-text-muted)]">
                                    {repo.private ? 'private' : 'public'}
                                    {repo.language ? ` · ${repo.language}` : ''}
                                  </span>
                                </div>
                                {repo.description && (
                                  <p className="mt-0.5 truncate text-[12px] text-[var(--sx-text-secondary)]">
                                    {repo.description}
                                  </p>
                                )}
                              </div>
                              <div className="flex shrink-0 items-center gap-2">
                                <Button variant="secondary" size="sm" onClick={() => void handleCloneRepo(repo)}>
                                  Clone
                                </Button>
                                <Button variant="tertiary" size="sm" onClick={() => void handleInspectRepo(repo)}>
                                  Inspect
                                </Button>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}

                      {/* Selected Repo Quick Details */}
                      {selectedRepo && (
                        <div className="rounded-[var(--sx-radius-md)] border border-[var(--sx-border-strong)] bg-[var(--sx-panel)] p-4">
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-2">
                              <span className="text-[13.5px] font-semibold text-[var(--sx-text-primary)]">
                                {selectedRepo.fullName}
                              </span>
                              <a
                                href={selectedRepo.htmlUrl}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex items-center gap-1 text-[11.5px] text-[var(--sx-text-muted)] hover:text-[var(--sx-text-primary)]"
                              >
                                GitHub <ExternalLink className="h-3 w-3" />
                              </a>
                            </div>
                            <Button
                              variant="icon"
                              size="sm"
                              aria-label="Close inspector"
                              onClick={() => {
                                setSelectedRepo(null);
                                setRepoDetails(null);
                              }}
                            >
                              <X className="h-3.5 w-3.5" />
                            </Button>
                          </div>

                          {loadingDetails ? (
                            <p className="mt-3 text-[12px] text-[var(--sx-text-muted)]">Loading repository details...</p>
                          ) : repoDetails ? (
                            <div className="mt-3 grid grid-cols-1 gap-4 text-[12px] sm:grid-cols-3">
                              <div>
                                <div className="mb-1.5 flex items-center gap-1.5 font-medium text-[var(--sx-text-secondary)]">
                                  <GitBranch className="h-3.5 w-3.5" /> Branches ({repoDetails.branches.length})
                                </div>
                                <div className="space-y-1 font-mono text-[11px] text-[var(--sx-text-muted)]">
                                  {repoDetails.branches.slice(0, 6).map((b) => (
                                    <div key={b.name} className="truncate">
                                      {b.name} {b.protected ? '(protected)' : ''}
                                    </div>
                                  ))}
                                </div>
                              </div>
                              <div>
                                <div className="mb-1.5 flex items-center gap-1.5 font-medium text-[var(--sx-text-secondary)]">
                                  <GitPullRequest className="h-3.5 w-3.5" /> Pull Requests (
                                  {repoDetails.pullRequests.length})
                                </div>
                                <div className="space-y-1 text-[11.5px] text-[var(--sx-text-muted)]">
                                  {repoDetails.pullRequests.length === 0
                                    ? 'No open pull requests'
                                    : repoDetails.pullRequests.slice(0, 5).map((pr) => (
                                        <div key={pr.number} className="truncate">
                                          #{pr.number} {pr.title}
                                        </div>
                                      ))}
                                </div>
                              </div>
                              <div>
                                <div className="mb-1.5 font-medium text-[var(--sx-text-secondary)]">
                                  Actions ({repoDetails.workflowRuns.length})
                                </div>
                                <div className="space-y-1 text-[11.5px] text-[var(--sx-text-muted)]">
                                  {repoDetails.workflowRuns.length === 0
                                    ? 'No recent workflow runs'
                                    : repoDetails.workflowRuns.slice(0, 5).map((run) => (
                                        <div key={run.id} className="truncate">
                                          {run.name} · {run.conclusion || run.status}
                                        </div>
                                      ))}
                                </div>
                              </div>
                            </div>
                          ) : null}
                        </div>
                      )}
                    </section>
                  </div>
                )}

                {/* New Repository Modal */}
                {newRepoOpen && (
                  <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs">
                    <form
                      onSubmit={handleCreateRepo}
                      className="w-full max-w-md rounded-[var(--sx-radius-lg)] border border-[var(--sx-border-strong)] bg-[var(--sx-panel)] p-5 shadow-2xl"
                    >
                      <div className="flex items-center justify-between">
                        <h3 className="text-[14.5px] font-semibold text-[var(--sx-text-primary)]">
                          Create GitHub Repository
                        </h3>
                        <Button variant="icon" size="sm" aria-label="Close" onClick={() => setNewRepoOpen(false)}>
                          <X className="h-4 w-4" />
                        </Button>
                      </div>
                      <div className="mt-4 space-y-3">
                        <label className="block space-y-1 text-[11.5px]">
                          <span className="text-[var(--sx-text-secondary)]">Repository name</span>
                          <input
                            required
                            value={newRepoName}
                            onChange={(e) => setNewRepoName(e.target.value)}
                            placeholder="my-service"
                            className="h-8 w-full rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-canvas)] px-2.5 text-[12.5px] text-[var(--sx-text-primary)] focus:outline-none"
                          />
                        </label>
                        <label className="block space-y-1 text-[11.5px]">
                          <span className="text-[var(--sx-text-secondary)]">Description (optional)</span>
                          <input
                            value={newRepoDesc}
                            onChange={(e) => setNewRepoDesc(e.target.value)}
                            placeholder="Brief summary..."
                            className="h-8 w-full rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-canvas)] px-2.5 text-[12.5px] text-[var(--sx-text-primary)] focus:outline-none"
                          />
                        </label>
                        <label className="inline-flex items-center gap-2 text-[12px] text-[var(--sx-text-secondary)]">
                          <input
                            type="checkbox"
                            checked={newRepoPrivate}
                            onChange={(e) => setNewRepoPrivate(e.target.checked)}
                            className="accent-[var(--sx-accent)]"
                          />
                          Private repository
                        </label>
                      </div>
                      <div className="mt-5 flex justify-end gap-2">
                        <Button variant="tertiary" size="sm" onClick={() => setNewRepoOpen(false)}>
                          Cancel
                        </Button>
                        <Button type="submit" variant="primary" size="sm" disabled={creatingRepo}>
                          {creatingRepo ? 'Creating...' : 'Create repository'}
                        </Button>
                      </div>
                    </form>
                  </div>
                )}
              </div>
            )}

            {/* ==================== MCP SERVERS ==================== */}
            {tab === 'mcp' && (
              <McpMarketplacePanel
                activeProjectId={activeProjectId}
                onStartGitHubOAuth={() => {
                  setTab('github');
                  void handleStartGitHubOAuth();
                }}
                onNotify={onNotify}
              />
            )}

            {/* ==================== PLUGINS ==================== */}
            {tab === 'plugins' && <PluginsMarketplacePanel onNotify={onNotify} />}

            {/* ==================== MODEL PROVIDERS (SUMMARY) ==================== */}
            {tab === 'providers' && (
              <div className="space-y-5">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h2 className="text-[16px] font-semibold tracking-tight text-[var(--sx-text-primary)]">
                      Model Providers
                    </h2>
                    <p className="mt-0.5 text-[12.5px] text-[var(--sx-text-secondary)]">
                      Connected inference services for ShreyX Code agents. Configure routing policies in Models & Providers.
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <Button variant="primary" size="sm" onClick={onOpenFreeFinder}>
                      <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                      Find free models
                    </Button>
                    <Button variant="secondary" size="sm" onClick={onOpenModelsView}>
                      Open Models & Providers
                      <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
                    </Button>
                  </div>
                </div>

                <div className="divide-y divide-[var(--sx-border-subtle)] rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)]">
                  {providers.map((prov) => {
                    const ready = prov.enabled && (prov.credentialConfigured || prov.locality === 'local');
                    return (
                      <div key={prov.id} className="flex items-center justify-between gap-3 px-4 py-3">
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span
                              className={`h-2 w-2 shrink-0 rounded-full ${
                                ready ? 'bg-[var(--sx-success)]' : 'bg-[var(--sx-text-muted)]'
                              }`}
                            />
                            <span className="truncate text-[13px] font-medium text-[var(--sx-text-primary)]">
                              {prov.name}
                            </span>
                            <span className="font-mono text-[11px] text-[var(--sx-text-muted)]">
                              {prov.locality} · {prov.models.length} models
                            </span>
                          </div>
                          <div className="mt-0.5 truncate font-mono text-[11px] text-[var(--sx-text-muted)]">
                            {prov.baseUrl}
                          </div>
                        </div>
                        <span
                          className={`shrink-0 text-[11.5px] ${
                            ready ? 'text-[var(--sx-success)]' : 'text-[var(--sx-text-muted)]'
                          }`}
                        >
                          {ready ? 'Connected' : prov.enabled ? 'Key needed' : 'Disabled'}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* ==================== ACCOUNTS ==================== */}
            {tab === 'accounts' && authState?.account && (
              <div className="space-y-6">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="text-[16px] font-semibold tracking-tight text-[var(--sx-text-primary)]">
                      ShreyX Account
                    </h2>
                    <p className="mt-0.5 text-[12.5px] text-[var(--sx-text-secondary)]">
                      {authState.account.email} · Signing out preserves device-level GitHub and MCP connections.
                    </p>
                  </div>
                  <Button variant="secondary" size="sm" disabled={accountBusy} onClick={() => void handleSignOut()}>
                    <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
                    Sign out
                  </Button>
                </div>

                {/* Profile Form */}
                <form
                  onSubmit={handleSaveProfile}
                  className="space-y-3 rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] p-4"
                >
                  <h3 className="text-[13px] font-medium text-[var(--sx-text-primary)]">Profile</h3>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <label className="block space-y-1 text-[11.5px]">
                      <span className="text-[var(--sx-text-secondary)]">Display name</span>
                      <input
                        value={profileName}
                        onChange={(e) => setProfileName(e.target.value)}
                        className="h-8 w-full rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-canvas)] px-2.5 text-[12.5px] text-[var(--sx-text-primary)] focus:outline-none"
                      />
                    </label>
                    <label className="block space-y-1 text-[11.5px]">
                      <span className="text-[var(--sx-text-secondary)]">Bio / role</span>
                      <input
                        value={profileBio}
                        onChange={(e) => setProfileBio(e.target.value)}
                        placeholder="Staff engineer, systems..."
                        className="h-8 w-full rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-canvas)] px-2.5 text-[12.5px] text-[var(--sx-text-primary)] focus:outline-none"
                      />
                    </label>
                  </div>
                  <div className="flex justify-end">
                    <Button type="submit" variant="primary" size="sm" disabled={accountBusy}>
                      Save profile
                    </Button>
                  </div>
                </form>

                {/* Active Sessions */}
                <section className="space-y-2.5">
                  <div className="flex items-center justify-between">
                    <h3 className="text-[12.5px] font-medium text-[var(--sx-text-secondary)]">
                      Active Sessions ({authSessions.length})
                    </h3>
                    {authSessions.length > 1 && (
                      <Button
                        variant="tertiary"
                        size="sm"
                        onClick={async () => {
                          await ecosystemApi.revokeOtherAuthSessions();
                          onNotify('info', 'Revoked other active sessions.');
                          await loadOverviewData();
                        }}
                      >
                        Sign out other devices
                      </Button>
                    )}
                  </div>
                  <div className="divide-y divide-[var(--sx-border-subtle)] rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)]">
                    {authSessions.map((s) => (
                      <div key={s.id} className="flex items-center justify-between gap-3 px-4 py-2.5 text-[12px]">
                        <div className="min-w-0">
                          <div className="flex items-center gap-2 text-[var(--sx-text-primary)]">
                            <span className="truncate font-medium">{s.deviceLabel}</span>
                            {s.isCurrent && (
                              <span className="text-[11px] text-[var(--sx-success)]">· Current</span>
                            )}
                          </div>
                          <div className="text-[11px] text-[var(--sx-text-muted)]">
                            Last active {new Date(s.lastUsedAt).toLocaleString()}
                          </div>
                        </div>
                        {!s.isCurrent && (
                          <Button
                            variant="tertiary"
                            size="sm"
                            onClick={async () => {
                              await ecosystemApi.revokeAuthSession(s.id);
                              await loadOverviewData();
                            }}
                          >
                            Revoke
                          </Button>
                        )}
                      </div>
                    ))}
                  </div>
                </section>

                {/* Progressive Disclosure: Security & Danger Zone */}
                <div className="divide-y divide-[var(--sx-border-subtle)] rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)]">
                  <div>
                    <button
                      type="button"
                      onClick={() => setShowChangePassword((v) => !v)}
                      className="flex w-full items-center justify-between px-4 py-3 text-left text-[12.5px] font-medium text-[var(--sx-text-primary)]"
                    >
                      <span className="inline-flex items-center gap-2">
                        <Lock className="h-3.5 w-3.5 text-[var(--sx-text-muted)]" />
                        Change password
                      </span>
                      {showChangePassword ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                    </button>
                    {showChangePassword && (
                      <form onSubmit={handleChangePassword} className="space-y-3 border-t border-[var(--sx-border-subtle)] px-4 py-3">
                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                          <input
                            type="password"
                            required
                            value={currentPassword}
                            onChange={(e) => setCurrentPassword(e.target.value)}
                            placeholder="Current password"
                            className="h-8 rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-canvas)] px-2.5 text-[12.5px] text-[var(--sx-text-primary)]"
                          />
                          <input
                            type="password"
                            required
                            value={newPassword}
                            onChange={(e) => setNewPassword(e.target.value)}
                            placeholder="New password (min 10 chars)"
                            className="h-8 rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-canvas)] px-2.5 text-[12.5px] text-[var(--sx-text-primary)]"
                          />
                        </div>
                        <div className="flex justify-end">
                          <Button type="submit" variant="primary" size="sm" disabled={accountBusy}>
                            Update password
                          </Button>
                        </div>
                      </form>
                    )}
                  </div>

                  <div>
                    <button
                      type="button"
                      onClick={() => setShowDangerZone((v) => !v)}
                      className="flex w-full items-center justify-between px-4 py-3 text-left text-[12.5px] font-medium text-[var(--sx-danger)]"
                    >
                      <span>Delete ShreyX account</span>
                      {showDangerZone ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                    </button>
                    {showDangerZone && (
                      <form onSubmit={handleDeleteAccount} className="space-y-3 border-t border-[var(--sx-border-subtle)] px-4 py-3">
                        <p className="text-[12px] text-[var(--sx-text-muted)]">
                          Permanently deletes this ShreyX account and signs you out. Device-level GitHub and MCP connections are not deleted.
                        </p>
                        <div className="flex flex-wrap items-center gap-2">
                          <input
                            type={authState.account.authProvider === 'password' ? 'password' : 'text'}
                            required
                            value={deletePassword}
                            onChange={(e) => setDeletePassword(e.target.value)}
                            placeholder={
                              authState.account.authProvider === 'password'
                                ? 'Confirm current password'
                                : 'Type DELETE to confirm'
                            }
                            className="h-8 min-w-[200px] flex-1 rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-canvas)] px-2.5 text-[12.5px] text-[var(--sx-text-primary)]"
                          />
                          <Button
                            type="submit"
                            variant="danger"
                            size="sm"
                            disabled={
                              accountBusy ||
                              (authState.account.authProvider === 'password'
                                ? !deletePassword
                                : deletePassword.trim().toUpperCase() !== 'DELETE')
                            }
                          >
                            Delete account
                          </Button>
                        </div>
                      </form>
                    )}
                  </div>
                </div>
              </div>
            )}

            {/* ==================== DEVICE & PERMISSIONS ==================== */}
            {tab === 'device' && deviceSummary && (
              <div className="space-y-6">
                <div>
                  <h2 className="text-[16px] font-semibold tracking-tight text-[var(--sx-text-primary)]">
                    Device & Permissions
                  </h2>
                  <p className="mt-0.5 text-[12.5px] text-[var(--sx-text-secondary)]">
                    Credential isolation boundaries and local machine identity.
                  </p>
                </div>

                <form
                  onSubmit={handleRenameDevice}
                  className="space-y-3 rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] p-4"
                >
                  <div className="flex flex-wrap items-end gap-3">
                    <label className="min-w-[220px] flex-1 space-y-1 text-[11.5px]">
                      <span className="text-[var(--sx-text-secondary)]">Device name</span>
                      <input
                        value={deviceNameInput}
                        onChange={(e) => setDeviceNameInput(e.target.value)}
                        className="h-8 w-full rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-canvas)] px-2.5 text-[12.5px] text-[var(--sx-text-primary)]"
                      />
                    </label>
                    <Button type="submit" variant="secondary" size="sm">
                      Save name
                    </Button>
                  </div>
                  <div className="flex flex-wrap gap-x-4 gap-y-1 font-mono text-[11px] text-[var(--sx-text-muted)]">
                    <span>OS: {deviceSummary.device.osPlatform} ({deviceSummary.device.osArch})</span>
                    <span>User: {deviceSummary.device.osUserProfile}</span>
                    <span>Vault: {deviceSummary.device.credentialStorageBackend}</span>
                  </div>
                </form>

                {/* Scope Boundary Table */}
                <section className="space-y-2.5">
                  <h3 className="text-[12.5px] font-medium text-[var(--sx-text-secondary)]">Scope Boundaries</h3>
                  <div className="divide-y divide-[var(--sx-border-subtle)] rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] text-[12px]">
                    <div className="flex flex-col gap-1 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
                      <span className="font-medium text-[var(--sx-text-primary)]">Device scope</span>
                      <span className="text-[var(--sx-text-secondary)]">
                        GitHub OAuth & MCP credentials, local stdio MCP servers, encrypted vault (survives ShreyX logout)
                      </span>
                    </div>
                    <div className="flex flex-col gap-1 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
                      <span className="font-medium text-[var(--sx-text-primary)]">Account scope</span>
                      <span className="text-[var(--sx-text-secondary)]">
                        ShreyX profile, active login sessions, account-private MCP connections
                      </span>
                    </div>
                    <div className="flex flex-col gap-1 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
                      <span className="font-medium text-[var(--sx-text-primary)]">Project scope</span>
                      <span className="text-[var(--sx-text-secondary)]">
                        Workspace policies, sandbox permissions, project-specific MCP endpoints
                      </span>
                    </div>
                    <div className="flex flex-col gap-1 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
                      <span className="font-medium text-[var(--sx-text-primary)]">Session scope</span>
                      <span className="text-[var(--sx-text-secondary)]">
                        Active task context, tool approvals, execution checkpoints
                      </span>
                    </div>
                  </div>
                </section>

                {/* Collapsible Non-Secret Backup */}
                <div className="rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)]">
                  <button
                    type="button"
                    onClick={() => setShowBackupSection((v) => !v)}
                    className="flex w-full items-center justify-between px-4 py-3 text-left text-[12.5px] font-medium text-[var(--sx-text-primary)]"
                  >
                    <span>Non-secret configuration backup & restore</span>
                    {showBackupSection ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                  </button>
                  {showBackupSection && (
                    <div className="space-y-3 border-t border-[var(--sx-border-subtle)] px-4 py-4">
                      <div className="flex flex-wrap gap-2">
                        <Button variant="secondary" size="sm" onClick={() => void handleExportBackup()}>
                          <Download className="h-3.5 w-3.5" /> Export JSON
                        </Button>
                        <Button
                          variant="secondary"
                          size="sm"
                          disabled={!backupJson.trim()}
                          onClick={() => void handleImportBackup()}
                        >
                          <Upload className="h-3.5 w-3.5" /> Restore JSON
                        </Button>
                      </div>
                      <textarea
                        rows={6}
                        value={backupJson}
                        onChange={(e) => setBackupJson(e.target.value)}
                        placeholder="Exported non-secret settings JSON will appear here..."
                        className="w-full rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-canvas)] p-3 font-mono text-[11.5px] text-[var(--sx-text-primary)] focus:outline-none"
                      />
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
