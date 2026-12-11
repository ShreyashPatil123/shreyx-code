import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import {
  evaluateCommandPolicy,
  parseSafeCommandSegments,
  redactSecrets,
  resolveSpawnTarget,
  resolveWorkspacePath,
  validateProjectEnvVars,
} from './sandbox';

export interface BrowserPreviewEvent {
  sessionId: string;
  port: number | null;
  url: string;
  displayUrl: string;
  title: string;
  status: 'starting' | 'running' | 'stopped' | 'error';
  command?: string;
  cwd?: string;
  logs: string[];
  startedAt: string;
  error?: string;
}

interface ManagedPreviewEntry {
  sessionId: string;
  port: number;
  title: string;
  command: string;
  cwd: string;
  child: ChildProcess | null;
  staticServer: http.Server | null;
  logs: string[];
  startedAt: string;
  status: 'starting' | 'running' | 'stopped' | 'error';
  error?: string;
  waitPath: string;
}

const RESERVED_PORTS = new Set([3000]);
const MAX_CONCURRENT_SERVERS = 5;
const MAX_LOG_LINES = 200;

const STATIC_MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

/**
 * Strictly validates that a preview port is an unprivileged local TCP port (1024-65535)
 * and never ShreyX Code's own server port (3000).
 */
export function validatePreviewPort(rawPort: number | string): number | null {
  const num = typeof rawPort === 'number' ? rawPort : Number(String(rawPort).trim());
  if (!Number.isInteger(num) || num < 1024 || num > 65535 || RESERVED_PORTS.has(num)) {
    return null;
  }
  return num;
}

/**
 * Normalizes a local proxy path prefix for a given port.
 */
export function buildPreviewProxyUrl(port: number, waitPath = '/'): string {
  const cleanPath = waitPath.startsWith('/') ? waitPath : `/${waitPath}`;
  return `/api/preview-proxy/${port}${cleanPath}`;
}

/**
 * Rewrites root-relative asset/link attributes and injects a <base> tag into proxied HTML
 * so Vite, React, Next.js, FastAPI, Express, and static sites load seamlessly inside the iframe.
 */
export function rewritePreviewHtml(html: string, proxyBase: string): string {
  const baseNoSlash = proxyBase.replace(/\/+$/, '');
  const baseWithSlash = `${baseNoSlash}/`;

  // Rewrite root-relative src/href/action attributes (ignoring protocol-relative // and already-proxied paths)
  let out = html.replace(
    /\b(src|href|action)=(["'])\/(?!\/|api\/preview-proxy\/)([^"']*)\2/gi,
    (_m, attr, quote, rest) => `${attr}=${quote}${baseNoSlash}/${rest}${quote}`
  );

  // Inject <base> right after <head> if no <base> tag is present
  if (!/<base\b/i.test(out)) {
    if (/<head(\s[^>]*)?>/i.test(out)) {
      out = out.replace(/<head(\s[^>]*)?>/i, (m) => `${m}\n<base href="${baseWithSlash}" />`);
    } else {
      out = `<base href="${baseWithSlash}" />\n${out}`;
    }
  }
  return out;
}

/**
 * Rewrites root-relative ES module imports in Vite/dev JS bundles (e.g. `from "/src/main.tsx"` or `import("/@vite/client")`).
 */
export function rewritePreviewJs(js: string, proxyBase: string): string {
  const baseNoSlash = proxyBase.replace(/\/+$/, '');
  return js
    .replace(
      /(\bfrom\s+)(["'])\/(?!\/|api\/preview-proxy\/)([^"']+)\2/g,
      (_m, kw, quote, rest) => `${kw}${quote}${baseNoSlash}/${rest}${quote}`
    )
    .replace(
      /(\bimport\s*\(\s*)(["'])\/(?!\/|api\/preview-proxy\/)([^"']+)\2(\s*\))/g,
      (_m, pre, quote, rest, post) => `${pre}${quote}${baseNoSlash}/${rest}${quote}${post}`
    );
}

function findAvailablePort(preferredPort?: number): Promise<number> {
  const candidates: number[] = [];
  if (preferredPort && validatePreviewPort(preferredPort)) {
    candidates.push(preferredPort);
  }
  for (let p = 4173; p <= 4250; p += 1) {
    if (!RESERVED_PORTS.has(p) && !candidates.includes(p)) {
      candidates.push(p);
    }
  }

  return new Promise((resolve, reject) => {
    const tryNext = (idx: number) => {
      if (idx >= candidates.length) {
        // Fallback to OS ephemeral port on loopback
        const srv = net.createServer();
        srv.once('error', reject);
        srv.listen(0, '127.0.0.1', () => {
          const addr = srv.address();
          const chosen = typeof addr === 'object' && addr ? addr.port : 4321;
          srv.close(() => resolve(chosen));
        });
        return;
      }
      const candidate = candidates[idx];
      const srv = net.createServer();
      srv.once('error', () => tryNext(idx + 1));
      srv.listen(candidate, '127.0.0.1', () => {
        srv.close(() => resolve(candidate));
      });
    };
    tryNext(0);
  });
}

function probeLoopbackHttp(port: number, waitPath = '/'): Promise<boolean> {
  return new Promise((resolve) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: waitPath.startsWith('/') ? waitPath : `/${waitPath}`,
        method: 'GET',
        timeout: 1200,
      },
      (res) => {
        res.resume();
        resolve((res.statusCode ?? 0) > 0);
      }
    );
    req.on('error', () => resolve(false));
    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
    req.end();
  });
}

function extractDetectedLocalPort(text: string): number | null {
  const clean = text.replace(/\x1b\[[0-9;]*m/g, '');
  const match = /https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]):(\d{4,5})\b/i.exec(clean);
  if (!match) return null;
  return validatePreviewPort(Number(match[1]));
}

export class PreviewServerManager {
  private readonly entries = new Map<string, ManagedPreviewEntry>();

  constructor() {
    const cleanup = () => this.stopAll();
    process.once('exit', cleanup);
    process.once('SIGTERM', cleanup);
    process.once('SIGINT', cleanup);
  }

  getStatus(sessionId: string): BrowserPreviewEvent | null {
    const entry = this.entries.get(sessionId);
    if (!entry) return null;
    return this.toEvent(entry);
  }

  stopSession(sessionId: string): boolean {
    const entry = this.entries.get(sessionId);
    if (!entry) return false;
    this.terminateEntry(entry);
    this.entries.delete(sessionId);
    return true;
  }

  stopAll(): void {
    for (const entry of this.entries.values()) {
      this.terminateEntry(entry);
    }
    this.entries.clear();
  }

  private terminateEntry(entry: ManagedPreviewEntry): void {
    entry.status = 'stopped';
    if (entry.staticServer) {
      try {
        entry.staticServer.close();
      } catch {
        // ignore close errors
      }
      entry.staticServer = null;
    }
    if (entry.child && !entry.child.killed) {
      const child = entry.child;
      try {
        child.kill('SIGTERM');
      } catch {
        // ignore
      }
      setTimeout(() => {
        if (!child.killed) {
          try {
            child.kill('SIGKILL');
          } catch {
            // ignore
          }
        }
      }, 1500).unref();
      entry.child = null;
    }
  }

  private enforceCapacity(sessionId: string): void {
    if (this.entries.has(sessionId)) {
      this.stopSession(sessionId);
    }
    while (this.entries.size >= MAX_CONCURRENT_SERVERS) {
      const oldestKey = this.entries.keys().next().value;
      if (!oldestKey) break;
      this.stopSession(oldestKey);
    }
  }

  private appendLog(entry: ManagedPreviewEntry, rawChunk: string): void {
    const lines = redactSecrets(rawChunk)
      .replace(/\r/g, '\n')
      .split('\n')
      .map((l) => l.trimEnd())
      .filter((l) => l.length > 0);
    if (lines.length === 0) return;
    entry.logs.push(...lines);
    if (entry.logs.length > MAX_LOG_LINES) {
      entry.logs.splice(0, entry.logs.length - MAX_LOG_LINES);
    }
  }

  private toEvent(entry: ManagedPreviewEntry): BrowserPreviewEvent {
    const cleanPath = entry.waitPath.startsWith('/') ? entry.waitPath : `/${entry.waitPath}`;
    return {
      sessionId: entry.sessionId,
      port: entry.port,
      url: buildPreviewProxyUrl(entry.port, cleanPath),
      displayUrl: `http://localhost:${entry.port}${cleanPath}`,
      title: entry.title,
      status: entry.status,
      command: entry.command,
      cwd: entry.cwd,
      logs: entry.logs.slice(-60),
      startedAt: entry.startedAt,
      error: entry.error,
    };
  }

  /**
   * Starts a lightweight zero-dependency loopback static file server strictly confined to `staticDir`.
   */
  async startStaticPreview(params: {
    sessionId: string;
    workspaceRoot: string;
    relativeDirOrFile: string;
    title?: string;
    port?: number;
  }): Promise<BrowserPreviewEvent> {
    const absTarget = resolveWorkspacePath(params.workspaceRoot, params.relativeDirOrFile || '.');
    let serveRoot = absTarget;
    let initialPath = '/';
    if (fs.existsSync(absTarget) && fs.statSync(absTarget).isFile()) {
      serveRoot = path.dirname(absTarget);
      initialPath = `/${encodeURIComponent(path.basename(absTarget))}`;
    }
    if (!fs.existsSync(serveRoot) || !fs.statSync(serveRoot).isDirectory()) {
      throw new Error(`Preview directory "${params.relativeDirOrFile}" does not exist.`);
    }

    this.enforceCapacity(params.sessionId);
    const chosenPort = await findAvailablePort(params.port);
    const realRoot = fs.realpathSync(serveRoot);

    const server = http.createServer((req, res) => {
      const rawUrl = (req.url || '/').split('?')[0];
      let decoded = '/';
      try {
        decoded = decodeURIComponent(rawUrl);
      } catch {
        res.writeHead(400, { 'Content-Type': 'text/plain' });
        res.end('Bad Request');
        return;
      }
      const relReq = decoded.replace(/^\/+/, '') || 'index.html';
      let filePath = path.resolve(realRoot, relReq);
      if (filePath !== realRoot && !filePath.startsWith(realRoot + path.sep)) {
        res.writeHead(403, { 'Content-Type': 'text/plain' });
        res.end('Forbidden');
        return;
      }
      if (fs.existsSync(filePath) && fs.statSync(filePath).isDirectory()) {
        filePath = path.join(filePath, 'index.html');
      }
      if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
        // SPA fallback to index.html if present
        const spaFallback = path.join(realRoot, 'index.html');
        if (fs.existsSync(spaFallback) && fs.statSync(spaFallback).isFile()) {
          filePath = spaFallback;
        } else {
          res.writeHead(404, { 'Content-Type': 'text/plain' });
          res.end('Not Found');
          return;
        }
      }
      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, { 'Content-Type': STATIC_MIME_TYPES[ext] ?? 'application/octet-stream' });
      fs.createReadStream(filePath).pipe(res);
    });

    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(chosenPort, '127.0.0.1', () => resolve());
    });

    const entry: ManagedPreviewEntry = {
      sessionId: params.sessionId,
      port: chosenPort,
      title: params.title?.trim() || path.basename(serveRoot) || 'Static Preview',
      command: `static-server ${params.relativeDirOrFile || '.'} (port ${chosenPort})`,
      cwd: serveRoot,
      child: null,
      staticServer: server,
      logs: [`Serving ${serveRoot} at http://127.0.0.1:${chosenPort}${initialPath}`],
      startedAt: new Date().toISOString(),
      status: 'running',
      waitPath: initialPath,
    };
    this.entries.set(params.sessionId, entry);
    return this.toEvent(entry);
  }

  /**
   * Spawns a workspace-confined local dev server command (without a shell), polls until ready on loopback,
   * and returns the live BrowserPreviewEvent pointing at `/api/preview-proxy/:port/`.
   */
  async startCommandPreview(params: {
    sessionId: string;
    workspaceRoot: string;
    command: string;
    cwd?: string;
    port?: number;
    waitPath?: string;
    title?: string;
    envVars?: Record<string, string>;
    autoApproveSafeCommands?: boolean;
  }): Promise<BrowserPreviewEvent> {
    const resolvedCwd = params.cwd?.trim()
      ? resolveWorkspacePath(params.workspaceRoot, params.cwd.trim())
      : resolveWorkspacePath(params.workspaceRoot, '.');

    const policy = evaluateCommandPolicy(params.command, {
      autoApproveSafeCommands: params.autoApproveSafeCommands ?? true,
    });
    if (policy.action === 'deny') {
      throw new Error(`Preview command blocked by sandbox policy: ${policy.reason}`);
    }

    const segments = parseSafeCommandSegments(params.command);
    if (segments.length !== 1) {
      throw new Error('Preview server command must be a single direct command (without "&&" chains).');
    }
    const seg = segments[0];

    this.enforceCapacity(params.sessionId);
    const chosenPort = await findAvailablePort(params.port);

    const projectEnvCheck = params.envVars
      ? validateProjectEnvVars(params.envVars)
      : { valid: true as const, sanitized: {} };
    const safeProjectEnv = projectEnvCheck.valid ? projectEnvCheck.sanitized : {};

    const execEnv: NodeJS.ProcessEnv = {
      ...safeProjectEnv,
      PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin',
      HOME: process.env.HOME ?? '/tmp',
      NODE_ENV: safeProjectEnv.NODE_ENV ?? 'development',
      PORT: String(chosenPort),
      HOST: '127.0.0.1',
      BROWSER: 'none',
    };

    const waitPath = params.waitPath?.trim() || '/';
    const entry: ManagedPreviewEntry = {
      sessionId: params.sessionId,
      port: chosenPort,
      title: params.title?.trim() || path.basename(resolvedCwd) || 'Live App Preview',
      command: params.command,
      cwd: resolvedCwd,
      child: null,
      staticServer: null,
      logs: [`$ ${params.command} (cwd: ${resolvedCwd}, PORT=${chosenPort})`],
      startedAt: new Date().toISOString(),
      status: 'starting',
      waitPath,
    };

    const spawnTarget = resolveSpawnTarget(seg.binary, seg.args);
    const child = spawn(spawnTarget.command, spawnTarget.args, {
      cwd: resolvedCwd,
      env: execEnv,
      shell: false,
      windowsHide: spawnTarget.windowsHide,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    entry.child = child;
    this.entries.set(params.sessionId, entry);

    let exitedEarly: { code: number | null; signal: NodeJS.Signals | null } | null = null;
    let spawnError: Error | null = null;

    const handleChunk = (buf: Buffer) => {
      const text = buf.toString('utf8');
      this.appendLog(entry, text);
      // If dev server bound to a specific port in logs (e.g. Vite 5173 or FastAPI 8000), follow it automatically
      const detected = extractDetectedLocalPort(text);
      if (detected && detected !== entry.port) {
        entry.port = detected;
      }
    };

    child.stdout?.on('data', handleChunk);
    child.stderr?.on('data', handleChunk);
    child.on('error', (err) => {
      spawnError = err;
      this.appendLog(entry, `Spawn error: ${err.message}`);
    });
    child.on('exit', (code, signal) => {
      exitedEarly = { code, signal };
      if (entry.status !== 'stopped') {
        entry.status = 'error';
        entry.error = `Preview process exited (code ${code ?? 'null'}${signal ? `, signal ${signal}` : ''}).`;
      }
      this.appendLog(entry, `Process exited with code ${code ?? 'null'}`);
    });

    // Wait up to 20 seconds for the server to accept HTTP connections on loopback
    const deadline = Date.now() + 20000;
    let ready = false;
    while (Date.now() < deadline) {
      if (spawnError) {
        entry.status = 'error';
        entry.error = (spawnError as Error).message;
        break;
      }
      if (exitedEarly) {
        break;
      }
      const ok = await probeLoopbackHttp(entry.port, waitPath);
      if (ok) {
        ready = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 400));
    }

    if (ready && !exitedEarly && !spawnError) {
      entry.status = 'running';
      return this.toEvent(entry);
    }

    if (!exitedEarly && !spawnError) {
      // Process is still alive but didn't answer HTTP within 20s — keep running so user can watch logs/reload
      entry.status = 'running';
      entry.logs.push(`Server started (still warming up on port ${entry.port}). Click reload in the Browser pane if needed.`);
      return this.toEvent(entry);
    }

    const tail = entry.logs.slice(-12).join('\n');
    throw new Error(
      `Preview server failed to start: ${entry.error || 'exited unexpectedly'}.\nRecent output:\n${tail}`
    );
  }
}

export const previewServerManager = new PreviewServerManager();
