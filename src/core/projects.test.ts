import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { ShreyXDatabase } from './db';
import {
  attachSecondaryFolder,
  browseDirectory,
  createProjectWorkspace,
  enrichProject,
  getDefaultProjectsDir,
  removeOrDeleteProject,
  removeSecondaryFolder,
  setDefaultProjectsDir,
} from './projectService';
import { isProtectedSystemPath, resolveProjectPath, validateProjectEnvVars } from './sandbox';
import { discoverMultiFolderContext } from './contextEngine';
import {
  createGitWorktree,
  getGitStatus,
  listGitWorktrees,
  removeGitWorktree,
  validateGitHubCloneUrl,
} from './gitManager';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function initCommitRepo(dir: string): void {
  execFileSync('git', ['init'], { cwd: dir });
  execFileSync('git', ['config', 'user.email', 'test@shreyx.dev'], { cwd: dir });
  execFileSync('git', ['config', 'user.name', 'ShreyX Test'], { cwd: dir });
  fs.writeFileSync(path.join(dir, 'README.md'), '# Test Repo\n', 'utf8');
  execFileSync('git', ['add', '.'], { cwd: dir });
  execFileSync('git', ['commit', '-m', 'Initial commit'], { cwd: dir });
}

test('creates multiple independent projects with distinct names, folders, metadata, and refuses duplicates/overwrites', async () => {
  const tmp = makeTempDir('shreyx-proj-multi-');
  const dbPath = path.join(tmp, 'shreyx.db');
  const projectsRoot = path.join(tmp, 'workspaces');
  fs.mkdirSync(projectsRoot, { recursive: true });

  const db = new ShreyXDatabase(dbPath);
  try {
    const initialCount = db.listProjects().length;
    setDefaultProjectsDir(db, projectsRoot);
    assert.equal(getDefaultProjectsDir(db), projectsRoot);

    const shreyx = await createProjectWorkspace(db, {
      mode: 'new_folder',
      name: 'ShreyX Platform',
      folderName: 'shreyx-core',
      description: 'Main autonomous IDE',
      icon: 'rocket',
      color: '#6366f1',
      category: 'Core',
      initGit: true,
    });

    const sarathi = await createProjectWorkspace(db, {
      mode: 'new_folder',
      name: 'Sarathi',
      folderName: 'sarathi-app',
      icon: 'sparkles',
      color: '#14b8a6',
      category: 'Products',
      initGit: false,
    });

    const arjun = await createProjectWorkspace(db, {
      mode: 'new_folder',
      name: 'Arjun',
      parentDir: path.join(tmp, 'custom-dir'),
      folderName: 'arjun-engine',
      icon: 'cpu',
      color: '#f97316',
    });

    assert.equal(shreyx.name, 'ShreyX Platform');
    assert.equal(path.basename(shreyx.rootPath), 'shreyx-core');
    assert.equal(shreyx.icon, 'rocket');
    assert.equal(shreyx.category, 'Core');
    assert.ok(fs.existsSync(path.join(shreyx.rootPath, '.git')));

    assert.equal(sarathi.name, 'Sarathi');
    assert.equal(path.basename(sarathi.rootPath), 'sarathi-app');
    assert.equal(fs.existsSync(path.join(sarathi.rootPath, '.git')), true);
    assert.equal(sarathi.defaultBranch, 'main');
    assert.equal(sarathi.remoteUrl, null);

    assert.equal(arjun.rootPath, path.join(tmp, 'custom-dir', 'arjun-engine'));
    assert.equal(db.listProjects().length, initialCount + 3);

    // Duplicate project name must be rejected
    await assert.rejects(
      () =>
        createProjectWorkspace(db, {
          mode: 'new_folder',
          name: 'sarathi',
          folderName: 'sarathi-duplicate',
        }),
      /already exists/i
    );

    // Refuses to silently overwrite an existing folder on disk
    const existingDir = path.join(projectsRoot, 'existing-occupied');
    fs.mkdirSync(existingDir, { recursive: true });
    fs.writeFileSync(path.join(existingDir, 'keep.txt'), 'important data', 'utf8');

    await assert.rejects(
      () =>
        createProjectWorkspace(db, {
          mode: 'new_folder',
          name: 'Occupied Project',
          folderName: 'existing-occupied',
        }),
      /Folder already exists/i
    );
    assert.equal(fs.readFileSync(path.join(existingDir, 'keep.txt'), 'utf8'), 'important data');
  } finally {
    db.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('opens existing local folder in place without moving, copying, or mutating files', async () => {
  const tmp = makeTempDir('shreyx-proj-existing-');
  const dbPath = path.join(tmp, 'shreyx.db');
  const existingRepo = path.join(tmp, 'legacy-repo');
  fs.mkdirSync(existingRepo, { recursive: true });
  fs.writeFileSync(path.join(existingRepo, 'index.ts'), 'export const value = 42;\n', 'utf8');

  const db = new ShreyXDatabase(dbPath);
  try {
    const proj = await createProjectWorkspace(db, {
      mode: 'existing_folder',
      name: 'Legacy Display Name',
      existingPath: existingRepo,
      category: 'Imports',
    });

    assert.equal(proj.name, 'Legacy Display Name');
    assert.equal(proj.rootPath, existingRepo);
    assert.equal(fs.readFileSync(path.join(existingRepo, 'index.ts'), 'utf8'), 'export const value = 42;\n');

    // Directory browser discovers the folder cleanly
    const browse = browseDirectory(db, tmp);
    assert.ok(browse.entries.some((e) => e.path === existingRepo));

    // Registering the same folder a second time is rejected
    await assert.rejects(
      () =>
        createProjectWorkspace(db, {
          mode: 'existing_folder',
          name: 'Duplicate Path Project',
          existingPath: existingRepo,
        }),
      /already registered/i
    );
  } finally {
    db.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('non-destructively migrates legacy database containing applet project and existing sessions', () => {
  const tmp = makeTempDir('shreyx-proj-migrate-');
  const dbPath = path.join(tmp, 'legacy.db');
  const legacyDir = path.join(tmp, 'applet');
  fs.mkdirSync(legacyDir, { recursive: true });

  // Build a pre-multi-project SQLite schema with an existing `applet` project and session
  const raw = new DatabaseSync(dbPath);
  raw.exec(`
    CREATE TABLE projects (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      root_path TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      default_branch TEXT NOT NULL DEFAULT 'main',
      allow_network INTEGER NOT NULL DEFAULT 0,
      auto_approve_read_tools INTEGER NOT NULL DEFAULT 1,
      auto_approve_safe_commands INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE sessions (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      title TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'idle',
      mode TEXT NOT NULL DEFAULT 'autonomous',
      routing_mode TEXT NOT NULL DEFAULT 'best-available',
      iteration_count INTEGER NOT NULL DEFAULT 0,
      max_iterations INTEGER NOT NULL DEFAULT 12,
      token_input_total INTEGER NOT NULL DEFAULT 0,
      token_output_total INTEGER NOT NULL DEFAULT 0,
      estimated_cost_usd REAL NOT NULL DEFAULT 0,
      active_plan_json TEXT,
      verification_json TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);
  const now = new Date().toISOString();
  raw
    .prepare(
      `INSERT INTO projects (id, name, root_path, description, default_branch, allow_network, auto_approve_read_tools, auto_approve_safe_commands, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 0, 1, 0, ?, ?)`
    )
    .run('proj_legacy', 'applet', legacyDir, 'Original workspace', 'main', now, now);
  raw
    .prepare(
      `INSERT INTO sessions (id, project_id, title, status, mode, routing_mode, created_at, updated_at)
       VALUES (?, ?, ?, 'completed', 'autonomous', 'best-available', ?, ?)`
    )
    .run('sess_legacy', 'proj_legacy', 'Original user thread', now, now);
  raw.close();

  // Open with upgraded ShreyXDatabase
  const db = new ShreyXDatabase(dbPath);
  try {
    const project = db.getProject('proj_legacy');
    assert.ok(project);
    assert.equal(project.name, 'applet');
    assert.equal(project.rootPath, legacyDir);
    assert.deepEqual(project.secondaryFolders, []);
    assert.equal(project.settings.preferredModelId, null);

    const sessions = db.listSessions('proj_legacy');
    assert.equal(sessions.length, 1);
    assert.equal(sessions[0].title, 'Original user thread');
    assert.equal(sessions[0].archived, false);
    assert.equal(sessions[0].executionTarget, 'local');
  } finally {
    db.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('multi-folder sandbox accesses primary and @secondary folders while strictly blocking cross-project escapes', async () => {
  const tmp = makeTempDir('shreyx-proj-multifolder-');
  const dbPath = path.join(tmp, 'shreyx.db');
  const primaryDir = path.join(tmp, 'shreyx-main');
  const frontendDir = path.join(tmp, 'shreyx-frontend');
  const docsDir = path.join(tmp, 'shreyx-docs');
  const otherProjectDir = path.join(tmp, 'other-project');

  for (const d of [primaryDir, frontendDir, docsDir, otherProjectDir]) {
    fs.mkdirSync(d, { recursive: true });
  }
  fs.writeFileSync(path.join(primaryDir, 'AGENTS.md'), 'Primary instructions\n', 'utf8');
  fs.writeFileSync(path.join(frontendDir, 'App.tsx'), 'export const App = () => null;\n', 'utf8');
  fs.writeFileSync(path.join(docsDir, 'SHREYX.md'), 'Docs guidelines\n', 'utf8');
  fs.writeFileSync(path.join(otherProjectDir, 'secret.txt'), 'isolated project B\n', 'utf8');

  const db = new ShreyXDatabase(dbPath);
  try {
    let proj = await createProjectWorkspace(db, {
      mode: 'existing_folder',
      name: 'ShreyX Suite',
      existingPath: primaryDir,
      secondaryFolders: [{ name: 'Frontend', path: frontendDir, role: 'frontend' }],
    });

    proj = attachSecondaryFolder(db, proj.id, { name: 'Docs', path: docsDir, role: 'docs' });
    assert.equal(proj.secondaryFolders.length, 2);
    assert.equal(proj.workspaceType, 'multi_repo');

    // Primary resolution
    const p1 = resolveProjectPath(proj, 'AGENTS.md');
    assert.equal(p1.isPrimary, true);
    assert.equal(p1.absPath, path.join(primaryDir, 'AGENTS.md'));

    // Secondary @Folder resolution
    const p2 = resolveProjectPath(proj, '@Frontend/App.tsx');
    assert.equal(p2.isPrimary, false);
    assert.equal(p2.folderName, 'Frontend');
    assert.equal(p2.absPath, path.join(frontendDir, 'App.tsx'));

    // Cross-project escape MUST fail
    assert.throws(() => resolveProjectPath(proj, '../other-project/secret.txt'), /escapes/i);
    assert.throws(() => resolveProjectPath(proj, path.join(otherProjectDir, 'secret.txt')), /escapes/i);
    assert.throws(() => resolveProjectPath(proj, '@Frontend/../other-project/secret.txt'), /escapes/i);

    // Multi-folder context discovery reads instruction files from primary and attached folders
    const ctx = discoverMultiFolderContext(proj);
    assert.ok(ctx.instructionFiles.some((f) => f.file === 'AGENTS.md'));
    assert.ok(ctx.instructionFiles.some((f) => f.file === '@Docs/SHREYX.md'));

    // Detach folder cleanly
    const docsId = proj.secondaryFolders.find((f) => f.name === 'Docs')!.id;
    const afterDetach = removeSecondaryFolder(db, proj.id, docsId);
    assert.equal(afterDetach.secondaryFolders.length, 1);
  } finally {
    db.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('per-project settings persist across restarts and reject secret keys or credential tokens in envVars', async () => {
  const tmp = makeTempDir('shreyx-proj-settings-');
  const dbPath = path.join(tmp, 'shreyx.db');
  const workDir = path.join(tmp, 'proj-a');
  fs.mkdirSync(workDir, { recursive: true });

  // Secret validation unit checks
  assert.equal(validateProjectEnvVars({ NODE_ENV: 'test', PORT: '4000' }).valid, true);
  assert.equal(validateProjectEnvVars({ GROQ_API_KEY: 'anything' }).valid, false);
  assert.equal(validateProjectEnvVars({ MY_VAR: 'gsk_1234567890abcdefghij' }).valid, false);
  assert.equal(validateProjectEnvVars({ MY_VAR: 'ghp_1234567890abcdefghij' }).valid, false);
  assert.equal(validateProjectEnvVars({ MY_VAR: 'sk-1234567890abcdefghijklmnop' }).valid, false);

  let db = new ShreyXDatabase(dbPath);
  let projectId = '';
  let sessionId = '';
  try {
    const proj = await createProjectWorkspace(db, {
      mode: 'existing_folder',
      name: 'Config Project',
      existingPath: workDir,
      settings: {
        customInstructions: 'Always use strict TypeScript.',
        preferredModelId: 'groq-llama-3.3',
        buildCommand: 'npm run build',
        testCommand: 'npm test',
        envVars: { APP_STAGE: 'staging' },
      },
    });
    projectId = proj.id;

    // Secret env var during creation fails
    await assert.rejects(
      () =>
        createProjectWorkspace(db, {
          mode: 'new_folder',
          name: 'Secret Bad Project',
          parentDir: tmp,
          folderName: 'bad-secret',
          settings: { envVars: { OPENAI_API_KEY: 'sk-123456789012345678901234' } },
        }),
      /cannot be stored/i
    );

    const s1 = db.createSession({ projectId, title: 'Initial thread' });
    const s2 = db.createSession({ projectId, title: 'Archived thread' });
    sessionId = s1.id;
    db.updateSession(s1.id, { title: 'Renamed thread' });
    db.updateSession(s2.id, { archived: true });

    assert.equal(db.listSessions(projectId, { includeArchived: false }).length, 1);
    assert.equal(db.listSessions(projectId, { includeArchived: true }).length, 2);
  } finally {
    db.close();
  }

  // Simulate full application restart by reopening SQLite file
  db = new ShreyXDatabase(dbPath);
  try {
    const restored = db.getProject(projectId);
    assert.ok(restored);
    assert.equal(restored.settings.customInstructions, 'Always use strict TypeScript.');
    assert.equal(restored.settings.preferredModelId, 'groq-llama-3.3');
    assert.equal(restored.settings.buildCommand, 'npm run build');
    assert.deepEqual(restored.settings.envVars, { APP_STAGE: 'staging' });

    const restoredSession = db.getSession(sessionId);
    assert.ok(restoredSession);
    assert.equal(restoredSession.title, 'Renamed thread');
    assert.equal(restoredSession.projectId, projectId);
  } finally {
    db.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Git status, GitHub URL validation, and isolated Git worktree lifecycle protect main checkout', async () => {
  const tmp = makeTempDir('shreyx-proj-git-');
  const repoDir = path.join(tmp, 'git-app');
  fs.mkdirSync(repoDir, { recursive: true });
  initCommitRepo(repoDir);

  try {
    // GitHub clone URL validation
    assert.equal(validateGitHubCloneUrl('owner/repo').valid, true);
    assert.equal(validateGitHubCloneUrl('https://github.com/owner/repo.git').valid, true);
    assert.equal(validateGitHubCloneUrl('https://evil.example.com/owner/repo').valid, false);
    assert.equal(validateGitHubCloneUrl('file:///etc/passwd').valid, false);

    const status = await getGitStatus(repoDir);
    assert.equal(status.isGitRepo, true);
    assert.equal(status.clean, true);
    assert.ok(status.lastCommit?.subject.includes('Initial commit'));

    // Create isolated worktree
    const wt = await createGitWorktree(repoDir, 'feature-isolated');
    assert.equal(wt.ok, true);
    assert.ok(wt.path && fs.existsSync(wt.path));
    assert.ok(wt.branch?.startsWith('shreyx/feature-isolated-'));

    const worktrees = await listGitWorktrees(repoDir);
    assert.equal(worktrees.length, 2);

    // Editing a file inside the worktree does not dirty main working tree
    fs.writeFileSync(path.join(wt.path, 'worktree-only.txt'), 'isolated change\n', 'utf8');
    const mainStatus = await getGitStatus(repoDir);
    assert.equal(mainStatus.clean, true);

    // Removing dirty worktree without force is rejected
    const blockedRemove = await removeGitWorktree(repoDir, wt.path, { force: false });
    assert.equal(blockedRemove.ok, false);

    // Refuses removing primary repository
    const blockedMain = await removeGitWorktree(repoDir, repoDir, { force: true });
    assert.equal(blockedMain.ok, false);

    // Forced cleanup succeeds cleanly
    const cleanRemove = await removeGitWorktree(repoDir, wt.path, { force: true });
    assert.equal(cleanRemove.ok, true);
    assert.equal(fs.existsSync(wt.path), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('removeOrDeleteProject preserves files on remove, requires exact confirmation on delete, and blocks protected paths', async () => {
  const tmp = makeTempDir('shreyx-proj-delete-');
  const dbPath = path.join(tmp, 'shreyx.db');
  const keepDir = path.join(tmp, 'keep-me');
  const deleteDir = path.join(tmp, 'delete-me');
  fs.mkdirSync(keepDir, { recursive: true });
  fs.mkdirSync(deleteDir, { recursive: true });
  fs.writeFileSync(path.join(keepDir, 'notes.md'), 'do not delete\n', 'utf8');
  fs.writeFileSync(path.join(deleteDir, 'temp.md'), 'can delete\n', 'utf8');

  const db = new ShreyXDatabase(dbPath);
  try {
    const keepProj = await createProjectWorkspace(db, {
      mode: 'existing_folder',
      name: 'Keep Files Project',
      existingPath: keepDir,
    });
    const delProj = await createProjectWorkspace(db, {
      mode: 'existing_folder',
      name: 'Disposable Project',
      existingPath: deleteDir,
    });

    // Enriched project returns live existence & counts
    const enriched = await enrichProject(db, keepProj);
    assert.equal(enriched.exists, true);
    assert.equal(enriched.sessionCount, 0);

    // Remove from ShreyX only -> files MUST remain on disk
    const resRemove = removeOrDeleteProject(db, keepProj.id, { deleteFiles: false });
    assert.equal(resRemove.deletedFiles, false);
    assert.equal(db.getProject(keepProj.id), null);
    assert.equal(fs.existsSync(path.join(keepDir, 'notes.md')), true);

    // Delete files with wrong confirmation name -> rejected
    assert.throws(
      () => removeOrDeleteProject(db, delProj.id, { deleteFiles: true, confirmName: 'wrong name' }),
      /exact project name/i
    );
    assert.equal(fs.existsSync(deleteDir), true);

    // Delete files with exact confirmation name -> removes project and folder
    const resDelete = removeOrDeleteProject(db, delProj.id, {
      deleteFiles: true,
      confirmName: 'Disposable Project',
    });
    assert.equal(resDelete.deletedFiles, true);
    assert.equal(db.getProject(delProj.id), null);
    assert.equal(fs.existsSync(deleteDir), false);

    // Protected path safety guard checks
    assert.equal(isProtectedSystemPath('/'), true);
    assert.equal(isProtectedSystemPath(os.homedir()), true);
    assert.equal(isProtectedSystemPath(process.cwd()), true);
    assert.equal(isProtectedSystemPath(path.dirname(process.cwd())), true);
  } finally {
    db.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
