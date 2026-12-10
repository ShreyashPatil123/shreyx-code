import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { isProtectedSystemPath } from './sandbox';

export interface LocalSnapshotRecord {
  id: string;
  projectId: string;
  label: string;
  createdAt: string;
  fileCount: number;
  totalBytes: number;
  gitBranch: string | null;
  gitRef: string | null;
  kind: 'manual' | 'auto_safety' | 'checkpoint';
}

interface SnapshotManifest extends LocalSnapshotRecord {
  files: Array<{
    relativePath: string;
    sha256: string;
    size: number;
  }>;
}

const SKIP_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  'build',
  '.next',
  '.nuxt',
  '.turbo',
  '.cache',
  '.venv',
  'venv',
  '__pycache__',
  'target',
  '.playwright-cli',
]);

const MAX_FILE_BYTES = 2 * 1024 * 1024; // 2 MB per file
const MAX_SNAPSHOT_FILES = 1200;
const MAX_SNAPSHOTS_PER_PROJECT = 30;

function getSnapshotsRoot(baseDir?: string): string {
  return path.resolve(baseDir ?? path.join(process.cwd(), 'data', 'snapshots'));
}

function getProjectSnapshotsDir(projectId: string, baseDir?: string): string {
  const safeId = projectId.replace(/[^a-zA-Z0-9_-]/g, '_');
  if (!safeId) throw new Error('Invalid project ID for snapshot storage.');
  return path.join(getSnapshotsRoot(baseDir), safeId);
}

function isConfinedInside(baseDir: string, targetPath: string): boolean {
  const baseResolved = path.resolve(baseDir);
  const targetResolved = path.resolve(targetPath);
  return targetResolved === baseResolved || targetResolved.startsWith(baseResolved + path.sep);
}

function walkProjectFiles(rootPath: string): string[] {
  const results: string[] = [];
  const resolvedRoot = path.resolve(rootPath);

  const visit = (dir: string) => {
    if (results.length >= MAX_SNAPSHOT_FILES) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (results.length >= MAX_SNAPSHOT_FILES) break;
      if (entry.isSymbolicLink()) continue;
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue;
        visit(fullPath);
      } else if (entry.isFile()) {
        try {
          const stat = fs.statSync(fullPath);
          if (stat.size <= MAX_FILE_BYTES) {
            const rel = path.relative(resolvedRoot, fullPath).split(path.sep).join('/');
            if (rel && !rel.startsWith('..') && !rel.startsWith('.git/')) {
              results.push(rel);
            }
          }
        } catch {
          // skip unreadable files
        }
      }
    }
  };

  visit(resolvedRoot);
  return results.sort();
}

/**
 * Captures a self-contained, recoverable local project snapshot outside the repository tree.
 * Works reliably even when Git has no commits yet or when no Git commit identity is configured.
 */
export function createLocalSnapshot(params: {
  projectId: string;
  rootPath: string;
  label: string;
  gitBranch?: string | null;
  gitRef?: string | null;
  kind?: LocalSnapshotRecord['kind'];
  snapshotsBaseDir?: string;
}): LocalSnapshotRecord {
  const resolvedRoot = path.resolve(params.rootPath);
  if (!fs.existsSync(resolvedRoot) || !fs.statSync(resolvedRoot).isDirectory()) {
    throw new Error(`Project directory does not exist: ${resolvedRoot}`);
  }

  const projectSnapDir = getProjectSnapshotsDir(params.projectId, params.snapshotsBaseDir);
  fs.mkdirSync(projectSnapDir, { recursive: true });

  const id = `snap_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
  const snapDir = path.join(projectSnapDir, id);
  const filesDir = path.join(snapDir, 'files');
  fs.mkdirSync(filesDir, { recursive: true });

  const relFiles = walkProjectFiles(resolvedRoot);
  const manifestFiles: SnapshotManifest['files'] = [];
  let totalBytes = 0;

  for (const rel of relFiles) {
    const srcPath = path.resolve(resolvedRoot, rel);
    if (!isConfinedInside(resolvedRoot, srcPath)) continue;
    const dstPath = path.resolve(filesDir, rel);
    if (!isConfinedInside(filesDir, dstPath)) continue;

    try {
      const buf = fs.readFileSync(srcPath);
      fs.mkdirSync(path.dirname(dstPath), { recursive: true });
      fs.writeFileSync(dstPath, buf);
      const sha256 = crypto.createHash('sha256').update(buf).digest('hex').slice(0, 16);
      manifestFiles.push({ relativePath: rel, sha256, size: buf.byteLength });
      totalBytes += buf.byteLength;
    } catch {
      // skip transient/locked files without aborting snapshot
    }
  }

  const manifest: SnapshotManifest = {
    id,
    projectId: params.projectId,
    label: params.label.trim().slice(0, 140) || 'Local checkpoint',
    createdAt: new Date().toISOString(),
    fileCount: manifestFiles.length,
    totalBytes,
    gitBranch: params.gitBranch ?? null,
    gitRef: params.gitRef ?? null,
    kind: params.kind ?? 'checkpoint',
    files: manifestFiles,
  };

  fs.writeFileSync(path.join(snapDir, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
  pruneOldSnapshots(projectSnapDir);

  const { files: _omit, ...record } = manifest;
  return record;
}

function pruneOldSnapshots(projectSnapDir: string): void {
  try {
    const entries = fs
      .readdirSync(projectSnapDir, { withFileTypes: true })
      .filter((e) => e.isDirectory() && e.name.startsWith('snap_'))
      .map((e) => e.name)
      .sort()
      .reverse();

    if (entries.length <= MAX_SNAPSHOTS_PER_PROJECT) return;
    for (const oldName of entries.slice(MAX_SNAPSHOTS_PER_PROJECT)) {
      fs.rmSync(path.join(projectSnapDir, oldName), { recursive: true, force: true });
    }
  } catch {
    // ignore cleanup failures
  }
}

export function listLocalSnapshots(projectId: string, snapshotsBaseDir?: string): LocalSnapshotRecord[] {
  const projectSnapDir = getProjectSnapshotsDir(projectId, snapshotsBaseDir);
  if (!fs.existsSync(projectSnapDir)) return [];

  const records: LocalSnapshotRecord[] = [];
  for (const entry of fs.readdirSync(projectSnapDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || !entry.name.startsWith('snap_')) continue;
    const manifestPath = path.join(projectSnapDir, entry.name, 'manifest.json');
    if (!fs.existsSync(manifestPath)) continue;
    try {
      const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as SnapshotManifest;
      records.push({
        id: parsed.id,
        projectId: parsed.projectId,
        label: parsed.label,
        createdAt: parsed.createdAt,
        fileCount: parsed.fileCount,
        totalBytes: parsed.totalBytes,
        gitBranch: parsed.gitBranch ?? null,
        gitRef: parsed.gitRef ?? null,
        kind: parsed.kind ?? 'checkpoint',
      });
    } catch {
      // skip corrupted manifest
    }
  }

  return records.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/**
 * Restores a previously captured snapshot into the project directory safely:
 * - Always creates an automatic pre-restore safety snapshot first so no user work is ever lost.
 * - Never touches `.git/` or `node_modules/`.
 * - Validates strict path confinement on every restored file.
 */
export function restoreLocalSnapshot(params: {
  projectId: string;
  rootPath: string;
  snapshotId: string;
  snapshotsBaseDir?: string;
}): { ok: boolean; restoredFiles: number; safetySnapshotId: string; message: string } {
  const resolvedRoot = path.resolve(params.rootPath);
  if (isProtectedSystemPath(resolvedRoot)) {
    throw new Error('Safety guard blocked snapshot restore on a protected system directory.');
  }
  if (!fs.existsSync(resolvedRoot) || !fs.statSync(resolvedRoot).isDirectory()) {
    throw new Error(`Project directory does not exist: ${resolvedRoot}`);
  }
  if (!/^snap_[a-zA-Z0-9_-]+$/.test(params.snapshotId)) {
    throw new Error('Invalid snapshot identifier.');
  }

  const projectSnapDir = getProjectSnapshotsDir(params.projectId, params.snapshotsBaseDir);
  const snapDir = path.resolve(projectSnapDir, params.snapshotId);
  if (!isConfinedInside(projectSnapDir, snapDir)) {
    throw new Error('Invalid snapshot path.');
  }
  const manifestPath = path.join(snapDir, 'manifest.json');
  const filesDir = path.join(snapDir, 'files');
  if (!fs.existsSync(manifestPath) || !fs.existsSync(filesDir)) {
    throw new Error(`Snapshot "${params.snapshotId}" not found.`);
  }

  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as SnapshotManifest;

  // Always preserve current working files in an automatic safety snapshot before restoring
  const safety = createLocalSnapshot({
    projectId: params.projectId,
    rootPath: resolvedRoot,
    label: `Auto-backup before restoring "${manifest.label}"`,
    kind: 'auto_safety',
    snapshotsBaseDir: params.snapshotsBaseDir,
  });

  let restoredFiles = 0;
  for (const fileEntry of manifest.files) {
    const rel = fileEntry.relativePath;
    if (!rel || rel.includes('..') || rel.startsWith('/') || rel.startsWith('.git/')) continue;
    const srcPath = path.resolve(filesDir, rel);
    const dstPath = path.resolve(resolvedRoot, rel);
    if (!isConfinedInside(filesDir, srcPath) || !isConfinedInside(resolvedRoot, dstPath)) continue;
    if (!fs.existsSync(srcPath)) continue;

    fs.mkdirSync(path.dirname(dstPath), { recursive: true });
    fs.copyFileSync(srcPath, dstPath);
    restoredFiles += 1;
  }

  return {
    ok: true,
    restoredFiles,
    safetySnapshotId: safety.id,
    message: `Restored ${restoredFiles} file(s) from "${manifest.label}". Pre-restore state saved as ${safety.id}.`,
  };
}
