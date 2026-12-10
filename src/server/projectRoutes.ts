import type { Express } from 'express';
import type { ShreyXDatabase } from '../core/db';
import type { AuthService } from '../core/auth/authService';
import type { DeviceGitHubService } from '../core/github/githubService';
import { resolveRequestAuth } from './authMiddleware';
import {
  attachSecondaryFolder,
  browseDirectory,
  createProjectWorkspace,
  enrichProject,
  getDefaultProjectsDir,
  removeOrDeleteProject,
  removeSecondaryFolder,
  setDefaultProjectsDir,
  validateProjectName,
  type CreateProjectInput,
} from '../core/projectService';
import { validateProjectEnvVars } from '../core/sandbox';
import {
  compareGitBranches,
  createAgentWorkingBranch,
  createGitBranch,
  createGitCheckpoint,
  createGitWorktree,
  createLocalGitCommit,
  ensureLocalGitRepository,
  getGitDiff,
  getGitLog,
  getGitStatus,
  listGitBranches,
  listGitWorktrees,
  removeGitWorktree,
  revertGitFile,
  stageGitFiles,
  switchGitBranch,
  unstageGitFiles,
} from '../core/gitManager';
import {
  createLocalSnapshot,
  listLocalSnapshots,
  restoreLocalSnapshot,
} from '../core/snapshotManager';
import { discoverMultiFolderContext } from '../core/contextEngine';

export interface ProjectRouteDeps {
  db: ShreyXDatabase;
  authService: AuthService;
  githubService: DeviceGitHubService;
}

export function registerProjectRoutes(app: Express, deps: ProjectRouteDeps): void {
  const { db, authService, githubService } = deps;

  // ---- Filesystem Directory Browser & Default Projects Root ----
  app.get('/api/fs/browse', (req, res) => {
    try {
      const requested = typeof req.query.path === 'string' ? req.query.path : undefined;
      const result = browseDirectory(db, requested);
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to browse directory.' });
    }
  });

  app.get('/api/settings/projects-dir', (_req, res) => {
    res.json({ defaultProjectsDir: getDefaultProjectsDir(db) });
  });

  app.patch('/api/settings/projects-dir', (req, res) => {
    try {
      const rawPath = String(req.body?.defaultProjectsDir ?? '').trim();
      const updated = setDefaultProjectsDir(db, rawPath);
      res.json({ defaultProjectsDir: updated });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid default projects directory.' });
    }
  });

  // ---- Multi-Project CRUD ----
  app.get('/api/projects', async (_req, res) => {
    try {
      const rawProjects = db.listProjects();
      const projects = await Promise.all(rawProjects.map((p) => enrichProject(db, p)));
      res.json({
        projects,
        defaultProjectsDir: getDefaultProjectsDir(db),
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Unable to load projects.' });
    }
  });

  app.get('/api/projects/:id', async (req, res) => {
    const project = db.getProject(req.params.id);
    if (!project) {
      res.status(404).json({ error: 'Project not found.' });
      return;
    }
    const [enriched, context] = await Promise.all([
      enrichProject(db, project),
      Promise.resolve(discoverMultiFolderContext(project)),
    ]);
    res.json({
      project: enriched,
      detectedInstructionFiles: context.instructionFiles.map((f) => f.file),
    });
  });

  app.post('/api/projects', async (req, res) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      // Support both new 3-mode creation payload and legacy { name, rootPath } payload
      const inferredMode: CreateProjectInput['mode'] =
        body.mode === 'new_folder' || body.mode === 'existing_folder' || body.mode === 'clone_github'
          ? body.mode
          : 'existing_folder';

      const existingPath =
        typeof body.existingPath === 'string' && body.existingPath.trim()
          ? body.existingPath
          : typeof body.rootPath === 'string'
            ? body.rootPath
            : undefined;

      let githubToken: string | null = null;
      if (inferredMode === 'clone_github') {
        const current = resolveRequestAuth(authService, req, res);
        try {
          const activeGh = await githubService.getActiveToken(current?.account.id ?? null);
          githubToken = activeGh?.token ?? null;
        } catch {
          // Public GitHub repos can still be cloned without a token
          githubToken = null;
        }
      }

      const created = await createProjectWorkspace(
        db,
        {
          mode: inferredMode,
          name: String(body.name ?? ''),
          description: typeof body.description === 'string' ? body.description : '',
          icon: typeof body.icon === 'string' ? (body.icon as CreateProjectInput['icon']) : 'folder',
          color: typeof body.color === 'string' ? body.color : '#6366f1',
          category: typeof body.category === 'string' ? body.category : '',
          parentDir: typeof body.parentDir === 'string' ? body.parentDir : undefined,
          folderName: typeof body.folderName === 'string' ? body.folderName : undefined,
          initGit: true,
          existingPath,
          repoUrl: typeof body.repoUrl === 'string' ? body.repoUrl : undefined,
          cloneParentDir: typeof body.cloneParentDir === 'string' ? body.cloneParentDir : undefined,
          cloneFolderName: typeof body.cloneFolderName === 'string' ? body.cloneFolderName : undefined,
          secondaryFolders: Array.isArray(body.secondaryFolders)
            ? (body.secondaryFolders as CreateProjectInput['secondaryFolders'])
            : undefined,
          settings: body.settings && typeof body.settings === 'object' ? (body.settings as CreateProjectInput['settings']) : undefined,
          allowNetwork: Boolean(body.allowNetwork),
          autoApproveSafeCommands: body.autoApproveSafeCommands !== false,
        },
        { githubToken }
      );

      const enriched = await enrichProject(db, created);
      res.status(201).json({ project: enriched });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to create project.' });
    }
  });

  app.patch('/api/projects/:id', async (req, res) => {
    try {
      const existing = db.getProject(req.params.id);
      if (!existing) {
        res.status(404).json({ error: 'Project not found.' });
        return;
      }

      const body = (req.body ?? {}) as Record<string, unknown>;
      const patch: Parameters<ShreyXDatabase['updateProject']>[1] = {};

      if (typeof body.name === 'string') {
        patch.name = validateProjectName(body.name, db.listProjects(), existing.id);
      }
      if (typeof body.description === 'string') patch.description = body.description;
      if (typeof body.defaultBranch === 'string') patch.defaultBranch = body.defaultBranch;
      if (typeof body.allowNetwork === 'boolean') patch.allowNetwork = body.allowNetwork;
      if (typeof body.autoApproveReadTools === 'boolean') patch.autoApproveReadTools = body.autoApproveReadTools;
      if (typeof body.autoApproveSafeCommands === 'boolean') patch.autoApproveSafeCommands = body.autoApproveSafeCommands;
      if (typeof body.icon === 'string') patch.icon = body.icon as typeof existing.icon;
      if (typeof body.color === 'string') patch.color = body.color;
      if (typeof body.category === 'string') patch.category = body.category;
      if (typeof body.pinned === 'boolean') patch.pinned = body.pinned;
      if (typeof body.favorite === 'boolean') patch.favorite = body.favorite;

      if (body.settings && typeof body.settings === 'object') {
        const rawSettings = body.settings as Record<string, unknown>;
        if (rawSettings.envVars && typeof rawSettings.envVars === 'object') {
          const check = validateProjectEnvVars(rawSettings.envVars as Record<string, unknown>);
          if (!check.valid) {
            res.status(400).json({ error: check.error });
            return;
          }
          rawSettings.envVars = check.sanitized;
        }
        patch.settings = rawSettings as Partial<typeof existing.settings>;
      }

      const updated = db.updateProject(existing.id, patch);
      if (!updated) {
        res.status(404).json({ error: 'Project not found.' });
        return;
      }
      const enriched = await enrichProject(db, updated);
      res.json({ project: enriched });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to update project.' });
    }
  });

  app.post('/api/projects/:id/open', async (req, res) => {
    const touched = db.touchProjectOpened(req.params.id);
    if (!touched) {
      res.status(404).json({ error: 'Project not found.' });
      return;
    }
    const enriched = await enrichProject(db, touched);
    res.json({ project: enriched });
  });

  app.patch('/api/projects/:id/policy', async (req, res) => {
    const updated = db.updateProjectPolicy(req.params.id, req.body ?? {});
    if (!updated) {
      res.status(404).json({ error: 'Project not found.' });
      return;
    }
    db.logAudit({
      projectId: updated.id,
      sessionId: null,
      category: 'sandbox',
      action: 'update_project_security_policy',
      outcome: 'success',
      details: {
        allowNetwork: updated.allowNetwork,
        autoApproveReadTools: updated.autoApproveReadTools,
        autoApproveSafeCommands: updated.autoApproveSafeCommands,
      },
    });
    const enriched = await enrichProject(db, updated);
    res.json({ project: enriched });
  });

  app.delete('/api/projects/:id', (req, res) => {
    try {
      const deleteFiles = req.body?.deleteFiles === true || req.query.deleteFiles === 'true';
      const confirmName =
        typeof req.body?.confirmName === 'string'
          ? req.body.confirmName
          : typeof req.query.confirmName === 'string'
            ? req.query.confirmName
            : undefined;
      const result = removeOrDeleteProject(db, req.params.id, { deleteFiles, confirmName });
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to remove project.' });
    }
  });

  // ---- Multi-Folder Attachment ----
  app.post('/api/projects/:id/folders', async (req, res) => {
    try {
      const folderPath = String(req.body?.path ?? '').trim();
      const name = typeof req.body?.name === 'string' ? req.body.name.trim() : undefined;
      const role = typeof req.body?.role === 'string' ? req.body.role.trim() : undefined;
      const updated = attachSecondaryFolder(db, req.params.id, { path: folderPath, name, role });
      const enriched = await enrichProject(db, updated);
      res.status(201).json({ project: enriched });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to attach folder.' });
    }
  });

  app.delete('/api/projects/:id/folders/:folderId', async (req, res) => {
    try {
      const updated = removeSecondaryFolder(db, req.params.id, req.params.folderId);
      const enriched = await enrichProject(db, updated);
      res.json({ project: enriched });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to detach folder.' });
    }
  });

  // ---- Local-First Project Git, Branches, Snapshots & Worktrees ----
  app.get('/api/projects/:id/git', async (req, res) => {
    const project = db.getProject(req.params.id);
    if (!project) {
      res.status(404).json({ error: 'Project not found.' });
      return;
    }
    const [status, diff, log, branches, worktrees, secondaryGit] = await Promise.all([
      getGitStatus(project.rootPath),
      getGitDiff(project.rootPath),
      getGitLog(project.rootPath, 20),
      listGitBranches(project.rootPath),
      listGitWorktrees(project.rootPath),
      Promise.all(
        project.secondaryFolders.map(async (f) => ({
          folderId: f.id,
          name: f.name,
          path: f.path,
          git: await getGitStatus(f.path),
        }))
      ),
    ]);
    const checkpoints = listLocalSnapshots(project.id);
    res.json({ status, diff, log, branches, checkpoints, worktrees, secondaryGit });
  });

  app.post('/api/projects/:id/git/init', async (req, res) => {
    const project = db.getProject(req.params.id);
    if (!project) {
      res.status(404).json({ error: 'Project not found.' });
      return;
    }
    try {
      const result = await ensureLocalGitRepository(project.rootPath);
      const enriched = await enrichProject(db, project);
      res.json({ ok: true, initialized: result.initializedNow, message: result.message, project: enriched });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to initialize Git repository.' });
    }
  });

  app.post('/api/projects/:id/git/stage', async (req, res) => {
    const project = db.getProject(req.params.id);
    if (!project) {
      res.status(404).json({ error: 'Project not found.' });
      return;
    }
    const paths = Array.isArray(req.body?.paths)
      ? req.body.paths.filter((p: unknown): p is string => typeof p === 'string' && p.trim().length > 0)
      : undefined;
    const result = await stageGitFiles(project.rootPath, paths);
    if (!result.ok) {
      res.status(400).json({ error: result.message });
      return;
    }
    const [status, diff] = await Promise.all([getGitStatus(project.rootPath), getGitDiff(project.rootPath)]);
    res.json({ ok: true, message: result.message, status, diff });
  });

  app.post('/api/projects/:id/git/unstage', async (req, res) => {
    const project = db.getProject(req.params.id);
    if (!project) {
      res.status(404).json({ error: 'Project not found.' });
      return;
    }
    const paths = Array.isArray(req.body?.paths)
      ? req.body.paths.filter((p: unknown): p is string => typeof p === 'string' && p.trim().length > 0)
      : undefined;
    const result = await unstageGitFiles(project.rootPath, paths);
    if (!result.ok) {
      res.status(400).json({ error: result.message });
      return;
    }
    const [status, diff] = await Promise.all([getGitStatus(project.rootPath), getGitDiff(project.rootPath)]);
    res.json({ ok: true, message: result.message, status, diff });
  });

  app.post('/api/projects/:id/git/commit', async (req, res) => {
    const project = db.getProject(req.params.id);
    if (!project) {
      res.status(404).json({ error: 'Project not found.' });
      return;
    }
    const result = await createLocalGitCommit(project.rootPath, String(req.body?.message ?? ''), {
      stageAll: Boolean(req.body?.stageAll),
      authorName: typeof req.body?.authorName === 'string' ? req.body.authorName : undefined,
      authorEmail: typeof req.body?.authorEmail === 'string' ? req.body.authorEmail : undefined,
      saveRepoLocalIdentity: Boolean(req.body?.saveRepoLocalIdentity),
    });
    db.logAudit({
      projectId: project.id,
      sessionId: null,
      category: 'git',
      action: 'local_commit',
      outcome: result.ok ? 'success' : 'error',
      details: { hash: result.commitHash ?? null, needsIdentity: Boolean(result.needsIdentity), message: result.message },
    });
    if (!result.ok) {
      res.status(result.needsIdentity ? 422 : 400).json({
        error: result.message,
        needsIdentity: Boolean(result.needsIdentity),
      });
      return;
    }
    const [status, diff, log, branches] = await Promise.all([
      getGitStatus(project.rootPath),
      getGitDiff(project.rootPath),
      getGitLog(project.rootPath, 20),
      listGitBranches(project.rootPath),
    ]);
    res.status(201).json({ ...result, status, diff, log, branches });
  });

  app.get('/api/projects/:id/git/branches', async (req, res) => {
    const project = db.getProject(req.params.id);
    if (!project) {
      res.status(404).json({ error: 'Project not found.' });
      return;
    }
    const branches = await listGitBranches(project.rootPath);
    res.json({ branches });
  });

  app.post('/api/projects/:id/git/branches', async (req, res) => {
    const project = db.getProject(req.params.id);
    if (!project) {
      res.status(404).json({ error: 'Project not found.' });
      return;
    }
    const agentBranch = Boolean(req.body?.agentBranch);
    const result = agentBranch
      ? await createAgentWorkingBranch(project.rootPath, String(req.body?.taskSlug ?? req.body?.name ?? 'task'))
      : await createGitBranch(project.rootPath, String(req.body?.name ?? ''), {
          checkout: req.body?.checkout !== false,
        });
    if (!result.ok) {
      res.status(400).json({ error: result.message });
      return;
    }
    db.logAudit({
      projectId: project.id,
      sessionId: null,
      category: 'git',
      action: agentBranch ? 'create_agent_branch' : 'create_branch',
      outcome: 'success',
      details: { branch: result.branch },
    });
    const [status, branches] = await Promise.all([
      getGitStatus(project.rootPath),
      listGitBranches(project.rootPath),
    ]);
    res.status(201).json({ ...result, status, branches });
  });

  app.post('/api/projects/:id/git/checkout', async (req, res) => {
    const project = db.getProject(req.params.id);
    if (!project) {
      res.status(404).json({ error: 'Project not found.' });
      return;
    }
    const branch = String(req.body?.branch ?? '').trim();
    const result = await switchGitBranch(project.rootPath, branch);
    if (!result.ok) {
      res.status(400).json({ error: result.message });
      return;
    }
    db.logAudit({
      projectId: project.id,
      sessionId: null,
      category: 'git',
      action: 'switch_branch',
      outcome: 'success',
      details: { branch: result.branch },
    });
    const [status, diff, log, branches] = await Promise.all([
      getGitStatus(project.rootPath),
      getGitDiff(project.rootPath),
      getGitLog(project.rootPath, 20),
      listGitBranches(project.rootPath),
    ]);
    res.json({ ...result, status, diff, log, branches });
  });

  app.get('/api/projects/:id/git/compare', async (req, res) => {
    const project = db.getProject(req.params.id);
    if (!project) {
      res.status(404).json({ error: 'Project not found.' });
      return;
    }
    const base = String(req.query.base ?? '').trim();
    const target = String(req.query.target ?? '').trim();
    if (!base || !target) {
      res.status(400).json({ error: 'Both base and target branch names are required.' });
      return;
    }
    const comparison = await compareGitBranches(project.rootPath, base, target);
    if (!comparison.ok) {
      res.status(400).json({ error: comparison.error || 'Unable to compare branches.' });
      return;
    }
    res.json(comparison);
  });

  app.post('/api/projects/:id/git/revert', async (req, res) => {
    const project = db.getProject(req.params.id);
    if (!project) {
      res.status(404).json({ error: 'Project not found.' });
      return;
    }
    const relPath = String(req.body?.path ?? '').trim();
    if (!relPath) {
      res.status(400).json({ error: 'Relative file path is required.' });
      return;
    }
    // Create an automatic local recovery snapshot before reverting tracked edits
    let backupSnapshotId: string | null = null;
    try {
      const statusBefore = await getGitStatus(project.rootPath);
      const snap = createLocalSnapshot({
        projectId: project.id,
        rootPath: project.rootPath,
        label: `Pre-revert backup (${relPath})`,
        gitBranch: statusBefore.branch,
        gitRef: statusBefore.lastCommit?.hash ?? null,
        kind: 'auto_safety',
      });
      backupSnapshotId = snap.id;
    } catch {
      // Proceed only if revertGitFile itself succeeds cleanly
    }

    const result = await revertGitFile(project.rootPath, relPath);
    if (!result.ok) {
      res.status(400).json({ error: result.message });
      return;
    }
    db.logAudit({
      projectId: project.id,
      sessionId: null,
      category: 'git',
      action: 'revert_file',
      outcome: 'success',
      details: { path: relPath, backupSnapshotId },
    });
    const [status, diff] = await Promise.all([getGitStatus(project.rootPath), getGitDiff(project.rootPath)]);
    const checkpoints = listLocalSnapshots(project.id);
    res.json({ ok: true, message: result.message, backupSnapshotId, status, diff, checkpoints });
  });

  app.get('/api/projects/:id/git/checkpoints', (req, res) => {
    const project = db.getProject(req.params.id);
    if (!project) {
      res.status(404).json({ error: 'Project not found.' });
      return;
    }
    res.json({ checkpoints: listLocalSnapshots(project.id) });
  });

  app.post('/api/projects/:id/git/checkpoints', async (req, res) => {
    const project = db.getProject(req.params.id);
    if (!project) {
      res.status(404).json({ error: 'Project not found.' });
      return;
    }
    try {
      const label = String(req.body?.label ?? 'manual-checkpoint').trim() || 'manual-checkpoint';
      const status = await getGitStatus(project.rootPath);
      const gitCheckpoint = await createGitCheckpoint(project.rootPath, label);
      const snapshot = createLocalSnapshot({
        projectId: project.id,
        rootPath: project.rootPath,
        label,
        gitBranch: status.branch,
        gitRef: gitCheckpoint.ref || status.lastCommit?.hash || null,
        kind: 'checkpoint',
      });
      db.logAudit({
        projectId: project.id,
        sessionId: null,
        category: 'git',
        action: 'create_local_checkpoint',
        outcome: 'success',
        details: { snapshotId: snapshot.id, gitRef: gitCheckpoint.ref || null, label },
      });
      const checkpoints = listLocalSnapshots(project.id);
      res.status(201).json({
        ok: true,
        snapshot,
        gitCheckpoint,
        checkpoints,
        message: gitCheckpoint.ok
          ? `Checkpoint "${snapshot.label}" saved (${snapshot.fileCount} files + Git ref ${gitCheckpoint.ref.slice(0, 8)}).`
          : `Local snapshot "${snapshot.label}" saved (${snapshot.fileCount} files).`,
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to create local checkpoint.' });
    }
  });

  app.post('/api/projects/:id/git/checkpoints/:snapshotId/restore', async (req, res) => {
    const project = db.getProject(req.params.id);
    if (!project) {
      res.status(404).json({ error: 'Project not found.' });
      return;
    }
    try {
      const result = restoreLocalSnapshot({
        projectId: project.id,
        rootPath: project.rootPath,
        snapshotId: req.params.snapshotId,
      });
      db.logAudit({
        projectId: project.id,
        sessionId: null,
        category: 'git',
        action: 'restore_local_checkpoint',
        outcome: 'success',
        details: {
          snapshotId: req.params.snapshotId,
          restoredFiles: result.restoredFiles,
          safetySnapshotId: result.safetySnapshotId,
        },
      });
      const [status, diff] = await Promise.all([getGitStatus(project.rootPath), getGitDiff(project.rootPath)]);
      const checkpoints = listLocalSnapshots(project.id);
      res.json({ ...result, status, diff, checkpoints });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to restore local checkpoint.' });
    }
  });

  app.post('/api/projects/:id/worktrees', async (req, res) => {
    const project = db.getProject(req.params.id);
    if (!project) {
      res.status(404).json({ error: 'Project not found.' });
      return;
    }
    const branchSlug = String(req.body?.branchSlug ?? 'task').trim();
    const created = await createGitWorktree(project.rootPath, branchSlug);
    if (!created.ok) {
      res.status(400).json({ error: created.error || 'Unable to create Git worktree.' });
      return;
    }
    const worktrees = await listGitWorktrees(project.rootPath);
    res.status(201).json({ ...created, worktrees });
  });

  app.delete('/api/projects/:id/worktrees', async (req, res) => {
    const project = db.getProject(req.params.id);
    if (!project) {
      res.status(404).json({ error: 'Project not found.' });
      return;
    }
    const worktreePath = String(req.body?.worktreePath ?? '').trim();
    const force = Boolean(req.body?.force);
    if (!worktreePath) {
      res.status(400).json({ error: 'worktreePath is required.' });
      return;
    }
    const result = await removeGitWorktree(project.rootPath, worktreePath, { force });
    if (!result.ok) {
      res.status(400).json({ error: result.message });
      return;
    }
    const worktrees = await listGitWorktrees(project.rootPath);
    res.json({ ...result, worktrees });
  });
}
