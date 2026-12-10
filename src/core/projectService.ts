import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import type { ShreyXDatabase } from './db';
import type {
  ProjectFolder,
  ProjectIconId,
  ProjectRecord,
  ProjectSettings,
  ProjectWorkspaceType,
} from './types';
import { isProtectedSystemPath, validateProjectEnvVars } from './sandbox';
import {
  cloneGitHubRepository,
  ensureLocalGitRepository,
  getGitStatus,
  isGitDirectory,
  listGitWorktrees,
  type GitStatusSummary,
} from './gitManager';
import type { GitWorktreeInfo } from './types';

const DEFAULT_PROJECTS_DIR_KEY = 'default_projects_dir';

export interface DirectoryBrowseEntry {
  name: string;
  path: string;
  isGitRepo: boolean;
  hasPackageJson: boolean;
}

export interface DirectoryBrowseResult {
  currentPath: string;
  parentPath: string | null;
  defaultProjectsDir: string;
  homeDir: string;
  entries: DirectoryBrowseEntry[];
}

export interface EnrichedProjectFolder extends ProjectFolder {
  exists: boolean;
  git: GitStatusSummary;
}

export interface EnrichedProject extends ProjectRecord {
  exists: boolean;
  sessionCount: number;
  activeSessionCount: number;
  lastActivityAt: string;
  git: GitStatusSummary;
  worktrees: GitWorktreeInfo[];
  secondaryFolderStatuses: EnrichedProjectFolder[];
}

export function getDefaultProjectsDir(db: ShreyXDatabase): string {
  const saved = db.getAppSetting(DEFAULT_PROJECTS_DIR_KEY);
  if (saved && saved.trim()) {
    return path.resolve(saved.trim());
  }
  return path.join(os.homedir(), 'ShreyXProjects');
}

export function setDefaultProjectsDir(db: ShreyXDatabase, rawPath: string): string {
  if (!rawPath || typeof rawPath !== 'string' || rawPath.includes('\0')) {
    throw new Error('Default projects directory must be a valid path.');
  }
  const resolved = path.resolve(rawPath.trim());
  if (!path.isAbsolute(resolved)) {
    throw new Error('Default projects directory must be an absolute path.');
  }
  if (fs.existsSync(resolved) && !fs.statSync(resolved).isDirectory()) {
    throw new Error(`Path exists and is not a directory: ${resolved}`);
  }
  db.setAppSetting(DEFAULT_PROJECTS_DIR_KEY, resolved);
  return resolved;
}

export function sanitizeFolderName(rawName: string): string {
  const cleaned = rawName
    .trim()
    .replace(/[<>:"/\\|?*\0]+/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^\.+|\.+$/g, '')
    .replace(/^-+|-+$/g, '');
  return cleaned || 'new-project';
}

export function browseDirectory(db: ShreyXDatabase, rawDir?: string): DirectoryBrowseResult {
  const defaultProjectsDir = getDefaultProjectsDir(db);
  const homeDir = path.resolve(os.homedir());
  let target = rawDir && rawDir.trim() ? rawDir.trim() : defaultProjectsDir;
  if (target.includes('\0')) {
    throw new Error('Invalid directory path.');
  }
  if (target === '~' || target.startsWith('~/')) {
    target = path.join(homeDir, target.slice(1));
  }
  let resolved = path.resolve(target);

  // If the requested default projects dir doesn't exist yet, fall back cleanly to its parent or homeDir
  if (!fs.existsSync(resolved)) {
    const parent = path.dirname(resolved);
    if (fs.existsSync(parent) && fs.statSync(parent).isDirectory()) {
      resolved = parent;
    } else {
      resolved = homeDir;
    }
  }

  if (!fs.statSync(resolved).isDirectory()) {
    resolved = path.dirname(resolved);
  }

  const parentDir = path.dirname(resolved);
  const parentPath = parentDir !== resolved ? parentDir : null;

  const entries: DirectoryBrowseEntry[] = [];
  try {
    const rawItems = fs.readdirSync(resolved, { withFileTypes: true });
    for (const item of rawItems) {
      if (!item.isDirectory()) continue;
      if (item.name.startsWith('.') && item.name !== '.config') continue;
      if (item.name === 'node_modules') continue;
      const fullPath = path.join(resolved, item.name);
      entries.push({
        name: item.name,
        path: fullPath,
        isGitRepo: isGitDirectory(fullPath),
        hasPackageJson: fs.existsSync(path.join(fullPath, 'package.json')),
      });
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
  } catch {
    // Directory may not be readable; return empty entries cleanly
  }

  return {
    currentPath: resolved,
    parentPath,
    defaultProjectsDir,
    homeDir,
    entries: entries.slice(0, 200),
  };
}

export interface CreateProjectInput {
  mode: 'new_folder' | 'existing_folder' | 'clone_github';
  name: string;
  description?: string;
  icon?: ProjectIconId;
  color?: string;
  category?: string;
  // For new_folder:
  parentDir?: string;
  folderName?: string;
  initGit?: boolean;
  // For existing_folder:
  existingPath?: string;
  // For clone_github:
  repoUrl?: string;
  cloneParentDir?: string;
  cloneFolderName?: string;
  // Optional secondary folders & settings
  secondaryFolders?: Array<{ name?: string; path: string; role?: string }>;
  settings?: Partial<ProjectSettings>;
  allowNetwork?: boolean;
  autoApproveSafeCommands?: boolean;
}

export function validateProjectName(name: string, existingProjects: ProjectRecord[], excludeProjectId?: string): string {
  const trimmed = name.trim();
  if (!trimmed) {
    throw new Error('Project name is required.');
  }
  if (trimmed.length > 80) {
    throw new Error('Project name must be 80 characters or fewer.');
  }
  const duplicate = existingProjects.find(
    (p) => p.id !== excludeProjectId && p.name.trim().toLowerCase() === trimmed.toLowerCase()
  );
  if (duplicate) {
    throw new Error(`A project named "${duplicate.name}" already exists. Choose a distinct project name.`);
  }
  return trimmed;
}

export function normalizeSecondaryFolderInputs(
  primaryRoot: string,
  folders?: Array<{ name?: string; path: string; role?: string }>
): ProjectFolder[] {
  if (!Array.isArray(folders) || folders.length === 0) return [];
  const primaryResolved = path.resolve(primaryRoot);
  const seenPaths = new Set<string>([primaryResolved]);
  const seenNames = new Set<string>();
  const result: ProjectFolder[] = [];
  const ts = new Date().toISOString();

  for (const item of folders) {
    if (!item?.path || typeof item.path !== 'string' || item.path.includes('\0')) {
      throw new Error('Attached folder path must be a valid directory path.');
    }
    const resolved = path.resolve(item.path.trim());
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
      throw new Error(`Attached folder does not exist: ${resolved}`);
    }
    if (seenPaths.has(resolved)) {
      throw new Error(`Folder "${resolved}" is already attached to this project.`);
    }
    const baseName = (item.name?.trim() || path.basename(resolved) || 'folder').replace(/[/\\]/g, '-');
    const nameKey = baseName.toLowerCase();
    if (seenNames.has(nameKey)) {
      throw new Error(`Duplicate attached folder label "${baseName}". Provide a unique folder label.`);
    }
    seenPaths.add(resolved);
    seenNames.add(nameKey);
    result.push({
      id: `fld_${crypto.randomBytes(4).toString('hex')}`,
      name: baseName,
      path: resolved,
      role: item.role?.trim() || undefined,
      addedAt: ts,
    });
  }
  return result;
}

export async function createProjectWorkspace(
  db: ShreyXDatabase,
  input: CreateProjectInput,
  options?: { githubToken?: string | null }
): Promise<ProjectRecord> {
  const existingProjects = db.listProjects();
  const validName = validateProjectName(input.name, existingProjects);

  if (input.settings?.envVars) {
    const envCheck = validateProjectEnvVars(input.settings.envVars);
    if (!envCheck.valid) {
      throw new Error(envCheck.error);
    }
    input.settings = { ...input.settings, envVars: envCheck.sanitized };
  }

  let resolvedRoot = '';
  let remoteUrl: string | null = null;
  let defaultBranch = 'main';
  let workspaceType: ProjectWorkspaceType = 'local';

  if (input.mode === 'new_folder') {
    const parentBase = input.parentDir?.trim()
      ? path.resolve(input.parentDir.trim())
      : getDefaultProjectsDir(db);
    const folderName = sanitizeFolderName(input.folderName?.trim() || validName);
    if (parentBase.includes('\0') || folderName.includes('..') || folderName.includes('/') || folderName.includes('\\')) {
      throw new Error('Invalid folder name or parent directory.');
    }
    resolvedRoot = path.resolve(parentBase, folderName);

    // Never silently overwrite an existing directory!
    if (fs.existsSync(resolvedRoot)) {
      throw new Error(
        `Folder already exists at "${resolvedRoot}". Choose a different folder name or use "Open Existing Folder" instead.`
      );
    }
    if (db.findProjectByRootPath(resolvedRoot)) {
      throw new Error(`A project is already registered at "${resolvedRoot}".`);
    }

    fs.mkdirSync(resolvedRoot, { recursive: true });
    const ensured = await ensureLocalGitRepository(resolvedRoot);
    defaultBranch = ensured.git.branch || 'main';
    remoteUrl = ensured.git.remoteOrigin;
  } else if (input.mode === 'existing_folder') {
    const rawExisting = input.existingPath?.trim() ?? '';
    if (!rawExisting || rawExisting.includes('\0')) {
      throw new Error('Select an existing local folder path.');
    }
    resolvedRoot = path.resolve(rawExisting);
    if (!fs.existsSync(resolvedRoot) || !fs.statSync(resolvedRoot).isDirectory()) {
      throw new Error(`Directory does not exist: ${resolvedRoot}`);
    }
    const existingByPath = db.findProjectByRootPath(resolvedRoot);
    if (existingByPath) {
      throw new Error(`Directory "${resolvedRoot}" is already registered as project "${existingByPath.name}".`);
    }
    // Preserve any existing Git repository untouched; automatically initialize local Git on `main` if none exists
    const ensured = await ensureLocalGitRepository(resolvedRoot);
    defaultBranch = ensured.git.branch || 'main';
    remoteUrl = ensured.git.remoteOrigin;
  } else if (input.mode === 'clone_github') {
    const repoUrl = input.repoUrl?.trim() ?? '';
    if (!repoUrl) {
      throw new Error('GitHub repository URL or owner/repo is required.');
    }
    const parentBase = input.cloneParentDir?.trim()
      ? path.resolve(input.cloneParentDir.trim())
      : getDefaultProjectsDir(db);
    const derivedRepoName = repoUrl.split('/').pop()?.replace(/\.git$/i, '') || validName;
    const folderName = sanitizeFolderName(input.cloneFolderName?.trim() || derivedRepoName);
    resolvedRoot = path.resolve(parentBase, folderName);

    if (fs.existsSync(resolvedRoot) && fs.readdirSync(resolvedRoot).length > 0) {
      throw new Error(`Target folder already exists and is not empty: "${resolvedRoot}". Choose a different folder name.`);
    }
    if (db.findProjectByRootPath(resolvedRoot)) {
      throw new Error(`A project is already registered at "${resolvedRoot}".`);
    }

    const cloned = await cloneGitHubRepository({
      repoUrl,
      targetDir: resolvedRoot,
      token: options?.githubToken ?? null,
    });
    if (!cloned.ok || !cloned.path) {
      throw new Error(cloned.error || 'Failed to clone GitHub repository.');
    }
    resolvedRoot = cloned.path;
    defaultBranch = cloned.branch || 'main';
    remoteUrl = cloned.remoteUrl ?? null;
    workspaceType = 'github';
  } else {
    throw new Error(`Unsupported project creation mode: "${String(input.mode)}"`);
  }

  const secondaryFolders = normalizeSecondaryFolderInputs(resolvedRoot, input.secondaryFolders);
  if (secondaryFolders.length > 0) {
    workspaceType = 'multi_repo';
  }

  const project = db.createProject({
    name: validName,
    rootPath: resolvedRoot,
    description: input.description ?? '',
    defaultBranch,
    icon: input.icon ?? 'folder',
    color: input.color ?? '#6366f1',
    category: input.category ?? '',
    workspaceType,
    secondaryFolders,
    settings: input.settings,
    allowNetwork: Boolean(input.allowNetwork),
    autoApproveSafeCommands: input.autoApproveSafeCommands !== false,
    remoteUrl,
  });

  db.logAudit({
    projectId: project.id,
    sessionId: null,
    category: 'sandbox',
    action: `create_project:${input.mode}`,
    outcome: 'success',
    details: { name: project.name, rootPath: project.rootPath, secondaryCount: secondaryFolders.length },
  });

  return project;
}

export function attachSecondaryFolder(
  db: ShreyXDatabase,
  projectId: string,
  input: { path: string; name?: string; role?: string }
): ProjectRecord {
  const project = db.getProject(projectId);
  if (!project) {
    throw new Error('Project not found.');
  }
  const combined = [
    ...project.secondaryFolders.map((f) => ({ name: f.name, path: f.path, role: f.role })),
    input,
  ];
  // Re-validate uniqueness and existence
  const normalizedAll = normalizeSecondaryFolderInputs(project.rootPath, combined);
  // Preserve existing IDs for already-attached folders
  const existingByPath = new Map(project.secondaryFolders.map((f) => [path.resolve(f.path), f]));
  const finalFolders = normalizedAll.map((nf) => existingByPath.get(path.resolve(nf.path)) ?? nf);

  const updated = db.updateProject(projectId, {
    secondaryFolders: finalFolders,
    workspaceType: finalFolders.length > 0 ? 'multi_repo' : project.remoteUrl ? 'github' : 'local',
  })!;
  return updated;
}

export function removeSecondaryFolder(
  db: ShreyXDatabase,
  projectId: string,
  folderId: string
): ProjectRecord {
  const project = db.getProject(projectId);
  if (!project) {
    throw new Error('Project not found.');
  }
  const remaining = project.secondaryFolders.filter((f) => f.id !== folderId);
  const updated = db.updateProject(projectId, {
    secondaryFolders: remaining,
    workspaceType: remaining.length > 0 ? 'multi_repo' : project.remoteUrl ? 'github' : 'local',
  })!;
  return updated;
}

export function removeOrDeleteProject(
  db: ShreyXDatabase,
  projectId: string,
  options: { deleteFiles?: boolean; confirmName?: string } = {}
): { ok: boolean; deletedFiles: boolean; message: string } {
  const project = db.getProject(projectId);
  if (!project) {
    throw new Error('Project not found.');
  }

  if (options.deleteFiles) {
    if (!options.confirmName || options.confirmName.trim() !== project.name.trim()) {
      throw new Error(`Type the exact project name "${project.name}" to confirm deleting its local folder.`);
    }
    if (isProtectedSystemPath(project.rootPath)) {
      throw new Error(
        `Safety guard blocked folder deletion: "${project.rootPath}" is a protected system or application directory. You can still remove this project from ShreyX without deleting files.`
      );
    }
  }

  // Delete database record first (cascades sessions/messages/schedules tied to this project)
  db.deleteProject(project.id);

  let deletedFiles = false;
  if (options.deleteFiles && fs.existsSync(project.rootPath)) {
    fs.rmSync(project.rootPath, { recursive: true, force: false });
    deletedFiles = true;
  }

  db.logAudit({
    projectId: project.id,
    sessionId: null,
    category: 'sandbox',
    action: deletedFiles ? 'delete_project_and_files' : 'remove_project_from_registry',
    outcome: 'success',
    details: { name: project.name, rootPath: project.rootPath, deletedFiles },
  });

  return {
    ok: true,
    deletedFiles,
    message: deletedFiles
      ? `Deleted project "${project.name}" and removed its primary folder from disk.`
      : `Removed "${project.name}" from ShreyX. Your local files remain untouched at ${project.rootPath}.`,
  };
}

export async function enrichProject(db: ShreyXDatabase, project: ProjectRecord): Promise<EnrichedProject> {
  const sessions = db.listSessions(project.id, { includeArchived: true });
  const activeSessions = sessions.filter((s) => !s.archived);
  const latestSessionTs = sessions[0]?.updatedAt ?? null;
  const lastActivityAt =
    [project.lastOpenedAt, latestSessionTs, project.updatedAt, project.createdAt]
      .filter((t): t is string => Boolean(t))
      .sort()
      .pop() ?? project.createdAt;

  const exists = fs.existsSync(project.rootPath);
  const [git, worktrees, secondaryFolderStatuses] = await Promise.all([
    exists
      ? getGitStatus(project.rootPath)
      : Promise.resolve<GitStatusSummary>({
          isGitRepo: false,
          branch: 'missing',
          clean: true,
          modified: [],
          untracked: [],
          staged: [],
          remoteOrigin: project.remoteUrl,
          remotes: [],
          hasCommits: false,
          hasCommitIdentity: false,
          authorName: null,
          authorEmail: null,
          lastCommit: null,
        }),
    exists ? listGitWorktrees(project.rootPath) : Promise.resolve<GitWorktreeInfo[]>([]),
    Promise.all(
      project.secondaryFolders.map(async (f): Promise<EnrichedProjectFolder> => {
        const folderExists = fs.existsSync(f.path);
        const folderGit = folderExists
          ? await getGitStatus(f.path)
          : {
              isGitRepo: false,
              branch: 'missing',
              clean: true,
              modified: [],
              untracked: [],
              staged: [],
              remoteOrigin: null,
              remotes: [],
              hasCommits: false,
              hasCommitIdentity: false,
              authorName: null,
              authorEmail: null,
              lastCommit: null,
            };
        return { ...f, exists: folderExists, git: folderGit };
      })
    ),
  ]);

  return {
    ...project,
    exists,
    sessionCount: sessions.length,
    activeSessionCount: activeSessions.length,
    lastActivityAt,
    git,
    worktrees,
    secondaryFolderStatuses,
  };
}
