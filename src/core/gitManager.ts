import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import type { GitWorktreeInfo } from './types';
import { isProtectedSystemPath, redactSecrets } from './sandbox';

const execFileAsync = promisify(execFile);

export interface GitRemoteEntry {
  name: string;
  url: string;
}

export interface GitBranchEntry {
  name: string;
  current: boolean;
  commitHash: string;
  subject: string;
  isAgentBranch: boolean;
}

export interface GitStatusSummary {
  isGitRepo: boolean;
  branch: string;
  clean: boolean;
  modified: string[];
  untracked: string[];
  staged: string[];
  remoteOrigin: string | null;
  remotes?: GitRemoteEntry[];
  lastCommit: GitCommitEntry | null;
  hasCommits?: boolean;
  hasCommitIdentity?: boolean;
  authorName?: string | null;
  authorEmail?: string | null;
}

export interface GitCommitEntry {
  hash: string;
  author: string;
  date: string;
  subject: string;
}

export interface GitBranchCompareResult {
  ok: boolean;
  baseRef: string;
  targetRef: string;
  diff: string;
  stat: string;
  commits: GitCommitEntry[];
  error?: string;
}

async function runGit(
  cwd: string,
  args: string[],
  timeoutMs = 15000,
  extraEnv?: Record<string, string>
): Promise<{ stdout: string; stderr: string }> {
  return execFileAsync('git', args, {
    cwd,
    timeout: timeoutMs,
    maxBuffer: 4 * 1024 * 1024,
    env: {
      PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin',
      HOME: process.env.HOME ?? os.homedir(),
      GIT_TERMINAL_PROMPT: '0',
      ...(extraEnv ?? {}),
    },
  });
}

function sanitizeRemoteUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
      const u = new URL(trimmed);
      u.username = '';
      u.password = '';
      return u.toString().replace(/\/$/, '');
    }
  } catch {
    // Keep SSH or raw remote if non-URL
  }
  return redactSecrets(trimmed);
}

/**
 * Validates a Git branch name strictly to prevent flag injection or malformed refs.
 */
export function validateGitBranchName(rawName: string): { valid: true; name: string } | { valid: false; error: string } {
  const name = rawName.trim();
  if (!name) return { valid: false, error: 'Branch name is required.' };
  if (name.length > 100) return { valid: false, error: 'Branch name must be 100 characters or fewer.' };
  if (name.startsWith('-') || name.startsWith('/') || name.endsWith('/') || name.endsWith('.')) {
    return { valid: false, error: 'Branch name cannot start with "-" or "/" or end with "/" or ".".' };
  }
  if (name.includes('..') || name.includes('//') || name.includes('@{') || name.endsWith('.lock')) {
    return { valid: false, error: 'Branch name contains invalid Git ref sequences.' };
  }
  if (!/^[A-Za-z0-9._/-]+$/.test(name)) {
    return { valid: false, error: 'Branch name may only contain letters, numbers, ".", "_", "/", and "-".' };
  }
  return { valid: true, name };
}

/**
 * Validates a Git ref (branch, tag, commit hash, HEAD~1) safely without allowing flags.
 */
export function validateGitRef(rawRef: string): { valid: true; ref: string } | { valid: false; error: string } {
  const ref = rawRef.trim();
  if (!ref) return { valid: false, error: 'Git reference is required.' };
  if (ref.length > 120 || ref.startsWith('-') || ref.includes('..') || ref.includes('\0')) {
    return { valid: false, error: 'Invalid Git reference.' };
  }
  if (!/^[A-Za-z0-9._/@^~-]+$/.test(ref)) {
    return { valid: false, error: 'Git reference contains unsupported characters.' };
  }
  return { valid: true, ref };
}

/**
 * Confines relative paths strictly inside workspaceRoot and rejects .git internals.
 */
function sanitizeRepoRelativePaths(workspaceRoot: string, rawPaths: string[]): string[] {
  const resolvedRoot = path.resolve(workspaceRoot);
  const cleaned: string[] = [];
  for (const raw of rawPaths) {
    if (typeof raw !== 'string') continue;
    const trimmed = raw.trim();
    if (!trimmed || trimmed.includes('\0')) continue;
    const resolved = path.resolve(resolvedRoot, trimmed);
    if (resolved !== resolvedRoot && !resolved.startsWith(resolvedRoot + path.sep)) {
      throw new Error(`Path "${trimmed}" escapes the project directory.`);
    }
    const rel = path.relative(resolvedRoot, resolved).split(path.sep).join('/');
    if (!rel || rel === '.git' || rel.startsWith('.git/')) {
      throw new Error(`Refused to modify internal Git path "${trimmed}".`);
    }
    cleaned.push(rel);
  }
  return Array.from(new Set(cleaned));
}

export function isGitDirectory(dirPath: string): boolean {
  try {
    return fs.existsSync(path.join(dirPath, '.git'));
  } catch {
    return false;
  }
}

async function resolveCurrentBranchName(workspaceRoot: string): Promise<string> {
  // Prefer symbolic-ref first so newly initialized unborn repos report "main" instead of "HEAD"
  const sym = await runGit(workspaceRoot, ['symbolic-ref', '--short', 'HEAD']).catch(() => ({
    stdout: '',
    stderr: '',
  }));
  if (sym.stdout.trim()) {
    return sym.stdout.trim();
  }
  const rev = await runGit(workspaceRoot, ['rev-parse', '--abbrev-ref', 'HEAD']).catch(() => ({
    stdout: '',
    stderr: '',
  }));
  return rev.stdout.trim() || 'main';
}

export async function getGitCommitIdentity(workspaceRoot: string): Promise<{
  configured: boolean;
  name: string | null;
  email: string | null;
}> {
  if (!fs.existsSync(workspaceRoot) || !isGitDirectory(workspaceRoot)) {
    return { configured: false, name: null, email: null };
  }
  const [nameRes, emailRes] = await Promise.all([
    runGit(workspaceRoot, ['config', '--get', 'user.name']).catch(() => ({ stdout: '', stderr: '' })),
    runGit(workspaceRoot, ['config', '--get', 'user.email']).catch(() => ({ stdout: '', stderr: '' })),
  ]);
  const name = nameRes.stdout.trim() || null;
  const email = emailRes.stdout.trim() || null;
  return {
    configured: Boolean(name && email),
    name,
    email,
  };
}

const NOISY_UNTRACKED_PATTERN =
  /(^|\/)(node_modules|\.venv|venv|__pycache__|\.next|\.nuxt|\.pytest_cache|\.mypy_cache|\.ruff_cache|target|\.gradle|\.dart_tool)(\/|$)/i;

export async function getGitStatus(workspaceRoot: string): Promise<GitStatusSummary> {
  if (!fs.existsSync(workspaceRoot) || !isGitDirectory(workspaceRoot)) {
    return {
      isGitRepo: false,
      branch: 'uninitialized',
      clean: true,
      modified: [],
      untracked: [],
      staged: [],
      remoteOrigin: null,
      remotes: [],
      lastCommit: null,
      hasCommits: false,
      hasCommitIdentity: false,
      authorName: null,
      authorEmail: null,
    };
  }

  try {
    const [branch, statusRes, remoteListRes, lastLogRes, identity] = await Promise.all([
      resolveCurrentBranchName(workspaceRoot),
      runGit(workspaceRoot, [
        'status',
        '--porcelain',
        '-unormal',
        '--',
        '.',
        ':!node_modules',
        ':!.venv',
        ':!venv',
        ':!__pycache__',
        ':!.next',
        ':!.nuxt',
        ':!dist',
        ':!target',
      ]),
      runGit(workspaceRoot, ['remote', '-v']).catch(() => ({ stdout: '', stderr: '' })),
      runGit(workspaceRoot, ['log', '-n', '1', '--pretty=format:%h%x09%an%x09%ad%x09%s', '--date=short']).catch(() => ({
        stdout: '',
        stderr: '',
      })),
      getGitCommitIdentity(workspaceRoot),
    ]);

    const modified: string[] = [];
    const untracked: string[] = [];
    const staged: string[] = [];

    for (const line of statusRes.stdout.split('\n')) {
      if (!line.trim()) continue;
      const x = line[0];
      const y = line[1];
      const file = line.slice(3).trim();
      if (x === '?' && y === '?') {
        if (!NOISY_UNTRACKED_PATTERN.test(file)) {
          untracked.push(file);
        }
      } else {
        if (x && x !== ' ') staged.push(file);
        if (y && y !== ' ') modified.push(file);
      }
    }

    const remoteMap = new Map<string, string>();
    for (const line of remoteListRes.stdout.split('\n')) {
      const m = /^(\S+)\s+(\S+)\s+\(fetch\)/.exec(line.trim());
      if (m) {
        const cleanUrl = sanitizeRemoteUrl(m[2]);
        if (cleanUrl) remoteMap.set(m[1], cleanUrl);
      }
    }
    const remotes: GitRemoteEntry[] = Array.from(remoteMap.entries()).map(([name, url]) => ({ name, url }));
    const remoteOrigin = remoteMap.get('origin') ?? remotes[0]?.url ?? null;

    let lastCommit: GitCommitEntry | null = null;
    const logLine = lastLogRes.stdout.trim();
    if (logLine) {
      const [hash = '', author = '', date = '', subject = ''] = logLine.split('\t');
      if (hash) lastCommit = { hash, author, date, subject };
    }

    return {
      isGitRepo: true,
      branch: branch || 'main',
      clean: modified.length === 0 && untracked.length === 0 && staged.length === 0,
      modified,
      untracked,
      staged,
      remoteOrigin,
      remotes,
      lastCommit,
      hasCommits: Boolean(lastCommit),
      hasCommitIdentity: identity.configured,
      authorName: identity.name,
      authorEmail: identity.email,
    };
  } catch {
    return {
      isGitRepo: false,
      branch: 'unknown',
      clean: true,
      modified: [],
      untracked: [],
      staged: [],
      remoteOrigin: null,
      remotes: [],
      lastCommit: null,
      hasCommits: false,
      hasCommitIdentity: false,
      authorName: null,
      authorEmail: null,
    };
  }
}

function buildUntrackedFileDiff(workspaceRoot: string, relPath: string): string {
  try {
    const fullPath = path.resolve(workspaceRoot, relPath);
    const resolvedRoot = path.resolve(workspaceRoot);
    if (!fullPath.startsWith(resolvedRoot + path.sep) || !fs.existsSync(fullPath)) return '';
    const stat = fs.statSync(fullPath);
    if (!stat.isFile() || stat.size > 256 * 1024) return '';
    const raw = fs.readFileSync(fullPath);
    // Skip binary files
    if (raw.includes(0)) return '';
    const content = raw.toString('utf8');
    const lines = content.split('\n');
    if (lines.length > 0 && lines[lines.length - 1] === '') {
      lines.pop();
    }
    const count = Math.max(1, lines.length);
    const body = lines.map((l) => `+${l}`).join('\n');
    return [
      `diff --git a/${relPath} b/${relPath}`,
      'new file mode 100644',
      '--- /dev/null',
      `+++ b/${relPath}`,
      `@@ -0,0 +1,${count} @@`,
      body,
    ].join('\n');
  } catch {
    return '';
  }
}

export async function getGitDiff(
  workspaceRoot: string,
  filePath?: string,
  options?: { stagedOnly?: boolean; includeUntracked?: boolean; maxBytes?: number }
): Promise<string> {
  if (!isGitDirectory(workspaceRoot)) {
    return 'Workspace is not initialized as a Git repository.';
  }
  try {
    const safeFile = filePath ? sanitizeRepoRelativePaths(workspaceRoot, [filePath])[0] : undefined;
    const status = await getGitStatus(workspaceRoot);
    const maxBytes = options?.maxBytes ?? (safeFile ? 2 * 1024 * 1024 : 512 * 1024);

    const chunks: string[] = [];
    if (options?.stagedOnly) {
      const args = ['diff', '--cached', '--no-color'];
      if (safeFile) args.push('--', safeFile);
      const { stdout } = await runGit(workspaceRoot, args);
      if (stdout.trim()) chunks.push(stdout.trimEnd().slice(0, maxBytes));
    } else if (status.hasCommits) {
      // Combined working tree + staged diff against HEAD so Review pane reflects all changes accurately
      const args = ['diff', 'HEAD', '--no-color'];
      if (safeFile) args.push('--', safeFile);
      const { stdout } = await runGit(workspaceRoot, args);
      if (stdout.trim()) chunks.push(stdout.trimEnd().slice(0, maxBytes));
    } else {
      // Unborn repository (no commits yet): combine staged (--cached) and unstaged diffs
      const cachedArgs = ['diff', '--cached', '--no-color'];
      const unstagedArgs = ['diff', '--no-color'];
      if (safeFile) {
        cachedArgs.push('--', safeFile);
        unstagedArgs.push('--', safeFile);
      }
      const [cachedRes, unstagedRes] = await Promise.all([
        runGit(workspaceRoot, cachedArgs).catch(() => ({ stdout: '', stderr: '' })),
        runGit(workspaceRoot, unstagedArgs).catch(() => ({ stdout: '', stderr: '' })),
      ]);
      if (cachedRes.stdout.trim()) chunks.push(cachedRes.stdout.trimEnd().slice(0, maxBytes));
      if (unstagedRes.stdout.trim()) chunks.push(unstagedRes.stdout.trimEnd().slice(0, maxBytes));
    }

    // Include synthetic unified diffs for untracked text files so new files are immediately reviewable
    if (options?.includeUntracked !== false && !options?.stagedOnly) {
      const untrackedTargets = safeFile
        ? status.untracked.filter((u) => u === safeFile)
        : status.untracked.slice(0, 25);
      for (const rel of untrackedTargets) {
        const synthetic = buildUntrackedFileDiff(workspaceRoot, rel);
        if (synthetic) chunks.push(synthetic);
      }
    }

    return chunks.length > 0 ? `${chunks.join('\n')}\n` : 'No working-tree changes detected.';
  } catch (err) {
    return err instanceof Error ? `git diff error: ${err.message}` : 'Unable to read git diff.';
  }
}

export async function getGitLog(workspaceRoot: string, limit = 20): Promise<GitCommitEntry[]> {
  if (!isGitDirectory(workspaceRoot)) {
    return [];
  }
  try {
    const safeLimit = Math.max(1, Math.min(50, Math.floor(limit)));
    const { stdout } = await runGit(workspaceRoot, [
      'log',
      '-n',
      String(safeLimit),
      '--pretty=format:%h%x09%an%x09%ad%x09%s',
      '--date=short',
    ]);
    return stdout
      .split('\n')
      .filter((l) => l.trim().length > 0)
      .map((line) => {
        const [hash = '', author = '', date = '', subject = ''] = line.split('\t');
        return { hash, author, date, subject };
      });
  } catch {
    return [];
  }
}

export async function listGitBranches(workspaceRoot: string): Promise<GitBranchEntry[]> {
  if (!fs.existsSync(workspaceRoot) || !isGitDirectory(workspaceRoot)) {
    return [];
  }
  try {
    const currentBranch = await resolveCurrentBranchName(workspaceRoot);
    const { stdout } = await runGit(workspaceRoot, [
      'for-each-ref',
      '--sort=-committerdate',
      '--format=%(refname:short)%09%(objectname:short)%09%(subject)',
      'refs/heads/',
    ]);

    const entries: GitBranchEntry[] = stdout
      .split('\n')
      .filter((l) => l.trim().length > 0)
      .map((line) => {
        const [name = '', commitHash = '', subject = ''] = line.split('\t');
        return {
          name,
          current: name === currentBranch,
          commitHash,
          subject,
          isAgentBranch: name.startsWith('shreyx/'),
        };
      });

    // On an unborn repository (no commits yet), expose the active default branch cleanly
    if (entries.length === 0) {
      return [
        {
          name: currentBranch || 'main',
          current: true,
          commitHash: 'unborn',
          subject: 'No commits yet — ready for local work',
          isAgentBranch: currentBranch.startsWith('shreyx/'),
        },
      ];
    }

    return entries;
  } catch {
    return [];
  }
}

export async function stageGitFiles(
  workspaceRoot: string,
  paths?: string[]
): Promise<{ ok: boolean; staged: string[]; message: string }> {
  if (!isGitDirectory(workspaceRoot)) {
    return { ok: false, staged: [], message: 'Workspace is not initialized as a Git repository.' };
  }
  try {
    if (!paths || paths.length === 0) {
      await runGit(workspaceRoot, ['add', '-A']);
    } else {
      const safePaths = sanitizeRepoRelativePaths(workspaceRoot, paths);
      if (safePaths.length === 0) {
        return { ok: false, staged: [], message: 'No valid file paths specified to stage.' };
      }
      await runGit(workspaceRoot, ['add', '--', ...safePaths]);
    }
    const status = await getGitStatus(workspaceRoot);
    return {
      ok: true,
      staged: status.staged,
      message: `Staged ${status.staged.length} file(s).`,
    };
  } catch (err) {
    return {
      ok: false,
      staged: [],
      message: redactSecrets(err instanceof Error ? err.message : 'Unable to stage files.'),
    };
  }
}

export async function unstageGitFiles(
  workspaceRoot: string,
  paths?: string[]
): Promise<{ ok: boolean; staged: string[]; message: string }> {
  if (!isGitDirectory(workspaceRoot)) {
    return { ok: false, staged: [], message: 'Workspace is not initialized as a Git repository.' };
  }
  try {
    const status = await getGitStatus(workspaceRoot);
    if (!paths || paths.length === 0) {
      if (status.hasCommits) {
        await runGit(workspaceRoot, ['reset', 'HEAD']);
      } else {
        await runGit(workspaceRoot, ['rm', '--cached', '-r', '--ignore-unmatch', '.']);
      }
    } else {
      const safePaths = sanitizeRepoRelativePaths(workspaceRoot, paths);
      if (safePaths.length === 0) {
        return { ok: false, staged: status.staged, message: 'No valid file paths specified to unstage.' };
      }
      if (status.hasCommits) {
        await runGit(workspaceRoot, ['reset', 'HEAD', '--', ...safePaths]);
      } else {
        await runGit(workspaceRoot, ['rm', '--cached', '--ignore-unmatch', '--', ...safePaths]);
      }
    }
    const updated = await getGitStatus(workspaceRoot);
    return {
      ok: true,
      staged: updated.staged,
      message: 'Updated staged files.',
    };
  } catch (err) {
    return {
      ok: false,
      staged: [],
      message: redactSecrets(err instanceof Error ? err.message : 'Unable to unstage files.'),
    };
  }
}

/**
 * Creates a local Git commit without EVER modifying the user's global Git configuration
 * or inventing/impersonating a user identity.
 */
export async function createLocalGitCommit(
  workspaceRoot: string,
  message: string,
  options?: {
    stageAll?: boolean;
    authorName?: string;
    authorEmail?: string;
    saveRepoLocalIdentity?: boolean;
  }
): Promise<{
  ok: boolean;
  commitHash?: string;
  needsIdentity?: boolean;
  message: string;
}> {
  if (!isGitDirectory(workspaceRoot)) {
    return { ok: false, message: 'Workspace is not initialized as a Git repository.' };
  }
  const cleanMsg = message.trim();
  if (!cleanMsg) {
    return { ok: false, message: 'Commit message is required.' };
  }

  const existingIdentity = await getGitCommitIdentity(workspaceRoot);
  const explicitName = options?.authorName?.trim() || null;
  const explicitEmail = options?.authorEmail?.trim() || null;

  if (!existingIdentity.configured && (!explicitName || !explicitEmail)) {
    return {
      ok: false,
      needsIdentity: true,
      message:
        'Local Git commit identity (name and email) is not configured for this repository. Enter your name and email for this commit (never modifies global Git config), or save a local ShreyX snapshot checkpoint instead.',
    };
  }

  if (explicitEmail && !/^[^\s@<>]+@[^\s@<>]+$/.test(explicitEmail)) {
    return { ok: false, needsIdentity: true, message: 'Enter a valid commit author email address.' };
  }

  try {
    if (options?.stageAll) {
      await runGit(workspaceRoot, ['add', '-A']);
    }

    const status = await getGitStatus(workspaceRoot);
    if (status.staged.length === 0) {
      return {
        ok: false,
        message: 'No staged changes to commit. Stage one or more files or choose "Stage all and commit".',
      };
    }

    // Optionally persist identity ONLY in repo-local .git/config (NEVER --global)
    if (options?.saveRepoLocalIdentity && explicitName && explicitEmail) {
      await runGit(workspaceRoot, ['config', '--local', 'user.name', explicitName]);
      await runGit(workspaceRoot, ['config', '--local', 'user.email', explicitEmail]);
    }

    const commitArgs: string[] = [];
    if (!existingIdentity.configured && explicitName && explicitEmail) {
      commitArgs.push('-c', `user.name=${explicitName}`, '-c', `user.email=${explicitEmail}`);
    }
    commitArgs.push('commit', '-m', cleanMsg);

    await runGit(workspaceRoot, commitArgs, 20000);
    const head = await runGit(workspaceRoot, ['rev-parse', '--short', 'HEAD']).catch(() => ({
      stdout: '',
      stderr: '',
    }));
    const hash = head.stdout.trim();
    return {
      ok: true,
      commitHash: hash,
      message: `Created local commit ${hash}: ${cleanMsg.split('\n')[0].slice(0, 80)}`,
    };
  } catch (err) {
    return {
      ok: false,
      message: redactSecrets(err instanceof Error ? err.message : 'Unable to create local Git commit.'),
    };
  }
}

export async function createGitBranch(
  workspaceRoot: string,
  rawBranchName: string,
  options?: { checkout?: boolean; startPoint?: string }
): Promise<{ ok: boolean; branch?: string; message: string }> {
  if (!isGitDirectory(workspaceRoot)) {
    return { ok: false, message: 'Workspace is not initialized as a Git repository.' };
  }
  const validated = validateGitBranchName(rawBranchName);
  if (!validated.valid) {
    return { ok: false, message: validated.error };
  }

  const checkout = options?.checkout !== false;
  try {
    const status = await getGitStatus(workspaceRoot);
    if (!status.hasCommits) {
      // On an unborn repo, checkout -b sets the new branch safely without losing working files
      if (checkout) {
        await runGit(workspaceRoot, ['checkout', '-b', validated.name]);
        return { ok: true, branch: validated.name, message: `Switched unborn repository branch to "${validated.name}".` };
      }
      return {
        ok: false,
        message: 'Repository has no commits yet. Switch to the new branch or make an initial commit first.',
      };
    }

    const args = checkout ? ['checkout', '-b', validated.name] : ['branch', validated.name];
    if (options?.startPoint?.trim()) {
      const validStart = validateGitRef(options.startPoint);
      if (!validStart.valid) return { ok: false, message: validStart.error };
      args.push(validStart.ref);
    }

    await runGit(workspaceRoot, args);
    return {
      ok: true,
      branch: validated.name,
      message: checkout
        ? `Created and switched to branch "${validated.name}".`
        : `Created local branch "${validated.name}".`,
    };
  } catch (err) {
    return {
      ok: false,
      message: redactSecrets(err instanceof Error ? err.message : 'Unable to create Git branch.'),
    };
  }
}

export async function createAgentWorkingBranch(
  workspaceRoot: string,
  taskSlug: string
): Promise<{ ok: boolean; branch?: string; message: string }> {
  const safeSlug =
    taskSlug
      .toLowerCase()
      .replace(/[^a-z0-9-_]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 32) || 'task';
  const suffix = crypto.randomBytes(3).toString('hex');
  return createGitBranch(workspaceRoot, `shreyx/${safeSlug}-${suffix}`, { checkout: true });
}

export async function switchGitBranch(
  workspaceRoot: string,
  rawBranchName: string
): Promise<{ ok: boolean; branch?: string; message: string }> {
  if (!isGitDirectory(workspaceRoot)) {
    return { ok: false, message: 'Workspace is not initialized as a Git repository.' };
  }
  const validated = validateGitBranchName(rawBranchName);
  if (!validated.valid) {
    return { ok: false, message: validated.error };
  }

  try {
    // Non-destructive checkout: never passes --force so uncommitted changes are never overwritten
    await runGit(workspaceRoot, ['checkout', validated.name]);
    return { ok: true, branch: validated.name, message: `Switched to branch "${validated.name}".` };
  } catch (err) {
    return {
      ok: false,
      message: redactSecrets(
        err instanceof Error
          ? err.message
          : `Unable to switch to branch "${validated.name}". Commit or checkpoint conflicting local edits first.`
      ),
    };
  }
}

export async function compareGitBranches(
  workspaceRoot: string,
  rawBaseRef: string,
  rawTargetRef: string
): Promise<GitBranchCompareResult> {
  if (!isGitDirectory(workspaceRoot)) {
    return {
      ok: false,
      baseRef: rawBaseRef,
      targetRef: rawTargetRef,
      diff: '',
      stat: '',
      commits: [],
      error: 'Workspace is not initialized as a Git repository.',
    };
  }

  const base = validateGitRef(rawBaseRef);
  if (!base.valid) {
    return { ok: false, baseRef: rawBaseRef, targetRef: rawTargetRef, diff: '', stat: '', commits: [], error: base.error };
  }
  const target = validateGitRef(rawTargetRef);
  if (!target.valid) {
    return { ok: false, baseRef: rawBaseRef, targetRef: rawTargetRef, diff: '', stat: '', commits: [], error: target.error };
  }

  try {
    const [diffRes, statRes, logRes] = await Promise.all([
      runGit(workspaceRoot, ['diff', '--no-color', `${base.ref}...${target.ref}`]),
      runGit(workspaceRoot, ['diff', '--stat', '--no-color', `${base.ref}...${target.ref}`]),
      runGit(workspaceRoot, [
        'log',
        '-n',
        '30',
        '--pretty=format:%h%x09%an%x09%ad%x09%s',
        '--date=short',
        `${base.ref}..${target.ref}`,
      ]).catch(() => ({ stdout: '', stderr: '' })),
    ]);

    const commits: GitCommitEntry[] = logRes.stdout
      .split('\n')
      .filter((l) => l.trim().length > 0)
      .map((line) => {
        const [hash = '', author = '', date = '', subject = ''] = line.split('\t');
        return { hash, author, date, subject };
      });

    return {
      ok: true,
      baseRef: base.ref,
      targetRef: target.ref,
      diff: diffRes.stdout || 'Branches have no file differences.',
      stat: statRes.stdout.trim(),
      commits,
    };
  } catch (err) {
    return {
      ok: false,
      baseRef: base.ref,
      targetRef: target.ref,
      diff: '',
      stat: '',
      commits: [],
      error: redactSecrets(err instanceof Error ? err.message : 'Unable to compare branches.'),
    };
  }
}

/**
 * Reverts a specific tracked file to HEAD (or unstages it on an unborn repo).
 * Never runs global resets or deletes untracked user files automatically.
 */
export async function revertGitFile(
  workspaceRoot: string,
  filePath: string
): Promise<{ ok: boolean; message: string }> {
  if (!isGitDirectory(workspaceRoot)) {
    return { ok: false, message: 'Workspace is not initialized as a Git repository.' };
  }
  try {
    const [safeRel] = sanitizeRepoRelativePaths(workspaceRoot, [filePath]);
    if (!safeRel) return { ok: false, message: 'Invalid file path.' };

    const status = await getGitStatus(workspaceRoot);
    if (!status.hasCommits) {
      if (status.staged.includes(safeRel)) {
        await runGit(workspaceRoot, ['rm', '--cached', '--', safeRel]);
        return {
          ok: true,
          message: `Unstaged "${safeRel}" (repository has no commits yet; working file preserved safely).`,
        };
      }
      return {
        ok: false,
        message: `Cannot Git-revert "${safeRel}" before the first commit. Use Local Checkpoints to restore earlier file states safely.`,
      };
    }

    if (status.untracked.includes(safeRel)) {
      return {
        ok: false,
        message: `"${safeRel}" is an untracked new file. ShreyX will not delete untracked files automatically during Git revert.`,
      };
    }

    await runGit(workspaceRoot, ['checkout', 'HEAD', '--', safeRel]);
    return { ok: true, message: `Reverted "${safeRel}" to HEAD.` };
  } catch (err) {
    return {
      ok: false,
      message: redactSecrets(err instanceof Error ? err.message : 'Unable to revert file.'),
    };
  }
}

export async function createGitCheckpoint(
  workspaceRoot: string,
  label: string
): Promise<{ ok: boolean; ref: string; message: string }> {
  if (!isGitDirectory(workspaceRoot)) {
    return {
      ok: false,
      ref: '',
      message: 'Not a Git repository; internal ShreyX snapshots remain available.',
    };
  }
  try {
    const status = await getGitStatus(workspaceRoot);
    if (!status.hasCommits) {
      return {
        ok: true,
        ref: 'unborn-main',
        message: 'Local Git repository is initialized (no commits yet); internal snapshot captured full working state.',
      };
    }
    const { stdout } = await runGit(workspaceRoot, ['stash', 'create', `shreyx-checkpoint: ${label}`]);
    const ref = stdout.trim();
    if (!ref) {
      const head = await runGit(workspaceRoot, ['rev-parse', '--short', 'HEAD']).catch(() => ({
        stdout: 'HEAD',
        stderr: '',
      }));
      return {
        ok: true,
        ref: head.stdout.trim() || 'HEAD',
        message: 'Working tree is clean; recorded current HEAD commit as checkpoint.',
      };
    }
    return {
      ok: true,
      ref: ref.slice(0, 12),
      message: `Created non-destructive Git checkpoint object ${ref.slice(0, 12)} without altering working tree.`,
    };
  } catch (err) {
    return {
      ok: false,
      ref: '',
      message: err instanceof Error ? err.message : 'Unable to create Git checkpoint.',
    };
  }
}

export async function initGitRepository(workspaceRoot: string): Promise<{ ok: boolean; branch: string; message: string }> {
  try {
    await runGit(workspaceRoot, ['init', '-b', 'main']).catch(async () => {
      await runGit(workspaceRoot, ['init']);
      await runGit(workspaceRoot, ['symbolic-ref', 'HEAD', 'refs/heads/main']).catch(() => undefined);
    });
    const branch = await resolveCurrentBranchName(workspaceRoot);
    return { ok: true, branch: branch || 'main', message: `Initialized local Git repository on branch "${branch || 'main'}".` };
  } catch (err) {
    return {
      ok: false,
      branch: 'uninitialized',
      message: err instanceof Error ? err.message : 'Unable to initialize Git repository.',
    };
  }
}

/**
 * Automatic, safe local-first Git setup for any user-selected project folder:
 * - If a Git repository already exists, preserves ALL existing configuration, remotes, branch & working tree untouched.
 * - If no Git repository exists, initializes a local Git repo with default branch `main` and NO remote origin.
 * - Never modifies global Git config, never requires GitHub or internet, never overwrites user files.
 */
export async function ensureLocalGitRepository(workspaceRoot: string): Promise<{
  initializedNow: boolean;
  git: GitStatusSummary;
  message: string;
}> {
  const resolved = path.resolve(workspaceRoot);
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
    throw new Error(`Directory does not exist: ${resolved}`);
  }

  if (isGitDirectory(resolved)) {
    const existing = await getGitStatus(resolved);
    return {
      initializedNow: false,
      git: existing,
      message: `Preserved existing Git repository on branch "${existing.branch}".`,
    };
  }

  // Never initialize Git directly on protected OS root directories (e.g., /, /etc, /usr)
  if (isProtectedSystemPath(resolved) && resolved !== path.resolve(process.cwd())) {
    const uninit = await getGitStatus(resolved);
    return {
      initializedNow: false,
      git: uninit,
      message: 'Skipped automatic Git initialization on protected system directory.',
    };
  }

  const initRes = await initGitRepository(resolved);
  const git = await getGitStatus(resolved);
  return {
    initializedNow: initRes.ok,
    git,
    message: initRes.message,
  };
}

export async function listGitWorktrees(repoRoot: string): Promise<GitWorktreeInfo[]> {
  if (!fs.existsSync(repoRoot) || !isGitDirectory(repoRoot)) {
    return [];
  }
  try {
    const { stdout } = await runGit(repoRoot, ['worktree', 'list', '--porcelain']);
    const blocks = stdout
      .split(/\n\n+/)
      .map((b) => b.trim())
      .filter(Boolean);
    const mainResolved = fs.existsSync(repoRoot) ? fs.realpathSync(repoRoot) : path.resolve(repoRoot);
    const result: GitWorktreeInfo[] = [];

    for (let idx = 0; idx < blocks.length; idx++) {
      const lines = blocks[idx].split('\n');
      let wtPath = '';
      let head = '';
      let branch = '';
      let bare = false;
      let detached = false;
      for (const line of lines) {
        if (line.startsWith('worktree ')) wtPath = line.slice('worktree '.length).trim();
        else if (line.startsWith('HEAD ')) head = line.slice('HEAD '.length).trim().slice(0, 10);
        else if (line.startsWith('branch ')) branch = line.slice('branch '.length).trim().replace(/^refs\/heads\//, '');
        else if (line === 'bare') bare = true;
        else if (line === 'detached') detached = true;
      }
      if (!wtPath) continue;
      const realWt = fs.existsSync(wtPath) ? fs.realpathSync(wtPath) : path.resolve(wtPath);
      result.push({
        path: wtPath,
        head,
        branch: branch || (detached ? 'detached' : 'HEAD'),
        isMain: idx === 0 || realWt === mainResolved,
        bare,
        detached,
      });
    }
    return result;
  } catch {
    return [];
  }
}

export async function createGitWorktree(
  repoRoot: string,
  branchSlug: string,
  worktreesBaseDir?: string
): Promise<{ ok: boolean; path?: string; branch?: string; error?: string }> {
  if (!fs.existsSync(repoRoot) || !isGitDirectory(repoRoot)) {
    return { ok: false, error: 'Project directory is not a Git repository.' };
  }

  try {
    await runGit(repoRoot, ['rev-parse', '--verify', 'HEAD']);
  } catch {
    return {
      ok: false,
      error: 'Git repository has no commits yet. Make an initial local commit before creating an isolated worktree.',
    };
  }

  const safeSlug =
    branchSlug
      .toLowerCase()
      .replace(/[^a-z0-9-_]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 32) || 'session';
  const suffix = crypto.randomBytes(3).toString('hex');
  const branchName = `shreyx/${safeSlug}-${suffix}`;
  const repoSlug = path.basename(repoRoot).replace(/[^a-zA-Z0-9-_]/g, '_') || 'project';
  const baseDir = path.resolve(worktreesBaseDir ?? path.join(os.tmpdir(), 'shreyx-worktrees', repoSlug));
  fs.mkdirSync(baseDir, { recursive: true });
  const targetDir = path.join(baseDir, `${safeSlug}-${suffix}`);

  try {
    await runGit(repoRoot, ['worktree', 'add', '-b', branchName, targetDir], 30000);
    return {
      ok: true,
      path: targetDir,
      branch: branchName,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Unable to create Git worktree.';
    return { ok: false, error: redactSecrets(msg) };
  }
}

export async function removeGitWorktree(
  repoRoot: string,
  worktreePath: string,
  options?: { force?: boolean }
): Promise<{ ok: boolean; message: string }> {
  if (!fs.existsSync(repoRoot) || !isGitDirectory(repoRoot)) {
    return { ok: false, message: 'Project directory is not a Git repository.' };
  }
  const resolvedRepo = fs.existsSync(repoRoot) ? fs.realpathSync(repoRoot) : path.resolve(repoRoot);
  const resolvedWt = fs.existsSync(worktreePath) ? fs.realpathSync(worktreePath) : path.resolve(worktreePath);
  if (resolvedWt === resolvedRepo) {
    return { ok: false, message: 'Refused: cannot remove the primary Git repository working tree.' };
  }

  const existing = await listGitWorktrees(repoRoot);
  const matched = existing.find((w) => {
    const rw = fs.existsSync(w.path) ? fs.realpathSync(w.path) : path.resolve(w.path);
    return rw === resolvedWt && !w.isMain;
  });
  if (!matched) {
    return { ok: false, message: 'Specified path is not a registered secondary worktree for this project.' };
  }

  if (!options?.force && fs.existsSync(resolvedWt)) {
    const wtStatus = await getGitStatus(resolvedWt);
    if (!wtStatus.clean) {
      return {
        ok: false,
        message: 'Worktree has uncommitted changes. Commit, stash, or confirm force removal before cleaning up.',
      };
    }
  }

  try {
    const args = ['worktree', 'remove'];
    if (options?.force) args.push('--force');
    args.push(matched.path);
    await runGit(repoRoot, args, 20000);
    return { ok: true, message: `Removed isolated worktree (${matched.branch}).` };
  } catch (err) {
    return {
      ok: false,
      message: redactSecrets(err instanceof Error ? err.message : 'Unable to remove Git worktree.'),
    };
  }
}

export function validateGitHubCloneUrl(
  rawUrl: string
): { valid: true; normalizedUrl: string; repoName: string } | { valid: false; error: string } {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { valid: false, error: 'Repository URL is required.' };
  }
  const shorthandMatch = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/.exec(trimmed);
  if (shorthandMatch) {
    const owner = shorthandMatch[1];
    const repo = shorthandMatch[2].replace(/\.git$/i, '');
    return {
      valid: true,
      normalizedUrl: `https://github.com/${owner}/${repo}.git`,
      repoName: repo,
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { valid: false, error: 'Enter a valid GitHub repository URL (https://github.com/owner/repo) or owner/repo.' };
  }

  if (parsed.protocol !== 'https:' || parsed.hostname.toLowerCase() !== 'github.com') {
    return { valid: false, error: 'Only HTTPS GitHub repository URLs (https://github.com/owner/repo) are allowed.' };
  }
  if (parsed.username || parsed.password) {
    return { valid: false, error: 'Do not embed credentials directly in the repository URL.' };
  }

  const parts = parsed.pathname.replace(/^\/+|\/+$/g, '').split('/');
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    return { valid: false, error: 'GitHub repository URL must include owner and repository name.' };
  }
  const owner = parts[0];
  const repo = parts[1].replace(/\.git$/i, '');
  if (!/^[A-Za-z0-9_.-]+$/.test(owner) || !/^[A-Za-z0-9_.-]+$/.test(repo)) {
    return { valid: false, error: 'Repository owner or name contains invalid characters.' };
  }
  return {
    valid: true,
    normalizedUrl: `https://github.com/${owner}/${repo}.git`,
    repoName: repo,
  };
}

export async function cloneGitHubRepository(input: {
  repoUrl: string;
  targetDir: string;
  token?: string | null;
}): Promise<{ ok: boolean; path?: string; branch?: string; remoteUrl?: string; error?: string }> {
  const validated = validateGitHubCloneUrl(input.repoUrl);
  if (!validated.valid) {
    return { ok: false, error: validated.error };
  }

  const resolvedTarget = path.resolve(input.targetDir);
  if (fs.existsSync(resolvedTarget)) {
    const existingEntries = fs.readdirSync(resolvedTarget);
    if (existingEntries.length > 0) {
      return {
        ok: false,
        error: `Target directory already exists and is not empty: ${resolvedTarget}`,
      };
    }
  } else {
    fs.mkdirSync(path.dirname(resolvedTarget), { recursive: true });
  }

  const args: string[] = [];
  if (input.token && input.token.trim()) {
    const basic = Buffer.from(`x-access-token:${input.token.trim()}`, 'utf8').toString('base64');
    // Ephemeral -c flag is NOT written to .git/config, keeping credentials out of project files
    args.push('-c', `http.https://github.com/.extraheader=AUTHORIZATION: basic ${basic}`);
  }
  args.push('clone', '--', validated.normalizedUrl, resolvedTarget);

  try {
    await runGit(path.dirname(resolvedTarget), args, 90000);
    const status = await getGitStatus(resolvedTarget);
    return {
      ok: true,
      path: resolvedTarget,
      branch: status.branch || 'main',
      remoteUrl: validated.normalizedUrl.replace(/\.git$/, ''),
    };
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : 'Git clone failed.';
    return {
      ok: false,
      error: redactSecrets(rawMsg).replace(/AUTHORIZATION:\s*basic\s+[A-Za-z0-9+/=]+/gi, 'AUTHORIZATION: [REDACTED]'),
    };
  }
}
