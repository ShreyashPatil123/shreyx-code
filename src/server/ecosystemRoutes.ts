import type { Express, Request, Response } from 'express';
import type { ShreyXDatabase } from '../core/db';
import type { CredentialVault } from '../core/freeFinder/vault';
import type { DeviceManager } from '../core/device/deviceManager';
import { AuthError, type AuthService } from '../core/auth/authService';
import { isFirebaseAuthConfigured, verifyFirebaseIdToken } from '../core/auth/firebaseVerifier';
import { GitHubError, type DeviceGitHubService } from '../core/github/githubService';
import type { GitHubCapabilityLayer } from '../core/github/githubCapabilities';
import type { ConnectionManager } from '../core/connections/connectionManager';
import { GITHUB_MCP_REGISTRY_NAME } from '../core/github/githubMcpConfig';
import type { McpService } from '../core/mcp/mcpService';
import type { McpRegistryServerItem } from '../core/mcp/types';
import type { PluginService } from '../core/plugins/pluginService';
import {
  clearAuthCookies,
  parseCookies,
  REFRESH_COOKIE,
  resolveRequestAuth as resolveAuthFromRequest,
  setAuthCookies,
} from './authMiddleware';

function getRequestOrigin(req: Request): string {
  const envUrl = process.env.APP_URL?.trim();
  if (envUrl) return envUrl.replace(/\/$/, '');
  const proto = (req.headers['x-forwarded-proto'] as string) || req.protocol || 'http';
  const host = (req.headers['x-forwarded-host'] as string) || req.get('host') || 'localhost:3000';
  return `${proto}://${host}`;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeInlineJson(value: unknown): string {
  return JSON.stringify(value).replace(/</g, '\\u003c').replace(/>/g, '\\u003e');
}

export function registerEcosystemRoutes(
  app: Express,
  deps: {
    db: ShreyXDatabase;
    vault: CredentialVault;
    deviceManager: DeviceManager;
    authService: AuthService;
    githubService: DeviceGitHubService;
    mcpService: McpService;
    pluginService: PluginService;
    connectionManager: ConnectionManager;
    githubCapabilities: GitHubCapabilityLayer;
  }
): void {
  const {
    db,
    vault,
    deviceManager,
    authService,
    githubService,
    mcpService,
    pluginService,
    connectionManager,
    githubCapabilities,
  } = deps;

  const resolveRequestAuth = (req: Request, res?: Response) => resolveAuthFromRequest(authService, req, res);

  const requireAuth = (req: Request, res: Response) => {
    const current = resolveRequestAuth(req, res);
    if (!current) {
      res.status(401).json({
        error: 'Authentication required. Sign in to your ShreyX account.',
        code: 'AUTH_REQUIRED',
      });
      return null;
    }
    return current;
  };

  // =========================================================================
  // PHASE 1: SHREYX ACCOUNT AUTHENTICATION ROUTES
  // =========================================================================

  app.get('/api/auth/state', (req, res) => {
    const current = resolveRequestAuth(req, res);
    res.json({
      authenticated: Boolean(current),
      offlineLocalMode: false,
      account: current?.account ?? null,
      sessionId: current?.sessionId ?? null,
      onboardingCompleted: Boolean(current?.account.onboardingCompleted),
      // Only return device account directory to already-authenticated sessions (prevents email enumeration pre-login)
      deviceAccounts: current ? authService.listDeviceKnownAccounts() : [],
      googleOAuthConfigured: authService.isGoogleOAuthConfigured(),
      firebaseAuthConfigured: isFirebaseAuthConfigured(),
    });
  });

  app.post('/api/auth/firebase', async (req, res) => {
    try {
      const idToken = typeof req.body?.idToken === 'string' ? req.body.idToken : '';
      if (!idToken) {
        res.status(400).json({ error: 'Missing Firebase ID token.', code: 'MISSING_ID_TOKEN' });
        return;
      }
      const claims = await verifyFirebaseIdToken(idToken);
      if (!claims) {
        res.status(401).json({ error: 'Invalid or expired Firebase authentication token.', code: 'INVALID_FIREBASE_TOKEN' });
        return;
      }
      const rawProfile = req.body?.profile && typeof req.body.profile === 'object' ? req.body.profile : undefined;
      const bundle = authService.syncFirebaseUser(
        claims,
        rawProfile
          ? {
              displayName: typeof rawProfile.displayName === 'string' ? rawProfile.displayName : undefined,
              bio: typeof rawProfile.bio === 'string' ? rawProfile.bio : undefined,
              avatarColor: typeof rawProfile.avatarColor === 'string' ? rawProfile.avatarColor : undefined,
              onboardingCompleted:
                typeof rawProfile.onboardingCompleted === 'boolean' ? rawProfile.onboardingCompleted : undefined,
              roleFocus: rawProfile.roleFocus,
              defaultRunMode: rawProfile.defaultRunMode,
              preferredTheme: rawProfile.preferredTheme,
            }
          : undefined,
        { userAgent: req.get('user-agent') || '' }
      );
      setAuthCookies(res, req, bundle.accessToken, bundle.refreshToken, true);
      res.json({
        account: bundle.account,
        session: bundle.session,
        expiresAt: bundle.expiresAt,
      });
    } catch (err) {
      if (err instanceof AuthError) {
        res.status(err.statusCode).json({ error: err.message, code: err.code });
        return;
      }
      res.status(401).json({ error: err instanceof Error ? err.message : 'Firebase sign-in sync failed.' });
    }
  });

  app.post('/api/auth/onboarding', (req, res) => {
    const auth = requireAuth(req, res);
    if (!auth) return;
    try {
      const account = authService.completeOnboarding(auth.account.id, {
        roleFocus: req.body?.roleFocus,
        defaultRunMode: req.body?.defaultRunMode,
        preferredTheme: req.body?.preferredTheme,
        bio: typeof req.body?.bio === 'string' ? req.body.bio : undefined,
      });
      res.json({ ok: true, account });
    } catch (err) {
      if (err instanceof AuthError) {
        res.status(err.statusCode).json({ error: err.message, code: err.code });
        return;
      }
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to save onboarding preferences.' });
    }
  });

  app.get('/api/auth/google/start', (req, res) => {
    try {
      const origin = getRequestOrigin(req);
      const started = authService.startGoogleOAuth(origin);
      res.json(started);
    } catch (err) {
      if (err instanceof AuthError) {
        res.status(err.statusCode).json({ error: err.message, code: err.code });
        return;
      }
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to start Google sign-in.' });
    }
  });

  const handleGoogleOAuthCallback = async (req: Request, res: Response) => {
    const code = String(req.query.code ?? '');
    const state = String(req.query.state ?? '');
    const errParam = String(req.query.error_description || req.query.error || '');
    if (errParam || !code || !state) {
      const msg = escapeHtml(errParam || 'Missing Google authorization code or state.');
      res.status(400).type('html').send(
        `<!doctype html><html><body style="background:#111113;color:#f3f3f5;font-family:sans-serif;padding:24px;"><h3>Google Sign-In Failed</h3><p>${msg}</p><script>if(window.opener){window.opener.postMessage({type:'SHREYX_GOOGLE_AUTH_ERROR',error:${JSON.stringify(errParam || 'Authorization failed')}},window.location.origin);}</script></body></html>`
      );
      return;
    }
    try {
      const bundle = await authService.completeGoogleOAuth(code, state, req.get('user-agent') || '');
      setAuthCookies(res, req, bundle.accessToken, bundle.refreshToken, bundle.session.rememberMe);
      res.type('html').send(
        `<!doctype html><html><body style="background:#111113;color:#f3f3f5;font-family:sans-serif;padding:24px;"><h3>Signed in as ${escapeHtml(bundle.account.displayName)}</h3><p>Returning to ShreyX Code...</p><script>if(window.opener){window.opener.postMessage({type:'SHREYX_GOOGLE_AUTH_SUCCESS'},window.location.origin);setTimeout(()=>window.close(),400);}else{window.location.replace('/');}</script></body></html>`
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Google sign-in failed.';
      res.status(400).type('html').send(
        `<!doctype html><html><body style="background:#111113;color:#f3f3f5;font-family:sans-serif;padding:24px;"><h3>Google Sign-In Failed</h3><p>${escapeHtml(msg)}</p><script>if(window.opener){window.opener.postMessage({type:'SHREYX_GOOGLE_AUTH_ERROR',error:${JSON.stringify(msg)}},window.location.origin);}</script></body></html>`
      );
    }
  };

  app.get('/auth/google/callback', handleGoogleOAuthCallback);
  app.get('/auth/google/callback/', handleGoogleOAuthCallback);

  app.post('/api/auth/signup', (req, res) => {
    try {
      const { email, password, displayName } = req.body ?? {};
      const result = authService.signUp({
        email: String(email ?? ''),
        password: String(password ?? ''),
        displayName: String(displayName ?? ''),
      });
      res.status(201).json(result);
    } catch (err) {
      if (err instanceof AuthError) {
        res.status(err.statusCode).json({ error: err.message, code: err.code });
        return;
      }
      res.status(400).json({ error: err instanceof Error ? err.message : 'Sign up failed.' });
    }
  });

  app.post('/api/auth/resend-verification', (req, res) => {
    try {
      const challenge = authService.resendVerification(String(req.body?.email ?? ''));
      res.json({ verification: challenge });
    } catch (err) {
      if (err instanceof AuthError) {
        res.status(err.statusCode).json({ error: err.message, code: err.code });
        return;
      }
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to resend code.' });
    }
  });

  app.post('/api/auth/verify-email', (req, res) => {
    try {
      const { email, code, token, rememberMe } = req.body ?? {};
      const bundle = authService.verifyEmail({
        email: email ? String(email) : undefined,
        code: code ? String(code) : undefined,
        token: token ? String(token) : undefined,
        rememberMe: rememberMe !== false,
        userAgent: req.get('user-agent') || '',
      });
      setAuthCookies(res, req, bundle.accessToken, bundle.refreshToken, bundle.session.rememberMe);
      res.json({
        account: bundle.account,
        session: bundle.session,
        expiresAt: bundle.expiresAt,
      });
    } catch (err) {
      if (err instanceof AuthError) {
        res.status(err.statusCode).json({ error: err.message, code: err.code });
        return;
      }
      res.status(400).json({ error: err instanceof Error ? err.message : 'Email verification failed.' });
    }
  });

  app.post('/api/auth/signin', (req, res) => {
    try {
      const { email, password, rememberMe } = req.body ?? {};
      const bundle = authService.signInWithPassword({
        email: String(email ?? ''),
        password: String(password ?? ''),
        rememberMe: rememberMe !== false,
        userAgent: req.get('user-agent') || '',
      });
      setAuthCookies(res, req, bundle.accessToken, bundle.refreshToken, bundle.session.rememberMe);
      res.json({
        account: bundle.account,
        session: bundle.session,
        expiresAt: bundle.expiresAt,
      });
    } catch (err) {
      if (err instanceof AuthError) {
        res.status(err.statusCode).json({ error: err.message, code: err.code });
        return;
      }
      res.status(401).json({ error: err instanceof Error ? err.message : 'Sign in failed.' });
    }
  });

  app.post('/api/auth/otp/request', (req, res) => {
    try {
      const challenge = authService.requestLoginOtp(String(req.body?.email ?? ''));
      res.json({ verification: challenge });
    } catch (err) {
      if (err instanceof AuthError) {
        res.status(err.statusCode).json({ error: err.message, code: err.code });
        return;
      }
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to send sign-in code.' });
    }
  });

  app.post('/api/auth/otp/verify', (req, res) => {
    try {
      const { email, code, rememberMe } = req.body ?? {};
      const bundle = authService.verifyLoginOtp({
        email: String(email ?? ''),
        code: String(code ?? ''),
        rememberMe: rememberMe !== false,
        userAgent: req.get('user-agent') || '',
      });
      setAuthCookies(res, req, bundle.accessToken, bundle.refreshToken, bundle.session.rememberMe);
      res.json({ account: bundle.account, session: bundle.session, expiresAt: bundle.expiresAt });
    } catch (err) {
      if (err instanceof AuthError) {
        res.status(err.statusCode).json({ error: err.message, code: err.code });
        return;
      }
      res.status(401).json({ error: err instanceof Error ? err.message : 'OTP verification failed.' });
    }
  });

  app.post('/api/auth/forgot-password', (req, res) => {
    try {
      const challenge = authService.requestPasswordReset(String(req.body?.email ?? ''));
      res.json({ verification: challenge });
    } catch (err) {
      if (err instanceof AuthError) {
        res.status(err.statusCode).json({ error: err.message, code: err.code });
        return;
      }
      res.status(400).json({ error: err instanceof Error ? err.message : 'Password reset request failed.' });
    }
  });

  app.post('/api/auth/reset-password', (req, res) => {
    try {
      const { email, code, newPassword } = req.body ?? {};
      const result = authService.resetPassword({
        email: String(email ?? ''),
        code: String(code ?? ''),
        newPassword: String(newPassword ?? ''),
      });
      res.json(result);
    } catch (err) {
      if (err instanceof AuthError) {
        res.status(err.statusCode).json({ error: err.message, code: err.code });
        return;
      }
      res.status(400).json({ error: err instanceof Error ? err.message : 'Password reset failed.' });
    }
  });

  app.post('/api/auth/refresh', (req, res) => {
    try {
      const cookies = parseCookies(req);
      const token = String(req.body?.refreshToken || cookies[REFRESH_COOKIE] || '');
      const bundle = authService.refreshSession(token, req.get('user-agent') || '');
      setAuthCookies(res, req, bundle.accessToken, bundle.refreshToken, bundle.session.rememberMe);
      res.json({ account: bundle.account, session: bundle.session, expiresAt: bundle.expiresAt });
    } catch (err) {
      clearAuthCookies(res, req);
      res.status(401).json({ error: err instanceof Error ? err.message : 'Session expired.' });
    }
  });

  app.post('/api/auth/signout', (req, res) => {
    const current = resolveRequestAuth(req);
    if (current) {
      authService.signOut(current.sessionId);
    }
    clearAuthCookies(res, req);
    res.json({ ok: true, deviceConnectionsPreserved: true });
  });

  app.patch('/api/auth/profile', (req, res) => {
    const auth = requireAuth(req, res);
    if (!auth) return;
    try {
      const account = authService.updateProfile(auth.account.id, {
        displayName: req.body?.displayName,
        bio: req.body?.bio,
        avatarColor: req.body?.avatarColor,
      });
      res.json({ account });
    } catch (err) {
      if (err instanceof AuthError) {
        res.status(err.statusCode).json({ error: err.message, code: err.code });
        return;
      }
      res.status(400).json({ error: err instanceof Error ? err.message : 'Profile update failed.' });
    }
  });

  app.post('/api/auth/change-email', (req, res) => {
    const auth = requireAuth(req, res);
    if (!auth) return;
    try {
      const result = authService.changeEmail(auth.account.id, {
        newEmail: String(req.body?.newEmail ?? ''),
        currentPassword: String(req.body?.currentPassword ?? ''),
      });
      res.json(result);
    } catch (err) {
      if (err instanceof AuthError) {
        res.status(err.statusCode).json({ error: err.message, code: err.code });
        return;
      }
      res.status(400).json({ error: err instanceof Error ? err.message : 'Email change failed.' });
    }
  });

  app.post('/api/auth/change-password', (req, res) => {
    const auth = requireAuth(req, res);
    if (!auth) return;
    try {
      const result = authService.changePassword(auth.account.id, auth.sessionId, {
        currentPassword: String(req.body?.currentPassword ?? ''),
        newPassword: String(req.body?.newPassword ?? ''),
      });
      res.json(result);
    } catch (err) {
      if (err instanceof AuthError) {
        res.status(err.statusCode).json({ error: err.message, code: err.code });
        return;
      }
      res.status(400).json({ error: err instanceof Error ? err.message : 'Password change failed.' });
    }
  });

  app.get('/api/auth/sessions', (req, res) => {
    const auth = requireAuth(req, res);
    if (!auth) return;
    res.json({ sessions: authService.listAccountSessions(auth.account.id, auth.sessionId) });
  });

  app.delete('/api/auth/sessions/:id', (req, res) => {
    const auth = requireAuth(req, res);
    if (!auth) return;
    const ok = authService.revokeSession(auth.account.id, req.params.id);
    if (req.params.id === auth.sessionId) {
      clearAuthCookies(res, req);
    }
    res.json({ ok });
  });

  app.post('/api/auth/sessions/revoke-others', (req, res) => {
    const auth = requireAuth(req, res);
    if (!auth) return;
    const revokedCount = authService.revokeOtherSessions(auth.account.id, auth.sessionId);
    res.json({ ok: true, revokedCount });
  });

  app.delete('/api/auth/account', (req, res) => {
    const auth = requireAuth(req, res);
    if (!auth) return;
    try {
      const result = authService.deleteAccount(auth.account.id, {
        currentPassword: typeof req.body?.currentPassword === 'string' ? req.body.currentPassword : '',
        confirmPhrase: typeof req.body?.confirmPhrase === 'string' ? req.body.confirmPhrase : '',
      });
      clearAuthCookies(res, req);
      res.json({ ...result, deviceConnectionsPreserved: true });
    } catch (err) {
      if (err instanceof AuthError) {
        res.status(err.statusCode).json({ error: err.message, code: err.code });
        return;
      }
      res.status(400).json({ error: err instanceof Error ? err.message : 'Account deletion failed.' });
    }
  });

  // =========================================================================
  // PHASE 6: DEVICE MANAGER, CONNECTION HEALTH & NON-SECRET BACKUP
  // =========================================================================

  app.get('/api/device/summary', (req, res) => {
    const current = resolveRequestAuth(req, res);
    const summary = deviceManager.getSummary(vault.getStorageBackend());
    const ghConns = githubService.listConnections(current?.account.id ?? null);
    const mcpServers = mcpService.listInstalled({ accountId: current?.account.id ?? null });
    const plugins = pluginService.listInstalled();
    const providers = db.listProviders();

    const issues: Array<{ area: string; target: string; severity: 'warning' | 'error'; message: string }> = [];
    for (const gh of ghConns) {
      if (gh.status !== 'connected') {
        issues.push({
          area: 'GitHub',
          target: gh.login,
          severity: 'error',
          message: gh.lastError || `GitHub connection status is ${gh.status}.`,
        });
      }
    }
    for (const srv of mcpServers) {
      if (srv.enabled && (srv.status === 'error' || srv.status === 'reapproval_required' || srv.status === 'needs_auth')) {
        issues.push({
          area: 'MCP',
          target: srv.name,
          severity: srv.status === 'reapproval_required' ? 'error' : 'warning',
          message: srv.lastError || `Server status: ${srv.status}`,
        });
      }
    }
    for (const p of providers) {
      if (p.enabled && (p.lastStatus === 'error' || p.lastStatus === 'missing_credential')) {
        issues.push({
          area: 'Model Provider',
          target: p.name,
          severity: 'warning',
          message: p.lastError || `Provider status: ${p.lastStatus}`,
        });
      }
    }

    res.json({
      device: summary,
      counts: {
        githubConnections: ghConns.length,
        mcpServers: mcpServers.length,
        mcpConnected: mcpServers.filter((s) => s.status === 'connected').length,
        pluginsInstalled: plugins.length,
        pluginsEnabled: plugins.filter((p) => p.enabled).length,
        providersConfigured: providers.filter((p) => p.credentialConfigured).length,
      },
      healthIssues: issues,
    });
  });

  app.patch('/api/device/name', (req, res) => {
    try {
      const updated = deviceManager.renameDevice(String(req.body?.deviceName ?? ''));
      res.json({ device: updated });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to rename device.' });
    }
  });

  /** Non-secret configuration export (strictly excludes all vault credentials, tokens, and password hashes). */
  app.get('/api/device/backup/export', (req, res) => {
    const current = resolveRequestAuth(req);
    const payload = {
      schemaVersion: 1,
      exportedAt: new Date().toISOString(),
      notice: 'Non-secret ShreyX Code configuration backup. API keys, OAuth tokens, and passwords are never included.',
      deviceName: deviceManager.getIdentity().deviceName,
      routingPolicy: db.getRoutingPolicy(),
      mcpServers: mcpService.listInstalled({ accountId: current?.account.id ?? null }).map((s) => ({
        name: s.name,
        registryName: s.registryName,
        description: s.description,
        scope: s.scope,
        transport: s.transport,
        remoteUrl: s.remoteUrl,
        command: s.command,
        args: s.args,
        envKeys: s.envKeys,
        authType: s.authType,
        authHeaderName: s.authHeaderName,
        toolPermissions: s.toolPermissions,
      })),
      plugins: pluginService.listInstalled().map((p) => ({
        slug: p.slug,
        name: p.name,
        version: p.version,
        installSource: p.installSource,
        enabled: p.enabled,
      })),
    };
    res.json(payload);
  });

  app.post('/api/device/backup/import', (req, res) => {
    try {
      const current = resolveRequestAuth(req);
      const body = req.body ?? {};
      let importedMcp = 0;
      if (body.routingPolicy && typeof body.routingPolicy === 'object') {
        db.updateRoutingPolicy(body.routingPolicy);
      }
      if (Array.isArray(body.mcpServers)) {
        const existingNames = new Set(mcpService.listInstalled({ accountId: current?.account.id ?? null }).map((s) => s.name));
        for (const s of body.mcpServers as Array<Record<string, unknown>>) {
          if (typeof s.name !== 'string' || existingNames.has(s.name)) continue;
          mcpService.addServer({
            name: s.name,
            registryName: typeof s.registryName === 'string' ? s.registryName : null,
            description: typeof s.description === 'string' ? s.description : '',
            scope: s.scope === 'account' || s.scope === 'project' ? s.scope : 'device',
            ownerAccountId: current?.account.id ?? null,
            transport: s.transport === 'stdio' || s.transport === 'sse' ? s.transport : 'streamable-http',
            remoteUrl: typeof s.remoteUrl === 'string' ? s.remoteUrl : null,
            command: typeof s.command === 'string' ? s.command : null,
            args: Array.isArray(s.args) ? s.args.map(String) : [],
            envKeys: Array.isArray(s.envKeys) ? s.envKeys.map(String) : [],
            authType:
              s.authType === 'api_key' || s.authType === 'bearer' || s.authType === 'oauth' ? s.authType : 'none',
            commandApproved: false,
          });
          importedMcp++;
        }
      }
      res.json({ ok: true, importedMcp });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Backup import failed.' });
    }
  });

  // =========================================================================
  // UNIFIED CONNECTION MANAGER OVERVIEW
  // =========================================================================
  app.get('/api/connections/overview', (req, res) => {
    const current = resolveRequestAuth(req, res);
    const projectId = req.query.projectId ? String(req.query.projectId) : null;
    res.json(
      connectionManager.inspectHealth({
        currentAccountId: current?.account.id ?? null,
        projectId,
      })
    );
  });

  // =========================================================================
  // PHASE 2: DEVICE-LEVEL GITHUB INTEGRATION + AUTO GITHUB MCP PROVISIONING
  // =========================================================================

  app.get('/api/github/status', async (req, res) => {
    const current = resolveRequestAuth(req, res);
    const origin = getRequestOrigin(req);
    const connections = githubService.listConnections(current?.account.id ?? null);
    const capabilities = await githubCapabilities.getCapabilitySummary(current?.account.id ?? null);
    res.json({
      osUserProfile: deviceManager.getOsUserProfile(),
      oauthConfig: githubService.getOAuthConfigStatus(origin),
      connections,
      activeConnection: githubService.getActiveConnection(current?.account.id ?? null),
      capabilities,
    });
  });

  app.get('/api/github/capabilities', async (req, res) => {
    const current = resolveRequestAuth(req, res);
    const summary = await githubCapabilities.getCapabilitySummary(current?.account.id ?? null);
    res.json(summary);
  });

  app.post('/api/github/execute', async (req, res) => {
    try {
      const current = resolveRequestAuth(req);
      const action = String(req.body?.action ?? '').trim();
      const params = (req.body?.params && typeof req.body.params === 'object' ? req.body.params : {}) as Record<
        string,
        unknown
      >;
      const confirmedDestructive = Boolean(req.body?.confirmedDestructive);
      const result = await githubCapabilities.execute(action, params, {
        currentAccountId: current?.account.id ?? null,
        confirmedDestructive,
      });
      if (result.requiresConfirmation) {
        res.status(409).json(result);
        return;
      }
      res.status(result.ok ? 200 : 400).json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'GitHub capability execution failed.' });
    }
  });

  app.patch('/api/github/mcp/toolsets', async (req, res) => {
    try {
      const current = resolveRequestAuth(req);
      const toolsets = Array.isArray(req.body?.toolsets) ? req.body.toolsets.map(String) : [];
      const readOnly = Boolean(req.body?.readOnly);
      let server = mcpService.getServerByRegistryName(GITHUB_MCP_REGISTRY_NAME);
      if (!server) {
        const activeCred = await githubService.getActiveToken(current?.account.id ?? null);
        if (!activeCred) {
          res.status(401).json({
            error: 'Connect GitHub first to configure GitHub Official MCP toolsets.',
            code: 'GITHUB_NOT_CONNECTED',
          });
          return;
        }
        server = await mcpService.upsertOfficialGitHubMcpServer({
          token: activeCred.token,
          toolsets,
          readOnly,
        });
      } else {
        server = await mcpService.updateServerToolsets(server.id, { toolsets, readOnly });
      }
      res.json({ server });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to update GitHub MCP toolsets.' });
    }
  });

  app.post('/api/github/connect/token', async (req, res) => {
    try {
      const current = resolveRequestAuth(req);
      const { token, sharedAcrossAccounts } = req.body ?? {};
      const connection = await githubService.connectWithToken({
        token: String(token ?? ''),
        authMethod: 'fine_grained_pat',
        sharedAcrossAccounts: sharedAcrossAccounts !== false,
        ownerAccountId: current?.account.id ?? null,
      });
      const postConnect = await connectionManager.finalizeGitHubConnection(connection.id, current?.account.id ?? null);
      res.status(201).json(postConnect);
    } catch (err) {
      if (err instanceof GitHubError) {
        res.status(err.statusCode).json({ error: err.message, code: err.code });
        return;
      }
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to connect GitHub token.' });
    }
  });

  app.post('/api/github/oauth/start', (req, res) => {
    try {
      const current = resolveRequestAuth(req);
      const origin = getRequestOrigin(req);
      const sharedAcrossAccounts = req.body?.sharedAcrossAccounts !== false;
      const selectAccount = Boolean(req.body?.selectAccount);

      if (githubService.isOAuthConfigured()) {
        const started = githubService.startOAuthFlow({
          origin,
          ownerAccountId: current?.account.id ?? null,
          sharedAcrossAccounts,
          selectAccount,
        });
        res.json({ mode: 'oauth', ...started });
        return;
      }

      const manifestFlow = githubService.startManifestRegistrationFlow({
        origin,
        ownerAccountId: current?.account.id ?? null,
        sharedAcrossAccounts,
        selectAccount,
      });
      res.json({ mode: 'manifest', ...manifestFlow });
    } catch (err) {
      if (err instanceof GitHubError) {
        res.status(err.statusCode).json({ error: err.message, code: err.code });
        return;
      }
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to start GitHub OAuth.' });
    }
  });

  app.get('/api/github/oauth/status/:flowId', (req, res) => {
    const flow = githubService.getOAuthFlowStatus(String(req.params.flowId ?? ''));
    if (!flow) {
      res.json({ status: 'pending' });
      return;
    }
    res.json(flow);
  });

  const renderGitHubPopupHtml = (options: {
    ok: boolean;
    title: string;
    message: string;
    payload: Record<string, unknown>;
  }): string => {
    const safePayload = safeInlineJson(options.payload);
    const accent = options.ok ? '#34d399' : '#f87171';
    return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${escapeHtml(options.title)}</title>
  <style>
    body{margin:0;background:#0e0f12;color:#f3f4f6;font-family:system-ui,-apple-system,sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;padding:24px;}
    .card{max-width:420px;width:100%;background:#16181d;border:1px solid #262932;border-radius:12px;padding:24px;text-align:center;}
    .dot{display:inline-block;width:10px;height:10px;border-radius:999px;background:${accent};margin-right:8px;}
    h1{margin:0 0 8px;font-size:16px;font-weight:600;display:flex;align-items:center;justify-content:center;}
    p{margin:0 0 18px;font-size:13px;line-height:1.5;color:#9ca3af;}
    button{background:#f3f4f6;color:#0e0f12;border:0;border-radius:8px;padding:8px 16px;font-size:13px;font-weight:600;cursor:pointer;}
    button:hover{opacity:0.9;}
  </style>
</head>
<body>
  <div class="card">
    <h1><span class="dot"></span>${escapeHtml(options.title)}</h1>
    <p>${escapeHtml(options.message)}</p>
    <button type="button" onclick="window.close()">Close window</button>
  </div>
  <script>
    (function(){
      var payload = ${safePayload};
      try { if (window.opener && !window.opener.closed) { window.opener.postMessage(payload, '*'); } } catch (e) {}
      try { var bc = new BroadcastChannel('shreyx_github_oauth'); bc.postMessage(payload); bc.close(); } catch (e) {}
      try { localStorage.setItem('shreyx_github_oauth_event', JSON.stringify({ payload: payload, ts: Date.now() })); } catch (e) {}
      ${options.ok ? 'setTimeout(function(){ try { window.close(); } catch (e) {} }, 300);' : ''}
    })();
  </script>
</body>
</html>`;
  };

  const handleGitHubManifestCallback = async (req: Request, res: Response) => {
    const code = String(req.query.code ?? '').trim();
    const state = String(req.query.state ?? '').trim();
    const flowId = state ? githubService.getFlowIdForState(state) : null;
    if (!code || !state) {
      const msg = 'Missing GitHub App manifest confirmation code or state.';
      githubService.markOAuthFlowStatus(flowId, { status: 'error', error: msg });
      res.status(400).type('html').send(
        renderGitHubPopupHtml({
          ok: false,
          title: 'GitHub Setup Failed',
          message: msg,
          payload: { type: 'SHREYX_GITHUB_OAUTH_ERROR', error: msg },
        })
      );
      return;
    }

    try {
      const result = await githubService.completeManifestCallback(code, state);
      // Immediately hand off the same popup window to GitHub OAuth user authorization
      res.redirect(302, result.oauth.authorizeUrl);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'GitHub App registration failed.';
      githubService.markOAuthFlowStatus(flowId, { status: 'error', error: msg });
      res.status(400).type('html').send(
        renderGitHubPopupHtml({
          ok: false,
          title: 'GitHub Setup Failed',
          message: msg,
          payload: { type: 'SHREYX_GITHUB_OAUTH_ERROR', error: msg },
        })
      );
    }
  };

  app.get('/auth/github/manifest/callback', handleGitHubManifestCallback);
  app.get('/auth/github/manifest/callback/', handleGitHubManifestCallback);

  const handleGitHubOAuthCallback = async (req: Request, res: Response) => {
    const code = String(req.query.code ?? '');
    const state = String(req.query.state ?? '');
    const errParam = String(req.query.error_description || req.query.error || '');
    const flowId = state ? githubService.getFlowIdForState(state) : null;

    if (errParam || !code || !state) {
      const msg = errParam || 'Missing GitHub authorization code or state.';
      githubService.markOAuthFlowStatus(flowId, { status: 'error', error: msg });
      res.status(400).type('html').send(
        renderGitHubPopupHtml({
          ok: false,
          title: 'GitHub Connection Failed',
          message: msg,
          payload: { type: 'SHREYX_GITHUB_OAUTH_ERROR', error: msg },
        })
      );
      return;
    }

    try {
      const conn = await githubService.completeOAuthCallback(code, state);
      // Mark connected immediately so the main ShreyX window updates right away without waiting for MCP handshake
      githubService.markOAuthFlowStatus(flowId, {
        status: 'connected',
        login: conn.login,
      });

      // Run repo discovery + GitHub Official MCP auto-provisioning in the background
      void connectionManager
        .finalizeGitHubConnection(conn.id, conn.ownerAccountId)
        .then((postConnect) => {
          githubService.markOAuthFlowStatus(flowId, {
            status: 'connected',
            login: conn.login,
            discoveredRepoCount: postConnect.discoveredRepoCount,
            mcpStatus: postConnect.mcp.status,
            mcpToolCount: postConnect.mcp.toolCount,
          });
        })
        .catch(() => {});

      res.type('html').send(
        renderGitHubPopupHtml({
          ok: true,
          title: `GitHub Connected (@${conn.login})`,
          message: 'Your GitHub account is now connected to ShreyX Code. This window will close automatically—you can return to ShreyX Code.',
          payload: {
            type: 'SHREYX_GITHUB_OAUTH_SUCCESS',
            login: conn.login,
            flowId,
          },
        })
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'GitHub OAuth failed.';
      githubService.markOAuthFlowStatus(flowId, { status: 'error', error: msg });
      res.status(400).type('html').send(
        renderGitHubPopupHtml({
          ok: false,
          title: 'GitHub Connection Failed',
          message: msg,
          payload: { type: 'SHREYX_GITHUB_OAUTH_ERROR', error: msg },
        })
      );
    }
  };

  app.get('/auth/github/callback', handleGitHubOAuthCallback);
  app.get('/auth/github/callback/', handleGitHubOAuthCallback);

  app.post('/api/github/device/start', async (req, res) => {
    try {
      const current = resolveRequestAuth(req);
      const started = await githubService.startDeviceFlow({
        ownerAccountId: current?.account.id ?? null,
        sharedAcrossAccounts: req.body?.sharedAcrossAccounts !== false,
      });
      res.json(started);
    } catch (err) {
      if (err instanceof GitHubError) {
        res.status(err.statusCode).json({ error: err.message, code: err.code });
        return;
      }
      res.status(400).json({ error: err instanceof Error ? err.message : 'Device flow failed.' });
    }
  });

  app.post('/api/github/device/poll', async (req, res) => {
    try {
      const current = resolveRequestAuth(req);
      const result = await githubService.pollDeviceFlow(String(req.body?.flowId ?? ''));
      if (result.status === 'connected' && result.connection) {
        const postConnect = await connectionManager.finalizeGitHubConnection(
          result.connection.id,
          current?.account.id ?? null
        );
        res.json({ status: 'connected', ...postConnect });
        return;
      }
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Device flow poll failed.' });
    }
  });

  app.post('/api/github/connections/:id/active', (req, res) => {
    try {
      const current = resolveRequestAuth(req);
      const connection = githubService.setActiveConnection(req.params.id, current?.account.id ?? null);
      res.json({ connection });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to switch GitHub identity.' });
    }
  });

  app.patch('/api/github/connections/:id/sharing', (req, res) => {
    try {
      const current = resolveRequestAuth(req);
      const connection = githubService.updateSharingPolicy(
        req.params.id,
        Boolean(req.body?.sharedAcrossAccounts),
        current?.account.id ?? null
      );
      res.json({ connection });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to update sharing policy.' });
    }
  });

  app.post('/api/github/connections/:id/health', async (req, res) => {
    try {
      const current = resolveRequestAuth(req);
      const connection = await githubService.verifyConnectionHealth(req.params.id, current?.account.id ?? null);
      res.json({ connection });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Health check failed.' });
    }
  });

  app.delete('/api/github/connections/:id', async (req, res) => {
    const current = resolveRequestAuth(req);
    const result = await connectionManager.revoke('github', req.params.id, {
      currentAccountId: current?.account.id ?? null,
    });
    res.json({ ok: result.ok });
  });

  const resolveGhConnectionId = (req: Request): string => {
    const explicit = String(req.query.connectionId || req.body?.connectionId || '').trim();
    if (explicit) return explicit;
    const current = resolveRequestAuth(req);
    const active = githubService.getActiveConnection(current?.account.id ?? null);
    if (!active) throw new GitHubError('No GitHub account is connected on this device.', 401, 'NOT_CONNECTED');
    return active.id;
  };

  app.get('/api/github/repos', async (req, res) => {
    try {
      const current = resolveRequestAuth(req);
      const connId = resolveGhConnectionId(req);
      const result = await githubService.listRepos(connId, current?.account.id ?? null, {
        search: req.query.search ? String(req.query.search) : undefined,
      });
      res.json(result);
    } catch (err) {
      const status = err instanceof GitHubError ? err.statusCode : 400;
      const code = err instanceof GitHubError ? err.code : 'GITHUB_ERROR';
      res.status(status).json({ error: err instanceof Error ? err.message : 'Unable to list repos.', code });
    }
  });

  app.post('/api/github/repos', async (req, res) => {
    try {
      const current = resolveRequestAuth(req);
      const connId = resolveGhConnectionId(req);
      const result = await githubService.createRepo(connId, current?.account.id ?? null, req.body ?? {});
      res.status(201).json(result);
    } catch (err) {
      const status = err instanceof GitHubError ? err.statusCode : 400;
      const code = err instanceof GitHubError ? err.code : 'GITHUB_ERROR';
      res.status(status).json({ error: err instanceof Error ? err.message : 'Unable to create repo.', code });
    }
  });

  app.get('/api/github/repos/:owner/:repo/details', async (req, res) => {
    try {
      const current = resolveRequestAuth(req);
      const connId = resolveGhConnectionId(req);
      const { owner, repo } = req.params;
      const [branches, pulls, issues, workflows, releases] = await Promise.all([
        githubService.listBranches(connId, current?.account.id ?? null, owner, repo).catch(() => ({ activeIdentity: '', branches: [] })),
        githubService.listPullRequests(connId, current?.account.id ?? null, owner, repo).catch(() => ({ activeIdentity: '', pullRequests: [] })),
        githubService.listIssues(connId, current?.account.id ?? null, owner, repo).catch(() => ({ activeIdentity: '', issues: [] })),
        githubService.listWorkflowRuns(connId, current?.account.id ?? null, owner, repo).catch(() => ({ activeIdentity: '', runs: [] })),
        githubService.listReleases(connId, current?.account.id ?? null, owner, repo).catch(() => ({ activeIdentity: '', releases: [] })),
      ]);
      res.json({
        activeIdentity: branches.activeIdentity || pulls.activeIdentity,
        branches: branches.branches,
        pullRequests: pulls.pullRequests,
        issues: issues.issues,
        workflowRuns: workflows.runs,
        releases: releases.releases,
      });
    } catch (err) {
      const status = err instanceof GitHubError ? err.statusCode : 400;
      const code = err instanceof GitHubError ? err.code : 'GITHUB_ERROR';
      res.status(status).json({ error: err instanceof Error ? err.message : 'Unable to inspect repository.', code });
    }
  });

  app.post('/api/github/repos/:owner/:repo/pulls', async (req, res) => {
    try {
      const current = resolveRequestAuth(req);
      const connId = resolveGhConnectionId(req);
      const result = await githubService.createPullRequest(
        connId,
        current?.account.id ?? null,
        req.params.owner,
        req.params.repo,
        req.body ?? {}
      );
      res.status(201).json(result);
    } catch (err) {
      const status = err instanceof GitHubError ? err.statusCode : 400;
      const code = err instanceof GitHubError ? err.code : 'GITHUB_ERROR';
      res.status(status).json({ error: err instanceof Error ? err.message : 'Unable to create PR.', code });
    }
  });

  app.post('/api/github/repos/:owner/:repo/issues', async (req, res) => {
    try {
      const current = resolveRequestAuth(req);
      const connId = resolveGhConnectionId(req);
      const result = await githubService.createIssue(
        connId,
        current?.account.id ?? null,
        req.params.owner,
        req.params.repo,
        req.body ?? {}
      );
      res.status(201).json(result);
    } catch (err) {
      const status = err instanceof GitHubError ? err.statusCode : 400;
      const code = err instanceof GitHubError ? err.code : 'GITHUB_ERROR';
      res.status(status).json({ error: err instanceof Error ? err.message : 'Unable to create issue.', code });
    }
  });

  app.post('/api/github/clone', async (req, res) => {
    try {
      const current = resolveRequestAuth(req);
      const connId = resolveGhConnectionId(req);
      const { fullName, targetParentDir, folderName, registerAsProject } = req.body ?? {};
      const result = await githubService.cloneRepository(connId, current?.account.id ?? null, {
        fullName: String(fullName ?? ''),
        targetParentDir: String(targetParentDir || process.cwd()),
        folderName: folderName ? String(folderName) : undefined,
      });
      let project = null;
      if (registerAsProject !== false) {
        project = db.createProject({
          name: String(fullName).split('/').pop() || 'cloned-repo',
          rootPath: result.clonedPath,
          description: `Cloned from GitHub (${fullName}) as ${result.activeIdentity}`,
        });
      }
      res.status(201).json({ ...result, project });
    } catch (err) {
      const status = err instanceof GitHubError ? err.statusCode : 400;
      const code = err instanceof GitHubError ? err.code : 'GITHUB_ERROR';
      res.status(status).json({ error: err instanceof Error ? err.message : 'Clone failed.', code });
    }
  });

  app.post('/api/github/push', async (req, res) => {
    try {
      const current = resolveRequestAuth(req);
      const connId = resolveGhConnectionId(req);
      const { projectId, remote, branch, force, confirmedDestructive } = req.body ?? {};
      const project = (projectId ? db.getProject(String(projectId)) : db.listProjects()[0]) ?? null;
      if (!project) {
        res.status(404).json({ error: 'Project not found.' });
        return;
      }
      const result = await githubService.pushWorkspace(connId, current?.account.id ?? null, {
        workspaceRoot: project.rootPath,
        remote,
        branch,
        force: Boolean(force),
        confirmedDestructive: Boolean(confirmedDestructive),
      });
      res.json(result);
    } catch (err) {
      if (err instanceof GitHubError) {
        res.status(err.statusCode).json({
          error: err.message,
          code: err.code,
          requiresConfirmation: err.requiresConfirmation,
        });
        return;
      }
      res.status(400).json({ error: err instanceof Error ? err.message : 'Push failed.' });
    }
  });

  // =========================================================================
  // PHASE 3: MCP SERVER ECOSYSTEM
  // =========================================================================

  app.get('/api/mcp/registry', async (req, res) => {
    try {
      const result = await mcpService.browseRegistry({
        search: req.query.search ? String(req.query.search) : undefined,
        category: req.query.category ? String(req.query.category) : undefined,
        pricing: req.query.pricing ? String(req.query.pricing) : undefined,
        cursor: req.query.cursor ? String(req.query.cursor) : undefined,
        limit: req.query.limit ? Number(req.query.limit) : 50,
        forceRefresh: req.query.refresh === '1',
      });
      res.json({
        servers: result.servers,
        nextCursor: result.nextCursor,
        liveRegistryReachable: result.liveRegistryStatus !== 'offline_fallback',
        liveError: result.error ?? null,
        fetchedAt: new Date().toISOString(),
        categories: result.categories,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Unable to query MCP registry.' });
    }
  });

  app.post('/api/mcp/connect-registry', async (req, res) => {
    try {
      const current = resolveRequestAuth(req);
      const item = req.body?.item as McpRegistryServerItem | undefined;
      if (!item || !item.registryName || !item.title) {
        res.status(400).json({ error: 'Valid registry server manifest is required.' });
        return;
      }
      const result = await connectionManager.connect('mcp', {
        registryItem: item,
        scope: req.body?.scope ?? 'device',
        currentAccountId: current?.account.id ?? null,
        projectId: req.body?.projectId ?? null,
        credential: typeof req.body?.credential === 'string' ? req.body.credential : undefined,
        approveCommand: Boolean(req.body?.approveCommand),
      });
      res.json({
        ok: result.ok,
        nextAction: result.nextAction ?? 'none',
        message: result.message,
        server: result.data ?? null,
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to connect MCP server.' });
    }
  });

  app.get('/api/mcp/servers', (req, res) => {
    const current = resolveRequestAuth(req);
    const projectId = req.query.projectId ? String(req.query.projectId) : null;
    res.json({
      servers: mcpService.listInstalled({ accountId: current?.account.id ?? null, projectId }),
    });
  });

  app.post('/api/mcp/servers', async (req, res) => {
    try {
      const current = resolveRequestAuth(req);
      const body = req.body ?? {};
      const server = mcpService.addServer({
        ...body,
        ownerAccountId: current?.account.id ?? null,
      });
      if (body.connectNow) {
        const connected = await mcpService.connectServer(server.id, {
          approveCommand: Boolean(body.commandApproved),
          allowLocalhost: Boolean(body.allowLocalhost),
        });
        res.status(201).json({ server: connected });
        return;
      }
      res.status(201).json({ server });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to add MCP server.' });
    }
  });

  app.post('/api/mcp/servers/import-json', (req, res) => {
    try {
      const current = resolveRequestAuth(req);
      const servers = mcpService.importConfigJson(String(req.body?.json ?? ''), {
        scope: req.body?.scope ?? 'device',
        ownerAccountId: current?.account.id ?? null,
        projectId: req.body?.projectId ?? null,
      });
      res.status(201).json({ servers });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'JSON import failed.' });
    }
  });

  app.post('/api/mcp/servers/:id/credential', (req, res) => {
    try {
      const server = mcpService.setServerCredential(req.params.id, String(req.body?.credential ?? ''));
      res.json({ server });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to store MCP credential.' });
    }
  });

  app.post('/api/mcp/servers/:id/connect', async (req, res) => {
    try {
      const server = await mcpService.connectServer(req.params.id, {
        approveCommand: Boolean(req.body?.approveCommand),
        approveTools: Boolean(req.body?.approveTools),
        allowLocalhost: Boolean(req.body?.allowLocalhost),
      });
      res.json({ server });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to connect MCP server.' });
    }
  });

  app.post('/api/mcp/servers/:id/disconnect', async (req, res) => {
    const server = await mcpService.disconnectServer(req.params.id);
    res.json({ server });
  });

  app.post('/api/mcp/servers/:id/approve-integrity', (req, res) => {
    try {
      const server = mcpService.approveToolsIntegrity(req.params.id);
      res.json({ server });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to approve tool hash.' });
    }
  });

  app.patch('/api/mcp/servers/:id/enabled', (req, res) => {
    const server = mcpService.setServerEnabled(req.params.id, Boolean(req.body?.enabled));
    if (!server) {
      res.status(404).json({ error: 'MCP server not found.' });
      return;
    }
    res.json({ server });
  });

  app.patch('/api/mcp/servers/:id/permissions', (req, res) => {
    try {
      const server = mcpService.updateToolPermission(
        req.params.id,
        String(req.body?.toolName ?? ''),
        req.body?.permission
      );
      res.json({ server });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to update permission.' });
    }
  });

  app.post('/api/mcp/servers/:id/call', async (req, res) => {
    try {
      const result = await mcpService.callServerTool(
        req.params.id,
        String(req.body?.toolName ?? ''),
        (req.body?.arguments as Record<string, unknown>) ?? {},
        { bypassPermissionAsk: Boolean(req.body?.confirmed) }
      );
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'MCP tool invocation failed.' });
    }
  });

  app.delete('/api/mcp/servers/:id', async (req, res) => {
    const ok = await mcpService.removeServer(req.params.id);
    res.json({ ok });
  });

  // =========================================================================
  // PHASE 4: PLUGIN & EXTENSION MARKETPLACE
  // =========================================================================

  app.get('/api/plugins/catalog', (req, res) => {
    res.json({
      catalog: pluginService.listCatalog({
        search: req.query.search ? String(req.query.search) : undefined,
        category: req.query.category ? String(req.query.category) : undefined,
      }),
    });
  });

  app.get('/api/plugins/installed', (_req, res) => {
    res.json({
      installed: pluginService.listInstalled(),
      logs: pluginService.listActivityLogs(40),
    });
  });

  app.post('/api/plugins/inspect', async (req, res) => {
    try {
      const result = await pluginService.inspectSource({
        sourceType: req.body?.sourceType,
        value: String(req.body?.value ?? ''),
      });
      res.json({ ...result, compatibility: result.manifest.compatibility });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to inspect plugin source.' });
    }
  });

  app.post('/api/plugins/install', (req, res) => {
    try {
      const plugin = pluginService.installPlugin({
        manifest: req.body?.manifest,
        installSource: String(req.body?.installSource ?? 'custom'),
        permissionsApproved: Boolean(req.body?.permissionsApproved),
      });
      res.status(201).json({ plugin });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Plugin installation failed.' });
    }
  });

  app.patch('/api/plugins/installed/:id/enabled', (req, res) => {
    const plugin = pluginService.setPluginEnabled(req.params.id, Boolean(req.body?.enabled));
    if (!plugin) {
      res.status(404).json({ error: 'Plugin not found.' });
      return;
    }
    res.json({ plugin });
  });

  app.patch('/api/plugins/installed/:id/hooks', (req, res) => {
    const plugin = pluginService.setHooksApproved(req.params.id, Boolean(req.body?.approved));
    if (!plugin) {
      res.status(404).json({ error: 'Plugin not found.' });
      return;
    }
    res.json({ plugin });
  });

  app.post('/api/plugins/installed/:id/rollback', (req, res) => {
    try {
      const plugin = pluginService.rollbackPlugin(req.params.id);
      res.json({ plugin });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Rollback failed.' });
    }
  });

  app.delete('/api/plugins/installed/:id', (req, res) => {
    const ok = pluginService.uninstallPlugin(req.params.id);
    res.json({ ok });
  });
}
