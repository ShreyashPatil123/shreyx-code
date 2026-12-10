import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { ShreyXDatabase } from './db';
import { createProjectWorkspace } from './projectService';
import {
  compareGitBranches,
  createAgentWorkingBranch,
  createGitBranch,
  createGitCheckpoint,
  createLocalGitCommit,
  ensureLocalGitRepository,
  getGitDiff,
  getGitLog,
  getGitStatus,
  listGitBranches,
  revertGitFile,
  stageGitFiles,
  switchGitBranch,
  unstageGitFiles,
  validateGitBranchName,
} from './gitManager';
import {
  createLocalSnapshot,
  listLocalSnapshots,
  restoreLocalSnapshot,
} from './snapshotManager';
import { ToolEngine } from './toolEngine';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function readGlobalGitConfigValue(key: string): string {
  try {
    return execFileSync('git', ['config', '--global', '--get', key], { encoding: 'utf8' }).trim();
  } catch {
    return '';
  }
}

test('ensureLocalGitRepository preserves existing Git repo branch, remotes, config, and dirty files untouched', async () => {
  const tmp = makeTempDir('shreyx-preserve-git-');
  const repoDir = path.join(tmp, 'existing-repo');
  fs.mkdirSync(repoDir, { recursive: true });

  try {
    execFileSync('git', ['init', '-b', 'develop'], { cwd: repoDir });
    execFileSync('git', ['config', '--local', 'user.name', 'Existing Owner'], { cwd: repoDir });
    execFileSync('git', ['config', '--local', 'user.email', 'owner@existing.dev'], { cwd: repoDir });
    execFileSync('git', ['remote', 'add', 'origin', 'https://example.org/team/repo.git'], { cwd: repoDir });
    fs.writeFileSync(path.join(repoDir, 'app.ts'), 'export const v = 1;\n', 'utf8');
    execFileSync('git', ['add', 'app.ts'], { cwd: repoDir });
    execFileSync('git', ['commit', '-m', 'Initial develop commit'], { cwd: repoDir });
    // Leave an uncommitted edit & untracked file to prove working directory safety
    fs.writeFileSync(path.join(repoDir, 'app.ts'), 'export const v = 2;\n', 'utf8');
    fs.writeFileSync(path.join(repoDir, 'notes.txt'), 'unsaved user draft\n', 'utf8');

    const ensured = await ensureLocalGitRepository(repoDir);
    assert.equal(ensured.initializedNow, false);
    assert.equal(ensured.git.isGitRepo, true);
    assert.equal(ensured.git.branch, 'develop');
    assert.equal(ensured.git.remoteOrigin, 'https://example.org/team/repo.git');
    assert.equal(ensured.git.clean, false);
    assert.ok(ensured.git.modified.includes('app.ts'));
    assert.ok(ensured.git.untracked.includes('notes.txt'));
    assert.equal(fs.readFileSync(path.join(repoDir, 'app.ts'), 'utf8'), 'export const v = 2;\n');
    assert.equal(fs.readFileSync(path.join(repoDir, 'notes.txt'), 'utf8'), 'unsaved user draft\n');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('branch validation rejects flag injection, path traversal, and invalid Git ref names', () => {
  assert.equal(validateGitBranchName('feature/local-git').valid, true);
  assert.equal(validateGitBranchName('shreyx/fix-tests-123').valid, true);
  assert.equal(validateGitBranchName('--exec=evil').valid, false);
  assert.equal(validateGitBranchName('feat..main').valid, false);
  assert.equal(validateGitBranchName('bad space').valid, false);
  assert.equal(validateGitBranchName('bad.lock').valid, false);
  assert.equal(validateGitBranchName('').valid, false);
});

test('local commits never modify global Git config and refuse missing identity without impersonating a user', async () => {
  const tmp = makeTempDir('shreyx-identity-');
  const repoDir = path.join(tmp, 'no-identity-repo');
  fs.mkdirSync(repoDir, { recursive: true });

  const globalNameBefore = readGlobalGitConfigValue('user.name');
  const globalEmailBefore = readGlobalGitConfigValue('user.email');

  try {
    await ensureLocalGitRepository(repoDir);
    fs.writeFileSync(path.join(repoDir, 'hello.txt'), 'hello local git\n', 'utf8');

    // If global identity happens to be unset in CI/container, commit without author must return needsIdentity: true
    const status = await getGitStatus(repoDir);
    if (!status.hasCommitIdentity) {
      const refused = await createLocalGitCommit(repoDir, 'Should require explicit identity', {
        stageAll: true,
      });
      assert.equal(refused.ok, false);
      assert.equal(refused.needsIdentity, true);
    }

    // Committing with explicit ephemeral author succeeds WITHOUT writing to global config
    const committed = await createLocalGitCommit(repoDir, 'Initial commit with explicit author', {
      stageAll: true,
      authorName: 'Local Tester',
      authorEmail: 'tester@local.test',
      saveRepoLocalIdentity: false,
    });
    assert.equal(committed.ok, true);
    assert.ok(committed.commitHash && committed.commitHash.length >= 7);

    // Verify global Git config was completely untouched
    assert.equal(readGlobalGitConfigValue('user.name'), globalNameBefore);
    assert.equal(readGlobalGitConfigValue('user.email'), globalEmailBefore);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('FINAL ACCEPTANCE TEST: Test Project in non-Git directory auto-initializes local Git, runs agent tools, tests, diffs, checkpoints, restore, commit, and branch compare without GitHub', async () => {
  const tmp = makeTempDir('shreyx-final-acceptance-');
  const dbPath = path.join(tmp, 'shreyx.db');
  const projectsParent = path.join(tmp, 'arbitrary-projects');
  const snapshotBase = path.join(tmp, 'snapshots');
  fs.mkdirSync(projectsParent, { recursive: true });

  const db = new ShreyXDatabase(dbPath);
  const toolEngine = new ToolEngine();

  try {
    // 1. Create a brand-new local project named "Test Project" in an arbitrary directory with NO Git repo and NO GitHub token
    const project = await createProjectWorkspace(db, {
      mode: 'new_folder',
      name: 'Test Project',
      parentDir: projectsParent,
      folderName: 'test-project',
      description: 'Autonomous local-first acceptance verification project',
      autoApproveSafeCommands: true,
    });

    assert.equal(project.name, 'Test Project');
    assert.equal(project.remoteUrl, null);
    assert.equal(project.defaultBranch, 'main');
    assert.equal(fs.existsSync(path.join(project.rootPath, '.git')), true);

    // 2. Confirm local Git initialized automatically on `main` with NO remotes and NO GitHub dependency
    const initialGit = await getGitStatus(project.rootPath);
    assert.equal(initialGit.isGitRepo, true);
    assert.equal(initialGit.branch, 'main');
    assert.equal(initialGit.remoteOrigin, null);
    assert.deepEqual(initialGit.remotes, []);
    assert.equal(initialGit.clean, true);

    const session = db.createSession({
      projectId: project.id,
      title: 'Acceptance verification session',
      mode: 'autonomous',
    });

    const ctx = {
      project,
      sessionId: session.id,
      agentRole: 'developer' as const,
      bypassApproval: false,
    };

    // 3. Coding agent inspects directory, writes source code + automated test file
    const listRes = await toolEngine.execute('list_files', { directory: '.' }, ctx);
    assert.equal(listRes.ok, true);

    const writeSrc = await toolEngine.execute(
      'write_file',
      {
        path: 'src/math.mjs',
        content: 'export function add(a, b) {\n  return a + b;\n}\n\nexport function multiply(a, b) {\n  return a * b;\n}\n',
      },
      ctx
    );
    assert.equal(writeSrc.ok, true);

    const writeTest = await toolEngine.execute(
      'write_file',
      {
        path: 'src/math.test.mjs',
        content:
          "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { add, multiply } from './math.mjs';\n\ntest('add and multiply', () => {\n  assert.equal(add(2, 3), 5);\n  assert.equal(multiply(4, 5), 20);\n});\n",
      },
      ctx
    );
    assert.equal(writeTest.ok, true);

    // 4. Execute terminal command via ToolEngine to run the test suite
    const testRun = await toolEngine.execute(
      'run_command',
      { command: 'node --test src/math.test.mjs' },
      { ...ctx, bypassApproval: true }
    );
    assert.equal(testRun.ok, true);
    assert.match(testRun.output, /pass 1/i);

    // 5. Inspect file changes & full unified diff (even for untracked new files before any commit!)
    const statusAfterCreate = await getGitStatus(project.rootPath);
    assert.equal(statusAfterCreate.clean, false);
    assert.ok(statusAfterCreate.untracked.includes('src/math.mjs'));
    assert.ok(statusAfterCreate.untracked.includes('src/math.test.mjs'));

    const diffAfterCreate = await getGitDiff(project.rootPath);
    assert.match(diffAfterCreate, /src\/math\.mjs/);
    assert.match(diffAfterCreate, /\+export function add\(a, b\)/);

    // 6. Create a local recoverable checkpoint BEFORE any Git commit exists (must succeed cleanly!)
    const cp1 = createLocalSnapshot({
      projectId: project.id,
      rootPath: project.rootPath,
      label: 'Initial passing implementation',
      gitBranch: statusAfterCreate.branch,
      gitRef: null,
      kind: 'checkpoint',
      snapshotsBaseDir: snapshotBase,
    });
    assert.equal(cp1.fileCount, 2);
    const listedSnapshots = listLocalSnapshots(project.id, snapshotBase);
    assert.equal(listedSnapshots.length, 1);

    // 7. Modify a file via agent edit_file, then restore checkpoint and confirm recovery + automatic pre-restore backup
    const editRes = await toolEngine.execute(
      'edit_file',
      {
        path: 'src/math.mjs',
        oldText: 'return a + b;',
        newText: 'return a + b + 999;',
      },
      ctx
    );
    assert.equal(editRes.ok, true);
    assert.match(fs.readFileSync(path.join(project.rootPath, 'src/math.mjs'), 'utf8'), /999/);

    const restored = restoreLocalSnapshot({
      projectId: project.id,
      rootPath: project.rootPath,
      snapshotId: cp1.id,
      snapshotsBaseDir: snapshotBase,
    });
    assert.equal(restored.ok, true);
    assert.ok(restored.safetySnapshotId.startsWith('snap_'));
    assert.doesNotMatch(fs.readFileSync(path.join(project.rootPath, 'src/math.mjs'), 'utf8'), /999/);
    assert.equal(listLocalSnapshots(project.id, snapshotBase).length, 2);

    // 8. Stage, unstage, re-stage, and create a local commit (no remote, no GitHub)
    const stageOne = await stageGitFiles(project.rootPath, ['src/math.mjs']);
    assert.equal(stageOne.ok, true);
    let st = await getGitStatus(project.rootPath);
    assert.ok(st.staged.includes('src/math.mjs'));

    const unstageOne = await unstageGitFiles(project.rootPath, ['src/math.mjs']);
    assert.equal(unstageOne.ok, true);
    st = await getGitStatus(project.rootPath);
    assert.equal(st.staged.includes('src/math.mjs'), false);

    const commit1 = await createLocalGitCommit(
      project.rootPath,
      'feat: initial math module and passing unit tests',
      {
        stageAll: true,
        authorName: 'Acceptance User',
        authorEmail: 'acceptance@local.test',
        saveRepoLocalIdentity: true,
      }
    );
    assert.equal(commit1.ok, true);

    const logAfterCommit1 = await getGitLog(project.rootPath, 10);
    assert.equal(logAfterCommit1.length, 1);
    assert.equal(logAfterCommit1[0].subject, 'feat: initial math module and passing unit tests');

    // 9. Create an isolated agent working branch, edit, create Git checkpoint, commit, and compare branches
    const agentBranchRes = await createAgentWorkingBranch(project.rootPath, 'add-subtract');
    assert.equal(agentBranchRes.ok, true);
    assert.ok(agentBranchRes.branch?.startsWith('shreyx/add-subtract-'));

    const branches = await listGitBranches(project.rootPath);
    assert.ok(branches.some((b) => b.name === 'main'));
    assert.ok(branches.some((b) => b.name === agentBranchRes.branch && b.current && b.isAgentBranch));

    const writeSub = await toolEngine.execute(
      'edit_file',
      {
        path: 'src/math.mjs',
        oldText: 'export function multiply(a, b) {\n  return a * b;\n}\n',
        newText:
          'export function multiply(a, b) {\n  return a * b;\n}\n\nexport function subtract(a, b) {\n  return a - b;\n}\n',
      },
      ctx
    );
    assert.equal(writeSub.ok, true);

    // Git stash-based checkpoint now succeeds cleanly because repo has a commit
    const gitCp = await createGitCheckpoint(project.rootPath, 'before-subtract-commit');
    assert.equal(gitCp.ok, true);
    assert.ok(gitCp.ref.length >= 7);

    // Test safe tracked file revert, then re-apply and commit on the agent branch
    const revertRes = await revertGitFile(project.rootPath, 'src/math.mjs');
    assert.equal(revertRes.ok, true);
    assert.doesNotMatch(fs.readFileSync(path.join(project.rootPath, 'src/math.mjs'), 'utf8'), /subtract/);

    await toolEngine.execute(
      'edit_file',
      {
        path: 'src/math.mjs',
        oldText: 'export function multiply(a, b) {\n  return a * b;\n}\n',
        newText:
          'export function multiply(a, b) {\n  return a * b;\n}\n\nexport function subtract(a, b) {\n  return a - b;\n}\n',
      },
      ctx
    );

    const commit2 = await createLocalGitCommit(
      project.rootPath,
      'feat: add subtract helper on agent branch',
      { stageAll: true }
    );
    assert.equal(commit2.ok, true);

    // Compare `main` against the isolated agent branch
    const cmp = await compareGitBranches(project.rootPath, 'main', agentBranchRes.branch!);
    assert.equal(cmp.ok, true);
    assert.equal(cmp.commits.length, 1);
    assert.match(cmp.diff, /\+export function subtract/);

    // Switch back to main cleanly and verify working tree matches commit 1
    const switchedBack = await switchGitBranch(project.rootPath, 'main');
    assert.equal(switchedBack.ok, true);
    const finalStatus = await getGitStatus(project.rootPath);
    assert.equal(finalStatus.branch, 'main');
    assert.equal(finalStatus.remoteOrigin, null);
    assert.equal(finalStatus.clean, true);

    // Also verify createGitBranch explicit branch creation works
    const featureBranch = await createGitBranch(project.rootPath, 'feature/local-review', { checkout: false });
    assert.equal(featureBranch.ok, true);
    const finalBranches = await listGitBranches(project.rootPath);
    assert.ok(finalBranches.some((b) => b.name === 'feature/local-review'));
  } finally {
    db.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
