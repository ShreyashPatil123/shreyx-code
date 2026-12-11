import 'dotenv/config';
import express from 'express';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import crypto from 'node:crypto';
import { createServer as createViteServer } from 'vite';
import { ShreyXDatabase } from './src/core/db';
import { ProviderRegistry } from './src/core/providers/registry';
import { selectModelForTask } from './src/core/router';
import {
  getSandboxDisclosure,
  isSensitiveFilePath,
  redactSecrets,
  resolveProjectPath,
  validateProviderBaseUrl,
} from './src/core/sandbox';
import { ToolEngine } from './src/core/toolEngine';
import { AgentCore, type AgentEvent } from './src/core/agentCore';
import { SubagentOrchestrator } from './src/core/orchestrator';
import { discoverMultiFolderContext } from './src/core/contextEngine';
import { detectInstalledToolchainsAsync } from './src/core/languageSelector';
import {
  previewServerManager,
  rewritePreviewHtml,
  rewritePreviewJs,
  validatePreviewPort,
} from './src/core/previewManager';
import {
  closeBrowserSession,
  getBrowserControlMode,
  getCachedBrowserFrame,
  openBrowserUrl,
  performManualBrowserInput,
  refreshBrowserFrame,
  resizeBrowserViewport,
  setBrowserControlMode,
} from './src/core/browser/agentBrowser';
import { transcribeAudioBase64 } from './src/core/stt/speechService';
import {
  createGitCheckpoint,
  createGitWorktree,
  getGitDiff,
  getGitLog,
  getGitStatus,
  listGitBranches,
} from './src/core/gitManager';
import { createLocalSnapshot, listLocalSnapshots } from './src/core/snapshotManager';
import { runCoreEvaluationSuite } from './src/core/evaluation';
import { CredentialVault } from './src/core/freeFinder/vault';
import { FreeDiscoveryEngine } from './src/core/freeFinder/discoveryEngine';
import { FreeOAuthManager } from './src/core/freeFinder/oauthManager';
import { FreeFinderService } from './src/core/freeFinder/service';
import { DeviceManager } from './src/core/device/deviceManager';
import { AuthService } from './src/core/auth/authService';
import { DeviceGitHubService } from './src/core/github/githubService';
import { GitHubCapabilityLayer } from './src/core/github/githubCapabilities';
import { ConnectionManager } from './src/core/connections/connectionManager';
import { McpService } from './src/core/mcp/mcpService';
import { PluginService } from './src/core/plugins/pluginService';
import { registerEcosystemRoutes } from './src/server/ecosystemRoutes';
import { registerProjectRoutes } from './src/server/projectRoutes';
import { createApiAuthMiddleware, resolveRequestAuth } from './src/server/authMiddleware';
import {
  DebugLogger,
  normalizeDebugCategory,
  normalizeDebugLevel,
  normalizeDebugSource,
} from './src/core/debugLogger';
import { WebResearchService } from './src/core/research/webResearchService';
import { enrichProject } from './src/core/projectService';
import {
  NO_PROJECT_WORKSPACE_ID,
  type AgentRole,
  type ApprovalScopeMode,
  type ArtifactReviewAction,
  type ModelDefinition,
  type ProviderLocality,
  type ProviderProtocol,
  type RoutingMode,
} from './src/core/types';

function readCliFlag(name: string): string | undefined {
  const idx = process.argv.indexOf(name);
  if (idx !== -1 && idx + 1 < process.argv.length) {
    return process.argv[idx + 1];
  }
  return undefined;
}

const PORT = Number(readCliFlag('--port') ?? process.env.PORT ?? 3000);
const HOST = readCliFlag('--host') ?? process.env.HOST ?? '0.0.0.0';

const db = new ShreyXDatabase();
const vault = new CredentialVault();
db.setVaultCredentialChecker((providerId) => vault.hasSecret(providerId));
const deviceManager = new DeviceManager();
const rawDb = db.getRawDb();
const auditHook = (category: 'sandbox' | 'provider' | 'git' | 'tool') => (
  action: string,
  outcome: 'success' | 'error' | 'blocked',
  details: Record<string, unknown>
) => {
  db.logAudit({ projectId: null, sessionId: null, category, action, outcome, details });
};
const authService = new AuthService(rawDb, deviceManager, { onAudit: auditHook('sandbox') });
const githubService = new DeviceGitHubService(rawDb, vault, deviceManager, { onAudit: auditHook('git') });
const mcpService = new McpService(rawDb, vault, deviceManager, { onAudit: auditHook('tool') });
const pluginService = new PluginService(rawDb, { onAudit: auditHook('tool') });
const connectionManager = new ConnectionManager(db, vault, githubService, mcpService, pluginService);
const githubCapabilities = new GitHubCapabilityLayer(githubService, mcpService);

const registry = new ProviderRegistry(db, vault);
const freeDiscovery = new FreeDiscoveryEngine({
  cacheTtlMinutes: 60,
  initialSnapshot: db.getFreeRegistryCache(),
  onPersist: (snap) => db.saveFreeRegistryCache(snap),
});
const freeOAuth = new FreeOAuthManager();
const freeFinder = new FreeFinderService(db, registry, vault, freeDiscovery, freeOAuth);
const debugLogger = new DebugLogger(path.resolve(process.cwd(), 'data', 'shreyx-debug.log'));
const webResearch = new WebResearchService(db, vault);
const toolEngine = new ToolEngine();
toolEngine.setMcpBridge(mcpService);
toolEngine.setGitHubBridge(githubCapabilities);
toolEngine.setDatabase(db);
toolEngine.setResearchService(webResearch);
const agentCore = new AgentCore(db, registry, toolEngine);
agentCore.setPluginContextProvider(() => pluginService.getActivePluginContext());
const orchestrator = new SubagentOrchestrator(db, registry, toolEngine);
agentCore.setOrchestrator(orchestrator);
// Warm toolchain cache asynchronously on startup so first agent turns never block on 33 sync `where` calls
void detectInstalledToolchainsAsync().catch(() => {});

// Capture agent errors, completions, failovers, and tool/test executions into persistent diagnostic log
agentCore.on('agent_event', (evt: AgentEvent) => {
  if (evt.type === 'error') {
    const payload = (evt.payload ?? {}) as { error?: string; message?: string };
    debugLogger.log({
      level: 'error',
      source: 'agent',
      category: 'agent',
      message: payload.error || payload.message || 'Agent turn failed',
      details: { sessionId: evt.sessionId, phase: evt.phase },
    });
  } else if (evt.type === 'completed') {
    const payload = (evt.payload ?? {}) as { modelUsed?: string; toolCalls?: number };
    debugLogger.log({
      level: 'info',
      source: 'agent',
      category: 'agent',
      message: `Agent turn completed${payload.modelUsed ? ` (${payload.modelUsed})` : ''}`,
      details: { sessionId: evt.sessionId, ...payload },
    });
  } else if (evt.type === 'progress_update') {
    const payload = (evt.payload ?? {}) as { summary?: string; detail?: string; modelName?: string };
    const text = `${payload.summary ?? ''} ${payload.detail ?? ''}`;
    if (/failover|retry|rate limit|error|test|verify|command/i.test(text)) {
      debugLogger.log({
        level: /failover|error|rate limit/i.test(text) ? 'warn' : 'info',
        source: 'agent',
        category: /test|verify/i.test(text) ? 'test' : /failover|rate limit/i.test(text) ? 'provider' : 'agent',
        message: payload.summary || 'Agent progress update',
        details: { sessionId: evt.sessionId, detail: payload.detail, modelName: payload.modelName },
      });
    }
  } else if (evt.type === 'message') {
    const msg = evt.payload as {
      kind?: string;
      toolName?: string;
      content?: string;
      metadata?: Record<string, unknown>;
    } | null;
    if (msg?.kind === 'tool_result') {
      const isCmd = msg.toolName === 'run_command' || msg.toolName === 'run_terminal_command';
      const failed = /\b(exit code [1-9]|failed|error:|FAIL)\b/i.test(msg.content ?? '');
      debugLogger.log({
        level: failed ? 'warn' : 'info',
        source: 'agent',
        category: isCmd ? 'test' : 'agent',
        message: `Tool ${msg.toolName ?? 'unknown'} ${failed ? 'reported issues' : 'completed'}`,
        details: {
          sessionId: evt.sessionId,
          toolName: msg.toolName,
          outputPreview: (msg.content ?? '').slice(0, 600),
        },
      });
    }
  }
});

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);
  app.use((req, res, next) => {
    const limit = req.path === '/api/stt/transcribe' ? '12mb' : '2mb';
    express.json({ limit })(req, res, next);
  });

  // Capture API errors and key manual-test actions into data/shreyx-debug.log
  app.use('/api', (req, res, next) => {
    const started = Date.now();
    let capturedError: string | null = null;
    const origJson = res.json.bind(res);
    res.json = ((body: unknown) => {
      if (body && typeof body === 'object' && 'error' in body && typeof (body as { error?: unknown }).error === 'string') {
        capturedError = (body as { error: string }).error;
      }
      return origJson(body);
    }) as typeof res.json;

    res.on('finish', () => {
      if (req.path.startsWith('/debug/logs')) return;
      if (req.path === '/auth/me' && res.statusCode === 401) return;
      const durationMs = Date.now() - started;
      const isError = res.statusCode >= 400;
      const isInterestingMutation =
        req.method !== 'GET' &&
        /\/(terminal|evaluations|free-finder\/connect|providers\/[^/]+\/test|git\/|projects$)/.test(req.path);

      if (!isError && !isInterestingMutation) return;

      const category = req.path.includes('/git')
        ? 'git'
        : req.path.includes('/providers') || req.path.includes('/free-finder')
        ? 'provider'
        : req.path.includes('/evaluations') || req.path.includes('/terminal')
        ? 'test'
        : req.path.includes('/projects')
        ? 'project'
        : 'api';

      debugLogger.log({
        level: res.statusCode >= 500 ? 'error' : isError ? 'warn' : 'info',
        source: 'server',
        category,
        message: `${req.method} /api${req.path} -> HTTP ${res.statusCode} (${durationMs}ms)${capturedError ? `: ${capturedError}` : ''}`,
        details: {
          method: req.method,
          path: `/api${req.path}`,
          statusCode: res.statusCode,
          durationMs,
          ...(capturedError ? { error: capturedError } : {}),
        },
      });
    });

    next();
  });

  // Mandatory server-side authentication & CSRF gate for all protected /api/* routes
  app.use('/api', createApiAuthMiddleware(authService));

  // ---- Health, System & Sandbox Disclosure ----
  app.get('/api/health', (req, res) => {
    const current = resolveRequestAuth(authService, req, res);
    if (!current) {
      res.json({
        status: 'ok',
        platform: 'ShreyX Code',
        version: '0.1.0',
      });
      return;
    }
    const projects = db.listProjects();
    const activeProject = projects[0];
    res.json({
      status: 'ok',
      platform: 'ShreyX Code',
      version: '0.1.0',
      sandbox: getSandboxDisclosure(),
      repoContext: activeProject ? discoverMultiFolderContext(activeProject) : null,
      ecosystem: {
        mcpSupport: 'live-registry-stdio-streamable-http',
        pluginSupport: 'shreyx-claude-antigravity-codex-adapters',
        githubSupport: 'device-scoped-vault-isolated',
        authSupport: 'shreyx-accounts-mandatory-gate',
      },
    });
  });

  registerEcosystemRoutes(app, {
    db,
    vault,
    deviceManager,
    authService,
    githubService,
    mcpService,
    pluginService,
    connectionManager,
    githubCapabilities,
  });

  registerProjectRoutes(app, {
    db,
    authService,
    githubService,
  });

  // Helper to resolve active root (supports session Git worktrees cleanly)
  const resolveActiveProjectRoot = (projectId: string | undefined, sessionId?: string | undefined) => {
    const project = (projectId ? db.getProject(projectId) : db.listProjects()[0]) ?? null;
    if (!project) return null;
    const session = sessionId ? db.getSession(sessionId) : null;
    const activeRoot =
      session && session.projectId === project.id && session.worktreePath && fs.existsSync(session.worktreePath)
        ? session.worktreePath
        : project.rootPath;
    return { project, activeRoot };
  };

  // ---- Workspace Files, Git, Terminal & Rollback ----
  app.get('/api/workspace/files', async (req, res) => {
    try {
      const projectId = String(req.query.projectId ?? '');
      const sessionId = req.query.sessionId ? String(req.query.sessionId) : undefined;
      const dir = String(req.query.dir ?? '.');
      const target = resolveActiveProjectRoot(projectId || undefined, sessionId);
      if (!target) {
        res.status(404).json({ error: 'Project not found.' });
        return;
      }
      const { project, activeRoot } = target;
      const resolved = resolveProjectPath(project, dir, activeRoot);
      const absDir = resolved.absPath;
      const ignored = new Set(['node_modules', '.git', 'dist', '.playwright-cli', '.aistudio', 'data']);
      const items = fs.existsSync(absDir)
        ? fs
            .readdirSync(absDir, { withFileTypes: true })
            .filter((d) => !ignored.has(d.name))
            .sort((a, b) => {
              if (a.isDirectory() && !b.isDirectory()) return -1;
              if (!a.isDirectory() && b.isDirectory()) return 1;
              return a.name.localeCompare(b.name);
            })
            .map((d) => {
              const full = path.join(absDir, d.name);
              const rel = path.relative(resolved.folderRoot, full).replace(/\\/g, '/');
              const displayPath = resolved.isPrimary ? rel : `@${resolved.folderName}/${rel}`;
              return {
                name: d.name,
                path: displayPath,
                type: d.isDirectory() ? 'directory' : 'file',
                size: d.isFile() ? fs.statSync(full).size : 0,
              };
            })
        : [];

      // At root '.', surface attached secondary folders cleanly as virtual top-level directories
      if (dir === '.' && project.secondaryFolders.length > 0) {
        for (const sf of project.secondaryFolders) {
          items.unshift({
            name: `@${sf.name}`,
            path: `@${sf.name}`,
            type: 'directory',
            size: 0,
          });
        }
      }

      res.json({ directory: dir, entries: items });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to list files.' });
    }
  });

  app.get('/api/workspace/file', (req, res) => {
    try {
      const projectId = String(req.query.projectId ?? '');
      const sessionId = req.query.sessionId ? String(req.query.sessionId) : undefined;
      const relPath = String(req.query.path ?? '');
      const target = resolveActiveProjectRoot(projectId || undefined, sessionId);
      if (!target) {
        res.status(404).json({ error: 'Project not found.' });
        return;
      }
      if (!relPath) {
        res.status(400).json({ error: 'Query parameter "path" is required.' });
        return;
      }
      if (isSensitiveFilePath(relPath)) {
        res.status(403).json({ error: `Protected secret file "${relPath}" cannot be inspected directly.` });
        return;
      }
      const resolved = resolveProjectPath(target.project, relPath, target.activeRoot);
      const abs = resolved.absPath;
      if (!fs.existsSync(abs) || fs.statSync(abs).isDirectory()) {
        res.status(404).json({ error: 'File not found.' });
        return;
      }
      const stat = fs.statSync(abs);
      if (stat.size > 500_000) {
        res.status(413).json({ error: 'File exceeds 500 KB preview limit.' });
        return;
      }
      const content = fs.readFileSync(abs, 'utf8');
      res.json({ path: resolved.displayPath, size: stat.size, content });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to read file.' });
    }
  });

  app.put('/api/workspace/file', (req, res) => {
    try {
      const { projectId, sessionId, path: relPath, content } = req.body ?? {};
      const target = resolveActiveProjectRoot(projectId ? String(projectId) : undefined, sessionId ? String(sessionId) : undefined);
      if (!target) {
        res.status(404).json({ error: 'Project not found.' });
        return;
      }
      if (!relPath || typeof relPath !== 'string' || typeof content !== 'string') {
        res.status(400).json({ error: 'path and content strings are required.' });
        return;
      }
      if (isSensitiveFilePath(relPath)) {
        res.status(403).json({ error: `Protected secret file "${relPath}" cannot be modified from the editor.` });
        return;
      }
      const resolved = resolveProjectPath(target.project, relPath, target.activeRoot);
      const abs = resolved.absPath;
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, content, 'utf8');
      const stat = fs.statSync(abs);
      db.logAudit({
        projectId: target.project.id,
        sessionId: sessionId ? String(sessionId) : null,
        category: 'tool',
        action: `editor_save:${resolved.displayPath}`,
        outcome: 'success',
        details: { bytes: stat.size },
      });
      res.json({ ok: true, path: resolved.displayPath, size: stat.size });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to save file.' });
    }
  });

  app.get('/api/workspace/git', async (req, res) => {
    const projectId = String(req.query.projectId ?? '');
    const sessionId = req.query.sessionId ? String(req.query.sessionId) : undefined;
    const includeDiff = req.query.includeDiff !== 'false';
    const target = resolveActiveProjectRoot(projectId || undefined, sessionId);
    if (!target) {
      res.status(404).json({ error: 'Project not found.' });
      return;
    }
    const [status, log, branches] = await Promise.all([
      getGitStatus(target.activeRoot),
      getGitLog(target.activeRoot, 20),
      listGitBranches(target.activeRoot),
    ]);
    const trackedChangeCount = status.modified.length + status.staged.length;
    const diff =
      includeDiff && trackedChangeCount <= 60 && status.untracked.length <= 150
        ? await getGitDiff(target.activeRoot, undefined, { maxBytes: 350 * 1024 })
        : '';
    const checkpoints = listLocalSnapshots(target.project.id);
    res.json({ status, diff, log, branches, checkpoints });
  });

  app.get('/api/workspace/git/diff', async (req, res) => {
    const projectId = String(req.query.projectId ?? '');
    const sessionId = req.query.sessionId ? String(req.query.sessionId) : undefined;
    const relPath = String(req.query.path ?? '').trim();
    const target = resolveActiveProjectRoot(projectId || undefined, sessionId);
    if (!target) {
      res.status(404).json({ error: 'Project not found.' });
      return;
    }
    if (!relPath) {
      res.status(400).json({ error: 'Query parameter "path" is required.' });
      return;
    }
    const diff = await getGitDiff(target.activeRoot, relPath, { maxBytes: 2 * 1024 * 1024 });
    res.json({ path: relPath, diff });
  });

  app.post('/api/workspace/checkpoint', async (req, res) => {
    const { projectId, label } = req.body ?? {};
    const project = (projectId ? db.getProject(projectId) : db.listProjects()[0]) ?? null;
    if (!project) {
      res.status(404).json({ error: 'Project not found.' });
      return;
    }
    const cleanLabel = String(label ?? 'manual-checkpoint').trim() || 'manual-checkpoint';
    const status = await getGitStatus(project.rootPath);
    const gitResult = await createGitCheckpoint(project.rootPath, cleanLabel);
    const snapshot = createLocalSnapshot({
      projectId: project.id,
      rootPath: project.rootPath,
      label: cleanLabel,
      gitBranch: status.branch,
      gitRef: gitResult.ref || status.lastCommit?.hash || null,
      kind: 'checkpoint',
    });
    db.logAudit({
      projectId: project.id,
      sessionId: null,
      category: 'git',
      action: 'create_checkpoint',
      outcome: 'success',
      details: { snapshotId: snapshot.id, gitRef: gitResult.ref || null, label: cleanLabel },
    });
    res.json({
      ok: true,
      ref: gitResult.ref || snapshot.id,
      snapshot,
      gitCheckpoint: gitResult,
      message: gitResult.ok
        ? `Checkpoint "${snapshot.label}" saved (${snapshot.fileCount} files + Git ref ${gitResult.ref.slice(0, 8)}).`
        : `Local checkpoint "${snapshot.label}" saved (${snapshot.fileCount} files).`,
    });
  });

  app.post('/api/workspace/terminal', async (req, res) => {
    const { projectId, sessionId, command } = req.body ?? {};
    const project = (projectId ? db.getProject(projectId) : db.listProjects()[0]) ?? null;
    if (!project) {
      res.status(404).json({ error: 'Project not found.' });
      return;
    }
    if (!command || typeof command !== 'string') {
      res.status(400).json({ error: 'Command string is required.' });
      return;
    }

    const result = await toolEngine.execute(
      'run_command',
      { command },
      {
        project,
        sessionId: String(sessionId ?? 'manual_terminal'),
        agentRole: 'developer',
      }
    );

    if (result.requiresApproval && sessionId) {
      const approval = db.createApproval({
        sessionId: String(sessionId),
        projectId: project.id,
        actionType: result.requiresApproval.actionType,
        summary: result.requiresApproval.summary,
        details: {
          ...result.requiresApproval.details,
          source: 'manual_terminal',
        },
        riskLevel: result.requiresApproval.riskLevel,
      });
      agentCore.notifyApprovalCreated(String(sessionId), approval);
      res.status(202).json({ ok: false, approvalRequired: approval, output: result.output });
      return;
    }

    db.logAudit({
      projectId: project.id,
      sessionId: sessionId ? String(sessionId) : null,
      category: 'tool',
      action: `terminal:${command}`,
      outcome: result.ok ? 'allowed' : 'blocked',
      details: { durationMs: result.durationMs },
    });

    res.json(result);
  });

  app.post('/api/workspace/rollback', (req, res) => {
    const { projectId, sessionId, relativePath } = req.body ?? {};
    const project = (projectId ? db.getProject(projectId) : db.listProjects()[0]) ?? null;
    if (!project || !sessionId || !relativePath) {
      res.status(400).json({ error: 'projectId, sessionId, and relativePath are required.' });
      return;
    }
    const result = toolEngine.rollbackLastEdit(String(sessionId), project.rootPath, String(relativePath));
    res.json(result);
  });

  // ---- Universal Model Provider Manager ----
  const ALLOWED_PROTOCOLS = new Set<ProviderProtocol>([
    'gemini',
    'openai-compatible',
    'anthropic-compatible',
    'ollama',
    'custom-http',
  ]);
  const ALLOWED_LOCALITIES = new Set<ProviderLocality>(['local', 'cloud']);

  const enrichProviderWithMask = (provider: ReturnType<typeof db.getProvider>) => {
    if (!provider) return provider;
    const meta = vault.getMetadata(provider.id);
    return {
      ...provider,
      maskedCredential: meta?.maskedCredential ?? null,
    };
  };

  app.get('/api/providers', (_req, res) => {
    res.json({ providers: db.listProviders().map((p) => enrichProviderWithMask(p)) });
  });

  app.post('/api/providers', async (req, res) => {
    try {
      const { name, vendor, protocol, locality, baseUrl, apiKeyEnvVar, apiKey, modelId, autoTest, enabled } =
        req.body ?? {};
      const cleanName = typeof name === 'string' ? name.trim() : '';
      const cleanBaseUrl = typeof baseUrl === 'string' ? baseUrl.trim() : '';
      const normalizedProtocol = (protocol === 'anthropic' ? 'anthropic-compatible' : protocol) as ProviderProtocol;
      const normalizedLocality = locality as ProviderLocality;

      if (!cleanName || !cleanBaseUrl || !ALLOWED_PROTOCOLS.has(normalizedProtocol) || !ALLOWED_LOCALITIES.has(normalizedLocality)) {
        res.status(400).json({ error: 'Valid name, protocol, locality, and baseUrl are required.' });
        return;
      }
      validateProviderBaseUrl(cleanBaseUrl, normalizedLocality);

      const safeEnvVar =
        apiKeyEnvVar && typeof apiKeyEnvVar === 'string' && apiKeyEnvVar.trim()
          ? apiKeyEnvVar.trim().toUpperCase().replace(/[^A-Z0-9_]/g, '')
          : null;

      let provider = db.createProvider({
        name: cleanName,
        vendor: typeof vendor === 'string' && vendor.trim() ? vendor.trim() : cleanName,
        protocol: normalizedProtocol,
        locality: normalizedLocality,
        baseUrl: cleanBaseUrl,
        apiKeyEnvVar: normalizedLocality === 'local' ? null : safeEnvVar,
        enabled: enabled !== false,
      });

      const cleanApiKey = typeof apiKey === 'string' ? apiKey.trim() : '';
      if (cleanApiKey && normalizedLocality === 'cloud') {
        vault.setSecret({
          providerId: provider.id,
          secret: cleanApiKey,
          authMethod: 'manual_api_key',
        });
        provider = db.getProvider(provider.id) ?? provider;
      }

      const cleanModelId = typeof modelId === 'string' ? modelId.trim() : '';
      if (cleanModelId) {
        const manualModel: ModelDefinition = {
          id: `mdl_${crypto.randomBytes(6).toString('hex')}`,
          providerId: provider.id,
          modelId: cleanModelId,
          displayName: cleanModelId,
          capabilities: {
            toolCalling: true,
            structuredOutput: true,
            streaming: true,
            vision: /vision|4o|4\.1|claude|gemini|vl/i.test(cleanModelId),
            reasoning: /o1|o3|o4|r1|reasoner|thinking|qwen3|kimi/i.test(cleanModelId),
            parallelToolCalls: true,
            contextLength: 128000,
          },
          costPer1kInputUsd: normalizedLocality === 'local' ? 0 : undefined,
          costPer1kOutputUsd: normalizedLocality === 'local' ? 0 : undefined,
          codingScore: 84,
          toolReliability: 85,
          isManual: true,
          enabled: true,
        };
        db.upsertModel(manualModel);
        provider = db.getProvider(provider.id) ?? provider;
      }

      let testResult: Awaited<ReturnType<typeof registry.testProvider>>['result'] | null = null;
      if (autoTest !== false && (normalizedLocality === 'local' || provider.credentialConfigured)) {
        try {
          const outcome = await registry.testProvider(provider.id);
          provider = outcome.provider;
          testResult = outcome.result;
        } catch (testErr) {
          testResult = {
            ok: false,
            latencyMs: 0,
            discoveredModels: [],
            error: redactSecrets(testErr instanceof Error ? testErr.message : 'Connection test failed.'),
          };
        }
      }

      res.status(201).json({ provider: enrichProviderWithMask(provider), testResult });
    } catch (err) {
      res.status(400).json({ error: redactSecrets(err instanceof Error ? err.message : 'Unable to create provider.') });
    }
  });

  app.patch('/api/providers/:id', async (req, res) => {
    try {
      const existing = db.getProvider(req.params.id);
      if (!existing) {
        res.status(404).json({ error: 'Provider not found.' });
        return;
      }
      const rawProtocol = req.body?.protocol === 'anthropic' ? 'anthropic-compatible' : req.body?.protocol;
      if (rawProtocol !== undefined && !ALLOWED_PROTOCOLS.has(rawProtocol as ProviderProtocol)) {
        res.status(400).json({ error: 'Invalid provider protocol.' });
        return;
      }
      const nextLocality = (req.body?.locality ?? existing.locality) as ProviderLocality;
      if (!ALLOWED_LOCALITIES.has(nextLocality)) {
        res.status(400).json({ error: 'Invalid provider locality.' });
        return;
      }
      const nextBaseUrl = String(req.body?.baseUrl ?? existing.baseUrl).trim();
      validateProviderBaseUrl(nextBaseUrl, nextLocality);

      let updated = db.updateProvider(req.params.id, {
        name: typeof req.body?.name === 'string' && req.body.name.trim() ? req.body.name.trim() : undefined,
        vendor: typeof req.body?.vendor === 'string' && req.body.vendor.trim() ? req.body.vendor.trim() : undefined,
        protocol: rawProtocol as ProviderProtocol | undefined,
        locality: nextLocality,
        baseUrl: nextBaseUrl,
        apiKeyEnvVar:
          nextLocality === 'local'
            ? null
            : req.body?.apiKeyEnvVar !== undefined
              ? String(req.body.apiKeyEnvVar).trim().toUpperCase().replace(/[^A-Z0-9_]/g, '') || null
              : existing.apiKeyEnvVar,
        enabled: req.body?.enabled,
      });

      let keyUpdated = false;
      if (req.body?.clearApiKey === true || nextLocality === 'local') {
        vault.deleteSecret(req.params.id);
        updated = db.getProvider(req.params.id);
      } else if (nextLocality === 'cloud' && typeof req.body?.apiKey === 'string' && req.body.apiKey.trim()) {
        vault.setSecret({
          providerId: req.params.id,
          secret: req.body.apiKey.trim(),
          authMethod: 'manual_api_key',
        });
        keyUpdated = true;
        updated = db.getProvider(req.params.id);
      }

      let testResult: Awaited<ReturnType<typeof registry.testProvider>>['result'] | null = null;
      if (keyUpdated && req.body?.autoTest !== false && updated) {
        try {
          const outcome = await registry.testProvider(updated.id);
          updated = outcome.provider;
          testResult = outcome.result;
        } catch (testErr) {
          testResult = {
            ok: false,
            latencyMs: 0,
            discoveredModels: [],
            error: redactSecrets(testErr instanceof Error ? testErr.message : 'Connection test failed.'),
          };
        }
      }

      res.json({ provider: enrichProviderWithMask(updated), testResult });
    } catch (err) {
      res.status(400).json({ error: redactSecrets(err instanceof Error ? err.message : 'Unable to update provider.') });
    }
  });

  app.delete('/api/providers/:id', (req, res) => {
    const deleted = db.deleteProvider(req.params.id);
    if (!deleted) {
      res.status(404).json({ error: 'Provider not found.' });
      return;
    }
    vault.deleteSecret(req.params.id);
    res.json({ ok: true });
  });

  app.post('/api/providers/:id/test', async (req, res) => {
    try {
      const outcome = await registry.testProvider(req.params.id);
      res.json({ ...outcome, provider: enrichProviderWithMask(outcome.provider) });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Provider test failed.' });
    }
  });

  app.post('/api/providers/:id/models', (req, res) => {
    const provider = db.getProvider(req.params.id);
    if (!provider) {
      res.status(404).json({ error: 'Provider not found.' });
      return;
    }
    const { modelId, displayName, contextLength, toolCalling, reasoning, vision, codingScore, costPer1kInputUsd, costPer1kOutputUsd } =
      req.body ?? {};
    if (!modelId || typeof modelId !== 'string') {
      res.status(400).json({ error: 'modelId is required.' });
      return;
    }
    const model: ModelDefinition = {
      id: `mdl_${crypto.randomBytes(6).toString('hex')}`,
      providerId: provider.id,
      modelId: modelId.trim(),
      displayName: String(displayName ?? modelId).trim(),
      capabilities: {
        toolCalling: toolCalling !== false,
        structuredOutput: true,
        streaming: true,
        vision: Boolean(vision),
        reasoning: Boolean(reasoning),
        parallelToolCalls: toolCalling !== false,
        contextLength: Math.max(2048, Number(contextLength ?? 65536)),
      },
      costPer1kInputUsd: costPer1kInputUsd !== undefined ? Number(costPer1kInputUsd) : provider.locality === 'local' ? 0 : undefined,
      costPer1kOutputUsd: costPer1kOutputUsd !== undefined ? Number(costPer1kOutputUsd) : provider.locality === 'local' ? 0 : undefined,
      codingScore: Math.max(1, Math.min(100, Number(codingScore ?? 82))),
      toolReliability: toolCalling !== false ? 85 : 40,
      isManual: true,
      enabled: true,
    };
    db.upsertModel(model);
    res.status(201).json({ model, provider: db.getProvider(provider.id) });
  });

  app.delete('/api/models/:id', (req, res) => {
    const ok = db.deleteModel(req.params.id);
    res.json({ ok });
  });

  // ---- Model Router ----
  app.get('/api/router/policy', (_req, res) => {
    res.json({ policy: db.getRoutingPolicy() });
  });

  app.patch('/api/router/policy', (req, res) => {
    const updated = db.updateRoutingPolicy(req.body ?? {});
    res.json({ policy: updated });
  });

  app.post('/api/router/preview', (req, res) => {
    try {
      const role = (req.body?.role ?? 'developer') as AgentRole;
      const modeOverride = req.body?.mode as RoutingMode | undefined;
      const requireToolCalling = req.body?.requireToolCalling !== false;
      const decision = selectModelForTask(db.listProviders(), db.getRoutingPolicy(), {
        role,
        modeOverride,
        requireToolCalling,
        exhaustedProviderIds: db.getActiveExhaustedProviderIds(),
      });
      res.json({ ok: true, decision });
    } catch (err) {
      res.json({ ok: false, error: err instanceof Error ? err.message : 'No route available.' });
    }
  });

  // ---- ShreyX Free Model Finder ----
  const renderOAuthCallbackPage = (payload: {
    type: 'SHREYX_OAUTH_COMPLETE';
    providerId: string;
    ok: boolean;
    message: string;
  }) => {
    const safeJson = JSON.stringify(payload).replace(/</g, '\\u003c').replace(/>/g, '\\u003e');
    const title = payload.ok ? 'Connected to ShreyX Code' : 'Authorization Failed';
    const heading = payload.ok ? 'Connection complete' : 'Authorization could not be completed';
    const bodyText = payload.ok
      ? 'Your free provider account is verified and stored in the ShreyX encrypted credential vault. This window will close automatically.'
      : payload.message.replace(/[<>&"']/g, '');
    return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width,initial-scale=1" />
    <title>${title}</title>
    <style>
      body { margin:0; font-family: system-ui, -apple-system, sans-serif; background:#0b0f15; color:#e6edf3; display:flex; align-items:center; justify-content:center; min-height:100vh; padding:24px; }
      .card { max-width:420px; width:100%; background:#111923; border:1px solid #263244; border-radius:10px; padding:20px; }
      h1 { margin:0 0 8px; font-size:15px; font-weight:600; }
      p { margin:0; font-size:13px; line-height:1.5; color:#9aa7b8; }
    </style>
  </head>
  <body>
    <div class="card">
      <h1>${heading}</h1>
      <p>${bodyText}</p>
    </div>
    <script>
      (function() {
        var payload = ${safeJson};
        try {
          if (window.opener && !window.opener.closed) {
            window.opener.postMessage(payload, '*');
          }
        } catch (e) {}
        setTimeout(function() { window.close(); }, 600);
      })();
    </script>
  </body>
</html>`;
  };

  app.get('/api/free-finder/registry', async (_req, res) => {
    try {
      const data = await freeFinder.getSnapshot({ forceScan: false });
      res.json(data);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Unable to load free provider registry.' });
    }
  });

  app.post('/api/free-finder/scan', async (_req, res) => {
    try {
      const data = await freeFinder.getSnapshot({ forceScan: true });
      res.json(data);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Free provider scan failed.' });
    }
  });

  app.post('/api/free-finder/oauth/start', (req, res) => {
    try {
      const providerId = String(req.body?.providerId ?? '').trim();
      if (!providerId) {
        res.status(400).json({ error: 'providerId is required.' });
        return;
      }
      const hasAppUrl = Boolean(process.env.APP_URL?.trim());
      const forwardedProto = String(req.headers['x-forwarded-proto'] ?? '').split(',')[0].trim();
      const host = String(req.headers['x-forwarded-host'] ?? req.headers.host ?? '').split(',')[0].trim();
      const proto = forwardedProto || (host.startsWith('localhost') || host.startsWith('127.0.0.1') ? 'http' : req.protocol || 'https');
      const derivedOrigin = !hasAppUrl && host ? `${proto}://${host}` : undefined;
      const result = freeFinder.startOAuthPkce(providerId, derivedOrigin);
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to start OAuth PKCE flow.' });
    }
  });

  app.get(['/auth/openrouter/callback', '/auth/openrouter/callback/'], async (req, res) => {
    const code = typeof req.query.code === 'string' ? req.query.code.trim() : '';
    const state = typeof req.query.state === 'string' ? req.query.state.trim() : '';
    const errParam = typeof req.query.error === 'string' ? req.query.error.trim() : '';

    if (errParam) {
      res.status(400).type('html').send(
        renderOAuthCallbackPage({
          type: 'SHREYX_OAUTH_COMPLETE',
          providerId: 'openrouter',
          ok: false,
          message: `OpenRouter returned error: ${errParam}`,
        })
      );
      return;
    }

    if (!code || !state) {
      res.status(400).type('html').send(
        renderOAuthCallbackPage({
          type: 'SHREYX_OAUTH_COMPLETE',
          providerId: 'openrouter',
          ok: false,
          message: 'Missing authorization code or state parameter.',
        })
      );
      return;
    }

    try {
      const result = await freeFinder.completeOpenRouterOAuth(code, state);
      res.status(result.ok ? 200 : 400).type('html').send(
        renderOAuthCallbackPage({
          type: 'SHREYX_OAUTH_COMPLETE',
          providerId: 'openrouter',
          ok: result.ok,
          message: result.ok
            ? `OpenRouter connected (${result.registeredModelsCount} free models ready).`
            : result.error || 'OpenRouter verification failed.',
        })
      );
    } catch (err) {
      res.status(400).type('html').send(
        renderOAuthCallbackPage({
          type: 'SHREYX_OAUTH_COMPLETE',
          providerId: 'openrouter',
          ok: false,
          message: err instanceof Error ? err.message : 'OAuth exchange failed.',
        })
      );
    }
  });

  app.post('/api/free-finder/connect', async (req, res) => {
    try {
      const providerId = String(req.body?.providerId ?? '').trim();
      if (!providerId) {
        res.status(400).json({ error: 'providerId is required.' });
        return;
      }
      const apiKey = typeof req.body?.apiKey === 'string' ? req.body.apiKey.trim() : undefined;
      const accountId = typeof req.body?.accountId === 'string' ? req.body.accountId.trim() : undefined;
      const runInferenceCheck = Boolean(req.body?.runInferenceCheck);
      const authMethod = req.body?.authMethod;

      const result = await freeFinder.connectProvider({
        providerId,
        apiKey,
        accountId,
        authMethod,
        runInferenceCheck,
      });
      res.status(result.ok ? 200 : 400).json(result);
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : 'Unable to connect provider.' });
    }
  });

  app.post('/api/free-finder/disconnect', (req, res) => {
    const providerId = String(req.body?.providerId ?? '').trim();
    if (!providerId) {
      res.status(400).json({ error: 'providerId is required.' });
      return;
    }
    const result = freeFinder.disconnectProvider(providerId);
    res.json(result);
  });

  app.patch('/api/free-finder/policy', (req, res) => {
    try {
      const { freeOnlyEnforced, maxRequestsPerHour, mode } = req.body ?? {};
      const patch: Record<string, unknown> = {};
      if (typeof freeOnlyEnforced === 'boolean') {
        patch.freeOnlyEnforced = freeOnlyEnforced;
        if (freeOnlyEnforced) {
          patch.mode = 'free-only';
        } else if (!mode && db.getRoutingPolicy().mode === 'free-only') {
          patch.mode = 'best-available';
        }
      }
      if (typeof mode === 'string') {
        patch.mode = mode;
        if (mode === 'free-only') patch.freeOnlyEnforced = true;
      }
      if (maxRequestsPerHour !== undefined) {
        patch.maxRequestsPerHour =
          maxRequestsPerHour === null ? null : Math.max(1, Math.min(10000, Number(maxRequestsPerHour)));
      }
      const policy = db.updateRoutingPolicy(patch);
      res.json({ policy });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to update free-only policy.' });
    }
  });

  // ---- Sessions & Autonomous Execution ----
  app.get('/api/sessions', (req, res) => {
    const projectId = req.query.projectId ? String(req.query.projectId) : undefined;
    const includeArchived = req.query.includeArchived !== 'false';
    res.json({ sessions: db.listSessions(projectId, { includeArchived }) });
  });

  app.post('/api/sessions', async (req, res) => {
    try {
      const { projectId, noProject, title, mode, permissionMode, routingMode, executionTarget } = req.body ?? {};
      const useNoProject =
        noProject === true ||
        projectId === NO_PROJECT_WORKSPACE_ID ||
        (!projectId && db.listProjects().length === 0);

      const targetProject = useNoProject
        ? db.ensureNoProjectWorkspace()
        : projectId
          ? db.getProject(String(projectId))
          : db.listProjects()[0];

      if (!targetProject) {
        res.status(404).json({ error: 'Project not found.' });
        return;
      }

      const isScratchpad = targetProject.id === NO_PROJECT_WORKSPACE_ID;
      const desiredTarget: 'local' | 'worktree' =
        !isScratchpad &&
        (executionTarget === 'worktree' ||
          (executionTarget === undefined && targetProject.settings?.defaultExecutionTarget === 'worktree'))
          ? 'worktree'
          : 'local';

      let worktreePath: string | null = null;
      let worktreeBranch: string | null = null;
      let finalTarget: 'local' | 'worktree' = desiredTarget;

      if (desiredTarget === 'worktree') {
        const wt = await createGitWorktree(targetProject.rootPath, String(title ?? 'session'));
        if (!wt.ok || !wt.path || !wt.branch) {
          if (executionTarget === 'worktree') {
            res.status(400).json({ error: wt.error || 'Unable to create isolated Git worktree for this project.' });
            return;
          }
          // If worktree was only a project default and repo has no commits yet, fall back safely to local
          finalTarget = 'local';
        } else {
          worktreePath = wt.path;
          worktreeBranch = wt.branch;
        }
      }

      const effectiveMode =
        mode === 'plan_only' || mode === 'autonomous'
          ? mode
          : targetProject.settings?.defaultRunMode ?? 'autonomous';

      const effectivePermissionMode =
        permissionMode === 'default' || permissionMode === 'turbo' || permissionMode === 'auto'
          ? permissionMode
          : 'auto';

      const session = db.createSession({
        projectId: targetProject.id,
        title: String(title ?? (isScratchpad ? 'Direct Chat' : 'New Engineering Session')),
        mode: effectiveMode,
        permissionMode: effectivePermissionMode,
        routingMode: (routingMode as RoutingMode | undefined) ?? targetProject.settings?.routingModeOverride ?? undefined,
        executionTarget: finalTarget,
        worktreePath,
        worktreeBranch,
      });
      res.status(201).json({ session });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to create session.' });
    }
  });

  app.get('/api/sessions/:id', (req, res) => {
    const session = db.getSession(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'Session not found.' });
      return;
    }
    const rawLimit = String(req.query.messageLimit ?? '350').trim().toLowerCase();
    const totalMessages = db.countMessages(session.id);
    const limit = rawLimit === 'all' ? undefined : Math.max(50, Math.min(2000, Number(rawLimit) || 350));
    const messages = db.listMessages(session.id, limit ? { limit } : undefined);
    res.json({
      session,
      messages,
      totalMessages,
      hasEarlierMessages: Boolean(limit && totalMessages > messages.length),
      approvals: db.listApprovals(session.id),
      questions: db.listQuestionRequests(session.id),
      artifacts: db.listArtifacts({ sessionId: session.id }),
      subagents: db.listSubagents(session.id),
      backups: toolEngine.getBackups(session.id).map((b) => ({
        relativePath: b.relativePath,
        timestamp: b.timestamp,
      })),
      running: agentCore.isRunning(session.id),
      liveSnapshot: agentCore.getLiveSnapshot(session.id),
    });
  });

  app.patch('/api/sessions/:id', (req, res) => {
    const updated = db.updateSession(req.params.id, req.body ?? {});
    if (!updated) {
      res.status(404).json({ error: 'Session not found.' });
      return;
    }
    res.json({ session: updated });
  });

  app.patch('/api/sessions/:id/project', async (req, res) => {
    try {
      const targetProjectId = typeof req.body?.projectId === 'string' ? req.body.projectId.trim() : '';
      if (!targetProjectId || targetProjectId === NO_PROJECT_WORKSPACE_ID) {
        res.status(400).json({ error: 'A valid target projectId is required.' });
        return;
      }
      const targetProject = db.getProject(targetProjectId);
      if (!targetProject) {
        res.status(404).json({ error: 'Target project not found.' });
        return;
      }
      const updated = db.reassignSessionProject(req.params.id, targetProjectId);
      if (!updated) {
        res.status(404).json({ error: 'Session not found.' });
        return;
      }
      const enriched = await enrichProject(db, targetProject);
      res.json({ session: updated, project: enriched });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to switch session project.' });
    }
  });

  app.delete('/api/sessions/:id', (req, res) => {
    agentCore.cancelRun(req.params.id);
    const ok = db.deleteSession(req.params.id);
    res.json({ ok });
  });

  app.get('/api/sessions/:id/stream', (req, res) => {
    const sessionId = req.params.id;
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    // Immediately emit current live snapshot so reconnecting clients catch up seamlessly
    const snapshot = agentCore.getLiveSnapshot(sessionId);
    res.write(
      `data: ${JSON.stringify({
        type: 'snapshot',
        sessionId,
        payload: snapshot,
        timestamp: new Date().toISOString(),
      })}\n\n`
    );

    const listener = (evt: AgentEvent) => {
      if (evt.sessionId === sessionId && !res.writableEnded) {
        res.write(`data: ${JSON.stringify(evt)}\n\n`);
      }
    };
    agentCore.on('agent_event', listener);
    const heartbeat = setInterval(() => {
      if (!res.writableEnded) {
        res.write(`: heartbeat\n\n`);
      }
    }, 15000);

    req.on('close', () => {
      clearInterval(heartbeat);
      agentCore.off('agent_event', listener);
    });
  });

  app.post('/api/sessions/:id/run', async (req, res) => {
    const sessionId = req.params.id;
    const { prompt, mode, permissionMode, role, modelOverrideId, reasoningEffort, resumeFromCheckpoint } = req.body ?? {};
    const session = db.getSession(sessionId);
    if (!session) {
      res.status(404).json({ error: 'Session not found.' });
      return;
    }
    if (agentCore.isRunning(sessionId)) {
      res.status(409).json({ error: 'Session is already running. Pause, redirect, or cancel it first.' });
      return;
    }

    const isResume = Boolean(resumeFromCheckpoint);
    let effectivePrompt = typeof prompt === 'string' ? prompt.trim() : '';
    if (!effectivePrompt && isResume) {
      const priorMsgs = db.listMessages(sessionId);
      const lastUser = [...priorMsgs].reverse().find((m) => m.role === 'user' && m.content.trim().length > 0);
      effectivePrompt = lastUser?.content.trim() || 'Continue from where execution stopped.';
    }
    if (!effectivePrompt) {
      res.status(400).json({ error: 'A non-empty engineering prompt is required.' });
      return;
    }

    const validEffort =
      reasoningEffort === 'low' || reasoningEffort === 'medium' || reasoningEffort === 'high' || reasoningEffort === 'auto'
        ? reasoningEffort
        : 'auto';

    const validPermissionMode =
      permissionMode === 'default' || permissionMode === 'turbo' || permissionMode === 'auto'
        ? permissionMode
        : session.permissionMode ?? 'auto';

    // Start asynchronously so SSE/polling captures every live phase immediately
    void agentCore.runTurn(sessionId, effectivePrompt, {
      mode: mode === 'plan_only' ? 'plan_only' : 'autonomous',
      permissionMode: validPermissionMode,
      role: (role as AgentRole) ?? 'orchestrator',
      modelOverrideId: modelOverrideId ?? null,
      reasoningEffort: validEffort,
      resumeFromCheckpoint: isResume,
    });

    res.status(202).json({ ok: true, sessionId, status: 'started' });
  });

  app.post('/api/sessions/:id/pause', (req, res) => {
    res.json({ ok: agentCore.pauseRun(req.params.id) });
  });

  app.post('/api/sessions/:id/resume', (req, res) => {
    res.json({ ok: agentCore.resumeRun(req.params.id) });
  });

  app.post('/api/sessions/:id/cancel', (req, res) => {
    res.json({ ok: agentCore.cancelRun(req.params.id) });
  });

  app.post('/api/sessions/:id/redirect', (req, res) => {
    const { instruction } = req.body ?? {};
    if (!instruction || typeof instruction !== 'string') {
      res.status(400).json({ error: 'instruction is required.' });
      return;
    }
    res.json({ ok: agentCore.redirectRun(req.params.id, instruction.trim()) });
  });

  // ---- Managed In-App Browser Preview Server & Real Browser Automation Engine ----
  app.post('/api/browser/open', async (req, res) => {
    const sessionId = String(req.body?.sessionId || 'default');
    const url = String(req.body?.url || '').trim();
    const vp =
      req.body?.viewport &&
      typeof req.body.viewport.width === 'number' &&
      typeof req.body.viewport.height === 'number'
        ? { width: req.body.viewport.width, height: req.body.viewport.height }
        : undefined;
    const frame = await openBrowserUrl(sessionId, url, 'manual', vp);
    res.status(frame.error && !frame.alive ? 400 : 200).json({ frame });
  });

  app.post('/api/browser/resize', async (req, res) => {
    const sessionId = String(req.body?.sessionId || 'default');
    const width = Number(req.body?.width ?? 1280);
    const height = Number(req.body?.height ?? 800);
    const frame = await resizeBrowserViewport(sessionId, width, height);
    res.json({ frame });
  });

  app.get('/api/browser/frame', async (req, res) => {
    const sessionId = String(req.query.sessionId || 'default');
    const refresh = req.query.refresh === '1';
    const frame = refresh ? await refreshBrowserFrame(sessionId) : getCachedBrowserFrame(sessionId);
    res.json({
      frame: frame ?? {
        sessionId,
        alive: false,
        controlMode: getBrowserControlMode(sessionId),
        url: '',
        title: '',
        screenshotBase64: null,
        updatedAt: new Date().toISOString(),
      },
    });
  });

  app.post('/api/browser/interact', async (req, res) => {
    const sessionId = String(req.body?.sessionId || 'default');
    const action = req.body?.action as 'click_xy' | 'scroll' | 'type' | 'press' | 'back' | 'reload';
    if (!action) {
      res.status(400).json({ error: 'action is required.' });
      return;
    }
    const frame = await performManualBrowserInput(sessionId, {
      action,
      x: typeof req.body?.x === 'number' ? req.body.x : undefined,
      y: typeof req.body?.y === 'number' ? req.body.y : undefined,
      deltaY: typeof req.body?.deltaY === 'number' ? req.body.deltaY : undefined,
      text: typeof req.body?.text === 'string' ? req.body.text : undefined,
      key: typeof req.body?.key === 'string' ? req.body.key : undefined,
    });
    res.json({ frame });
  });

  app.post('/api/browser/mode', (req, res) => {
    const sessionId = String(req.body?.sessionId || 'default');
    const mode = req.body?.mode === 'auto' ? 'auto' : 'manual';
    const updated = setBrowserControlMode(sessionId, mode);
    res.json({ ok: true, controlMode: updated });
  });

  app.post('/api/browser/close', async (req, res) => {
    const sessionId = String(req.body?.sessionId || 'default');
    await closeBrowserSession(sessionId);
    res.json({ ok: true });
  });

  // ---- Built-In Local Speech-to-Text (Whisper Base.en, lazy-loaded) ----
  app.post('/api/stt/transcribe', async (req, res) => {
    try {
      const audioBase64 = typeof req.body?.audioBase64 === 'string' ? req.body.audioBase64 : '';
      if (!audioBase64) {
        res.status(400).json({ error: 'audioBase64 is required.' });
        return;
      }
      const result = await transcribeAudioBase64(audioBase64);
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Transcription failed.' });
    }
  });

  app.get('/api/sessions/:id/preview', (req, res) => {
    const session = db.getSession(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'Session not found.' });
      return;
    }
    const managed = previewServerManager.getStatus(req.params.id);
    const snapshot = agentCore.getLiveSnapshot(req.params.id);
    res.json({ preview: managed ?? snapshot.browserPreview ?? null });
  });

  app.post('/api/sessions/:id/preview/stop', (req, res) => {
    const session = db.getSession(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'Session not found.' });
      return;
    }
    const stopped = previewServerManager.stopSession(req.params.id);
    const current = agentCore.getLiveSnapshot(req.params.id).browserPreview;
    if (current) {
      const updated = { ...current, status: 'stopped' as const };
      agentCore.emit('agent_event', {
        sessionId: req.params.id,
        type: 'browser_preview',
        phase: 'idle',
        payload: updated,
        timestamp: new Date().toISOString(),
      });
    }
    res.json({ ok: true, stopped });
  });

  // Strictly loopback-only reverse proxy (127.0.0.1:<port>) for rendering user project dev servers in BrowserPreviewPane.
  // Protected by createApiAuthMiddleware above; blocks port 3000 and privileged ports to prevent self-looping or SSRF.
  app.use('/api/preview-proxy/:port', (req, res) => {
    const targetPort = validatePreviewPort(req.params.port);
    if (!targetPort) {
      res.status(400).json({ error: 'Invalid preview port. Must be an unprivileged port between 1024 and 65535 (excluding 3000).' });
      return;
    }
    const subPath = req.url && req.url.startsWith('/') ? req.url : `/${req.url || ''}`;
    const proxyPrefix = `/api/preview-proxy/${targetPort}`;

    // Build clean forwarded headers (strip hop-by-hop headers & accept-encoding so HTML/JS rewriting works cleanly)
    const forwardHeaders: http.OutgoingHttpHeaders = {};
    for (const [k, v] of Object.entries(req.headers)) {
      const lower = k.toLowerCase();
      if (
        lower === 'host' ||
        lower === 'connection' ||
        lower === 'keep-alive' ||
        lower === 'transfer-encoding' ||
        lower === 'accept-encoding' ||
        lower === 'cookie' ||
        lower === 'authorization'
      ) {
        continue;
      }
      if (v !== undefined) {
        forwardHeaders[lower] = v;
      }
    }
    forwardHeaders['host'] = `127.0.0.1:${targetPort}`;
    forwardHeaders['accept-encoding'] = 'identity';

    let serializedBody: Buffer | null = null;
    if (
      req.method !== 'GET' &&
      req.method !== 'HEAD' &&
      req.readableEnded &&
      req.body !== undefined
    ) {
      if (Buffer.isBuffer(req.body)) {
        serializedBody = req.body;
      } else if (typeof req.body === 'string') {
        serializedBody = Buffer.from(req.body, 'utf8');
      } else if (typeof req.body === 'object' && Object.keys(req.body as Record<string, unknown>).length > 0) {
        serializedBody = Buffer.from(JSON.stringify(req.body), 'utf8');
      }
      if (serializedBody) {
        forwardHeaders['content-length'] = String(serializedBody.byteLength);
      } else {
        delete forwardHeaders['content-length'];
      }
    }

    const proxyReq = http.request(
      {
        hostname: '127.0.0.1',
        port: targetPort,
        method: req.method,
        path: subPath,
        headers: forwardHeaders,
        timeout: 25_000,
      },
      (proxyRes) => {
        const statusCode = proxyRes.statusCode ?? 200;
        const contentType = String(proxyRes.headers['content-type'] ?? '').toLowerCase();
        const isHtml = contentType.includes('text/html');
        const isJs =
          contentType.includes('javascript') ||
          contentType.includes('ecmascript') ||
          /\.(m?js|ts|tsx|jsx)(\?|$)/i.test(subPath);

        // Copy safe response headers, rewriting relative redirects and removing iframe blockers
        const outHeaders: Record<string, string | string[]> = {};
        for (const [k, v] of Object.entries(proxyRes.headers)) {
          if (v === undefined) continue;
          const lower = k.toLowerCase();
          if (
            lower === 'x-frame-options' ||
            lower === 'content-security-policy' ||
            lower === 'transfer-encoding' ||
            lower === 'connection' ||
            lower === 'content-encoding'
          ) {
            continue;
          }
          if (lower === 'location' && typeof v === 'string') {
            if (v.startsWith('/') && !v.startsWith('//') && !v.startsWith(proxyPrefix)) {
              outHeaders[k] = `${proxyPrefix}${v}`;
            } else {
              const localMatch = v.match(new RegExp(`^https?://(?:localhost|127\\.0\\.0\\.1):${targetPort}(/.*)?$`, 'i'));
              outHeaders[k] = localMatch ? `${proxyPrefix}${localMatch[1] || '/'}` : v;
            }
            continue;
          }
          outHeaders[k] = v;
        }

        if (isHtml || isJs) {
          const chunks: Buffer[] = [];
          let totalBytes = 0;
          const MAX_REWRITE_BYTES = 5 * 1024 * 1024;
          let exceeded = false;

          proxyRes.on('data', (chunk: Buffer) => {
            totalBytes += chunk.byteLength;
            if (totalBytes <= MAX_REWRITE_BYTES) {
              chunks.push(chunk);
            } else {
              exceeded = true;
            }
          });
          proxyRes.on('end', () => {
            if (res.headersSent) return;
            const raw = Buffer.concat(chunks);
            const bodyBuf = exceeded
              ? raw
              : Buffer.from(
                  isHtml
                    ? rewritePreviewHtml(raw.toString('utf8'), proxyPrefix)
                    : rewritePreviewJs(raw.toString('utf8'), proxyPrefix),
                  'utf8'
                );
            delete outHeaders['content-length'];
            outHeaders['content-length'] = String(bodyBuf.byteLength);
            res.writeHead(statusCode, outHeaders);
            res.end(bodyBuf);
          });
        } else {
          res.writeHead(statusCode, outHeaders);
          proxyRes.pipe(res);
        }
      }
    );

    proxyReq.on('timeout', () => {
      proxyReq.destroy();
      if (!res.headersSent) {
        res.status(504).send(
          `<!doctype html><html><body style="font-family:system-ui,sans-serif;background:#111;color:#e5e5e5;padding:32px">` +
            `<h3 style="margin:0 0 8px">Preview server timed out</h3>` +
            `<p style="color:#a3a3a3;font-size:13px">Local server on port ${targetPort} did not respond within 25 seconds.</p>` +
            `</body></html>`
        );
      }
    });

    proxyReq.on('error', () => {
      if (!res.headersSent) {
        res.status(502).send(
          `<!doctype html><html><body style="font-family:system-ui,sans-serif;background:#111;color:#e5e5e5;padding:32px">` +
            `<h3 style="margin:0 0 8px">No preview server running on port ${targetPort}</h3>` +
            `<p style="color:#a3a3a3;font-size:13px">Start the project dev server or ask ShreyX Code to preview the app, then click Reload.</p>` +
            `</body></html>`
        );
      }
    });

    if (serializedBody) {
      proxyReq.end(serializedBody);
    } else if (req.method === 'GET' || req.method === 'HEAD' || req.readableEnded) {
      proxyReq.end();
    } else {
      req.pipe(proxyReq);
    }
  });

  // ---- Subagents ----
  app.get('/api/sessions/:id/subagents', (req, res) => {
    res.json({ subagents: db.listSubagents(req.params.id) });
  });

  app.post('/api/sessions/:id/subagents', async (req, res) => {
    try {
      const { role, task, targetFiles } = req.body ?? {};
      if (!role || !task || typeof task !== 'string') {
        res.status(400).json({ error: 'Specialist role and task description are required.' });
        return;
      }
      const subagent = await orchestrator.spawnSpecialist({
        sessionId: req.params.id,
        role: role as AgentRole,
        task: task.trim(),
        targetFiles: Array.isArray(targetFiles) ? targetFiles.map(String) : [],
      });
      res.status(201).json({ subagent });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to spawn subagent.' });
    }
  });

  app.post('/api/subagents/:id/cancel', (req, res) => {
    res.json({ ok: orchestrator.cancelSubagent(req.params.id) });
  });

  app.post('/api/subagents/:id/retry', async (req, res) => {
    try {
      const subagent = await orchestrator.retrySubagent(req.params.id);
      res.status(201).json({ subagent });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to retry subagent.' });
    }
  });

  // ---- Approvals & Audit ----
  app.get('/api/approvals', (req, res) => {
    const sessionId = req.query.sessionId ? String(req.query.sessionId) : undefined;
    res.json({ approvals: db.listApprovals(sessionId) });
  });

  app.post('/api/approvals/:id/resolve', async (req, res) => {
    const { decision, reason, autoResume, scopeMode } = req.body ?? {};
    if (decision !== 'approved' && decision !== 'denied') {
      res.status(400).json({ error: 'decision must be "approved" or "denied".' });
      return;
    }
    const normalizedScope: ApprovalScopeMode =
      scopeMode === 'always_scoped' ? 'always_scoped' : 'once';
    const result = await agentCore.resolveApproval(
      req.params.id,
      decision,
      reason ? String(reason) : undefined,
      { autoResume: Boolean(autoResume), scopeMode: normalizedScope }
    );
    res.json(result);
  });

  // ---- Narrow Project-Scoped Permissions ----
  app.get('/api/permissions/scoped', (req, res) => {
    const projectId = req.query.projectId ? String(req.query.projectId) : undefined;
    res.json({ permissions: db.listScopedPermissions(projectId) });
  });

  app.delete('/api/permissions/scoped/:id', (req, res) => {
    const ok = db.revokeScopedPermission(req.params.id);
    if (!ok) {
      res.status(404).json({ error: 'Scoped permission not found.' });
      return;
    }
    db.logAudit({
      projectId: null,
      sessionId: null,
      category: 'approval',
      action: 'scoped_permission_revoked',
      outcome: 'success',
      details: { permissionId: req.params.id },
    });
    res.json({ ok: true });
  });

  // ---- Interactive Artifacts, Comments, Versioning, Review & Explicit Export ----
  app.get('/api/artifacts', (req, res) => {
    const sessionId = req.query.sessionId ? String(req.query.sessionId) : undefined;
    const projectId = req.query.projectId ? String(req.query.projectId) : undefined;
    res.json({ artifacts: db.listArtifacts({ sessionId, projectId }) });
  });

  app.get('/api/artifacts/:id', (req, res) => {
    const artifact = db.getArtifact(req.params.id);
    if (!artifact) {
      res.status(404).json({ error: 'Artifact not found.' });
      return;
    }
    res.json({ artifact });
  });

  app.get('/api/artifacts/:id/versions', (req, res) => {
    const artifact = db.getArtifact(req.params.id);
    if (!artifact) {
      res.status(404).json({ error: 'Artifact not found.' });
      return;
    }
    res.json({ versions: db.listArtifactVersions(artifact.id) });
  });

  app.post('/api/artifacts/:id/comments', (req, res) => {
    const artifact = db.getArtifact(req.params.id);
    if (!artifact) {
      res.status(404).json({ error: 'Artifact not found.' });
      return;
    }
    const { sectionId, sectionTitle, content } = req.body ?? {};
    if (!content || typeof content !== 'string' || !content.trim()) {
      res.status(400).json({ error: 'Comment content is required.' });
      return;
    }
    const comment = db.addArtifactComment({
      artifactId: artifact.id,
      sectionId: typeof sectionId === 'string' && sectionId.trim() ? sectionId.trim() : 'overview',
      sectionTitle: typeof sectionTitle === 'string' && sectionTitle.trim() ? sectionTitle.trim() : 'Overview',
      content: content.trim().slice(0, 2000),
      author: 'user',
    });
    const updated = db.getArtifact(artifact.id);
    res.status(201).json({ comment, artifact: updated });
  });

  app.patch('/api/artifacts/:id/comments/:commentId', (req, res) => {
    const artifact = db.getArtifact(req.params.id);
    if (!artifact) {
      res.status(404).json({ error: 'Artifact not found.' });
      return;
    }
    const resolved = Boolean(req.body?.resolved);
    const ok = db.resolveArtifactComment(req.params.commentId, resolved);
    if (!ok) {
      res.status(404).json({ error: 'Comment not found.' });
      return;
    }
    res.json({ ok: true, artifact: db.getArtifact(artifact.id) });
  });

  app.post('/api/artifacts/:id/review', async (req, res) => {
    const { action, feedback } = req.body ?? {};
    const validActions: ArtifactReviewAction[] = [
      'approve',
      'request_changes',
      'reject',
      'proceed',
      'regenerate',
    ];
    if (!validActions.includes(action)) {
      res.status(400).json({ error: 'Invalid artifact review action.' });
      return;
    }
    const result = await agentCore.reviewArtifact(
      req.params.id,
      action as ArtifactReviewAction,
      typeof feedback === 'string' ? feedback.trim().slice(0, 3000) : undefined
    );
    if (!result.ok) {
      res.status(404).json(result);
      return;
    }
    res.json(result);
  });

  app.post('/api/artifacts/:id/export', (req, res) => {
    const artifact = db.getArtifact(req.params.id);
    if (!artifact) {
      res.status(404).json({ error: 'Artifact not found.' });
      return;
    }
    const project = db.getProject(artifact.projectId);
    if (!project) {
      res.status(404).json({ error: 'Associated project not found.' });
      return;
    }
    const relativePath = typeof req.body?.relativePath === 'string' ? req.body.relativePath.trim() : '';
    if (!relativePath || !relativePath.endsWith('.md')) {
      res.status(400).json({ error: 'Export path must be a relative Markdown (.md) path inside the project.' });
      return;
    }
    try {
      if (isSensitiveFilePath(relativePath)) {
        res.status(403).json({ error: 'Cannot export into a sensitive path.' });
        return;
      }
      const resolved = resolveProjectPath(project, relativePath, project.rootPath);
      fs.mkdirSync(path.dirname(resolved.absPath), { recursive: true });
      const header = `<!-- Exported from ShreyX Code Artifact: ${artifact.title} (v${artifact.version}) -->\n\n`;
      fs.writeFileSync(resolved.absPath, `${header}${artifact.contentMarkdown}\n`, 'utf8');
      const updated = db.markArtifactExported(artifact.id, resolved.displayPath);
      db.logAudit({
        projectId: project.id,
        sessionId: artifact.sessionId,
        category: 'tool',
        action: `artifact_exported:${resolved.displayPath}`,
        outcome: 'success',
        details: { artifactId: artifact.id, path: resolved.displayPath },
      });
      res.json({ ok: true, path: resolved.displayPath, artifact: updated });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to export artifact.' });
    }
  });

  // ---- Free-First Web Research Provider Status & Configuration ----
  app.get('/api/research/status', (_req, res) => {
    res.json({
      settings: webResearch.getSettings(),
      providers: webResearch.getProviderStatuses(),
    });
  });

  app.post('/api/research/settings', (req, res) => {
    const body = (req.body ?? {}) as {
      freeOnlyMode?: boolean;
      allowPaidFallback?: boolean;
      searxngBaseUrl?: string;
      enabledProviders?: Record<string, boolean>;
      apiKeys?: Partial<Record<'tavily' | 'serpapi' | 'brave', string>>;
    };
    if (body.searxngBaseUrl && body.searxngBaseUrl.trim()) {
      try {
        validateProviderBaseUrl(body.searxngBaseUrl.trim(), 'cloud');
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid SearXNG URL.' });
        return;
      }
    }
    const settings = webResearch.updateSettings(body);
    res.json({
      settings,
      providers: webResearch.getProviderStatuses(),
    });
  });

  app.post('/api/questions/:id/answer', async (req, res) => {
    const { answers, skipped, autoResume } = req.body ?? {};
    if (!skipped && !Array.isArray(answers)) {
      res.status(400).json({ error: 'answers array is required unless skipped is true.' });
      return;
    }
    const result = await agentCore.answerQuestionRequest(
      req.params.id,
      Array.isArray(answers) ? answers : [],
      { skipped: Boolean(skipped), autoResume: autoResume !== false }
    );
    if (!result.ok) {
      res.status(400).json(result);
      return;
    }
    res.json(result);
  });

  app.get('/api/audit', (req, res) => {
    const limit = Math.min(200, Math.max(10, Number(req.query.limit ?? 80)));
    res.json({ events: db.listAuditEvents(limit) });
  });

  // ---- Internal Evaluation Suite ----
  app.get('/api/evaluations', (_req, res) => {
    res.json({ evaluations: db.listEvaluations(25) });
  });

  app.post('/api/evaluations/run', async (req, res) => {
    try {
      const orchestrationConfig =
        typeof req.body?.orchestrationConfig === 'string' && req.body.orchestrationConfig.trim()
          ? req.body.orchestrationConfig.trim()
          : undefined;
      const evaluation = await runCoreEvaluationSuite(db, { orchestrationConfig });
      res.status(201).json({ evaluation });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Evaluation suite failed.' });
    }
  });

  // ---- Scheduled Tasks ----
  app.get('/api/schedules', (req, res) => {
    const projectId = req.query.projectId ? String(req.query.projectId) : undefined;
    res.json({ schedules: db.listScheduledTasks(projectId) });
  });

  app.post('/api/schedules', (req, res) => {
    const { projectId, name, prompt, cadence, cronLabel, environment, role } = req.body ?? {};
    const targetProject = projectId ? db.getProject(String(projectId)) : db.listProjects()[0];
    if (!targetProject) {
      res.status(404).json({ error: 'Project not found.' });
      return;
    }
    if (!name || typeof name !== 'string' || !prompt || typeof prompt !== 'string') {
      res.status(400).json({ error: 'Task name and prompt are required.' });
      return;
    }
    const schedule = db.createScheduledTask({
      projectId: targetProject.id,
      name,
      prompt,
      cadence,
      cronLabel,
      environment,
      role,
    });
    res.status(201).json({ schedule });
  });

  app.patch('/api/schedules/:id', (req, res) => {
    const updated = db.updateScheduledTask(req.params.id, req.body ?? {});
    if (!updated) {
      res.status(404).json({ error: 'Scheduled task not found.' });
      return;
    }
    res.json({ schedule: updated });
  });

  app.delete('/api/schedules/:id', (req, res) => {
    res.json({ ok: db.deleteScheduledTask(req.params.id) });
  });

  app.post('/api/schedules/:id/run', (req, res) => {
    const task = db.getScheduledTask(req.params.id);
    if (!task) {
      res.status(404).json({ error: 'Scheduled task not found.' });
      return;
    }
    const policy = db.getRoutingPolicy();
    const session = db.createSession({
      projectId: task.projectId,
      title: `[Scheduled] ${task.name}`,
      mode: 'autonomous',
      routingMode: policy.mode,
    });
    const updated = db.updateScheduledTask(task.id, {
      lastRunAt: new Date().toISOString(),
      lastSessionId: session.id,
    });
    void agentCore.runTurn(session.id, task.prompt, {
      mode: 'autonomous',
      role: task.role,
    });
    res.status(202).json({ ok: true, session, schedule: updated });
  });

  // ---- Persistent Manual-Test & Diagnostic Log ----
  app.get('/api/debug/logs', (req, res) => {
    const limitRaw = Number(req.query.limit ?? 250);
    const limit = Number.isFinite(limitRaw) ? Math.max(1, Math.min(limitRaw, 1000)) : 250;
    const levelParam = typeof req.query.level === 'string' ? req.query.level : 'all';
    const categoryParam = typeof req.query.category === 'string' ? req.query.category : 'all';

    const result = debugLogger.readLogs({
      limit,
      level: levelParam === 'all' ? 'all' : normalizeDebugLevel(levelParam),
      category: categoryParam === 'all' ? 'all' : normalizeDebugCategory(categoryParam),
    });
    res.json({
      entries: result.entries,
      total: result.total,
      sizeBytes: result.sizeBytes,
      relativePath: 'data/shreyx-debug.log',
    });
  });

  app.post('/api/debug/logs', (req, res) => {
    const body = (req.body ?? {}) as {
      level?: unknown;
      source?: unknown;
      category?: unknown;
      message?: unknown;
      details?: unknown;
    };
    const message = typeof body.message === 'string' ? body.message.trim() : '';
    if (!message) {
      res.status(400).json({ error: 'Log message is required.' });
      return;
    }
    const entry = debugLogger.log({
      level: normalizeDebugLevel(body.level),
      source: body.source === 'manual' ? 'manual' : normalizeDebugSource(body.source ?? 'client'),
      category: normalizeDebugCategory(body.category ?? 'client'),
      message,
      details: body.details ?? null,
    });
    res.status(201).json({ ok: true, entry });
  });

  app.delete('/api/debug/logs', (_req, res) => {
    debugLogger.clearLogs();
    debugLogger.log({
      level: 'info',
      source: 'server',
      category: 'system',
      message: 'Diagnostic log cleared by user.',
    });
    res.json({ ok: true });
  });

  // Safe API error handler so unexpected route exceptions return JSON instead of crashing the server
  app.use('/api', (err: unknown, req: express.Request, res: express.Response, _next: express.NextFunction) => {
    console.error('[ShreyX API Error]', err);
    debugLogger.log({
      level: 'error',
      source: 'server',
      category: 'api',
      message: `Unhandled API error on ${req.method} /api${req.path}: ${err instanceof Error ? err.message : String(err)}`,
      details: err instanceof Error ? { stack: err.stack?.slice(0, 1200) } : null,
    });
    if (!res.headersSent) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Internal server error.' });
    }
  });

  // ---- Frontend Serving (Vite Dev Middleware or Built Static Dist) ----
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        allowedHosts: true,
        hmr: process.env.DISABLE_HMR === 'true' ? false : undefined,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, HOST, () => {
    console.log(`ShreyX Code server running on http://${HOST}:${PORT}`);
    const providers = db.listProviders();
    debugLogger.log({
      level: 'info',
      source: 'server',
      category: 'system',
      message: `ShreyX Code server started on ${HOST}:${PORT}`,
      details: {
        providers: providers.map((p) => ({
          id: p.id,
          name: p.name,
          enabled: p.enabled,
          models: p.models.length,
        })),
      },
    });
    void freeFinder.refreshConfiguredProvidersLive();
  });
}

process.on('unhandledRejection', (reason) => {
  console.error('[ShreyX Server] Unhandled promise rejection:', reason);
});

startServer().catch((err) => {
  console.error('Failed to start ShreyX Code server:', err);
  process.exit(1);
});
