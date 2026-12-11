import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { recognizeScreen, type OcrResult } from './ocrService';

const execFileAsync = promisify(execFile);

export type BrowserControlMode = 'manual' | 'auto';

export interface BrowserSessionFrame {
  sessionId: string;
  alive: boolean;
  controlMode: BrowserControlMode;
  url: string;
  title: string;
  screenshotBase64: string | null;
  updatedAt: string;
  error?: string;
}

export interface BrowserObservation {
  ok: boolean;
  url: string;
  title: string;
  snapshot: string;
  refs: Record<string, { role?: string; name?: string }>;
  ocr?: OcrResult | null;
  screenshotBase64?: string | null;
  error?: string;
}

let cachedBinary: { cmd: string; isCmdShim: boolean } | null = null;
const sessionControlModes = new Map<string, BrowserControlMode>();
const sessionLastFrames = new Map<string, BrowserSessionFrame>();

function sanitizeSessionName(sessionId: string): string {
  const cleaned = (sessionId || 'default').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 48);
  return `sx_${cleaned || 'default'}`;
}

function resolveAgentBrowserBinary(): { cmd: string; isCmdShim: boolean } {
  if (cachedBinary) return cachedBinary;
  if (process.platform === 'win32') {
    const candidates: string[] = [];
    if (process.env.APPDATA) {
      candidates.push(
        path.join(process.env.APPDATA, 'npm', 'node_modules', 'agent-browser', 'bin', 'agent-browser-win32-x64.exe')
      );
    }
    candidates.push(
      path.join(os.homedir(), 'AppData', 'Roaming', 'npm', 'node_modules', 'agent-browser', 'bin', 'agent-browser-win32-x64.exe')
    );
    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) {
        cachedBinary = { cmd: candidate, isCmdShim: false };
        return cachedBinary;
      }
    }
    cachedBinary = { cmd: 'agent-browser.cmd', isCmdShim: true };
    return cachedBinary;
  }
  cachedBinary = { cmd: 'agent-browser', isCmdShim: false };
  return cachedBinary;
}

export function validateBrowserNavigationUrl(rawInput: string): { ok: true; url: string } | { ok: false; error: string } {
  const trimmed = (rawInput || '').trim();
  if (!trimmed) return { ok: false, error: 'URL cannot be empty.' };
  if (/^(javascript|data|vbscript|file|blob):/i.test(trimmed)) {
    return { ok: false, error: 'Blocked unsafe URL scheme.' };
  }
  let candidate = trimmed;
  if (/^:\d{4,5}(\/.*)?$/.test(candidate)) {
    candidate = `http://localhost${candidate}`;
  } else if (!/^https?:\/\//i.test(candidate)) {
    candidate = `http://${candidate}`;
  }
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { ok: false, error: 'Only http:// and https:// URLs are allowed.' };
    }
    const host = parsed.hostname.toLowerCase();
    if (host === '169.254.169.254' || host === 'metadata.google.internal') {
      return { ok: false, error: 'Blocked cloud metadata endpoint.' };
    }
    return { ok: true, url: parsed.toString() };
  } catch {
    return { ok: false, error: 'Invalid URL format.' };
  }
}

export function getBrowserControlMode(sessionId: string): BrowserControlMode {
  return sessionControlModes.get(sessionId) ?? 'manual';
}

export function setBrowserControlMode(sessionId: string, mode: BrowserControlMode): BrowserControlMode {
  sessionControlModes.set(sessionId, mode);
  const existing = sessionLastFrames.get(sessionId);
  if (existing) {
    sessionLastFrames.set(sessionId, { ...existing, controlMode: mode });
  }
  return mode;
}

export function getCachedBrowserFrame(sessionId: string): BrowserSessionFrame | null {
  return sessionLastFrames.get(sessionId) ?? null;
}

export async function runAgentBrowser(
  sessionId: string,
  args: string[],
  timeoutMs = 20_000
): Promise<{ ok: boolean; stdout: string; stderr: string; durationMs: number }> {
  const start = Date.now();
  const bin = resolveAgentBrowserBinary();
  const sessName = sanitizeSessionName(sessionId);
  const fullArgs = ['--session', sessName, ...args];

  try {
    const { stdout, stderr } = await execFileAsync(bin.cmd, fullArgs, {
      windowsHide: true,
      shell: bin.isCmdShim,
      timeout: timeoutMs,
      maxBuffer: 8 * 1024 * 1024,
    });
    return {
      ok: true,
      stdout: String(stdout ?? ''),
      stderr: String(stderr ?? ''),
      durationMs: Date.now() - start,
    };
  } catch (err: unknown) {
    const e = err as { stdout?: string; stderr?: string; message?: string };
    return {
      ok: false,
      stdout: String(e.stdout ?? ''),
      stderr: String(e.stderr || e.message || 'agent-browser failed'),
      durationMs: Date.now() - start,
    };
  }
}

export async function captureBrowserScreenshot(sessionId: string): Promise<{
  ok: boolean;
  buffer: Buffer | null;
  base64: string | null;
  error?: string;
}> {
  const tmpFile = path.join(os.tmpdir(), `sx_shot_${sanitizeSessionName(sessionId)}_${Date.now()}.png`);
  try {
    const res = await runAgentBrowser(sessionId, ['screenshot', tmpFile], 15_000);
    if (!res.ok || !fs.existsSync(tmpFile)) {
      return { ok: false, buffer: null, base64: null, error: res.stderr || 'Screenshot failed' };
    }
    const buf = fs.readFileSync(tmpFile);
    return {
      ok: true,
      buffer: buf,
      base64: `data:image/png;base64,${buf.toString('base64')}`,
    };
  } finally {
    try {
      if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
    } catch {
      // ignore cleanup error
    }
  }
}

export async function getBrowserUrlAndTitle(sessionId: string): Promise<{ url: string; title: string }> {
  const [urlRes, titleRes] = await Promise.all([
    runAgentBrowser(sessionId, ['get', 'url'], 6000),
    runAgentBrowser(sessionId, ['get', 'title'], 6000),
  ]);
  return {
    url: urlRes.ok ? urlRes.stdout.split(/\r?\n/)[0]?.trim() || '' : '',
    title: titleRes.ok ? titleRes.stdout.split(/\r?\n/)[0]?.trim() || '' : '',
  };
}

export async function refreshBrowserFrame(sessionId: string): Promise<BrowserSessionFrame> {
  const [meta, shot] = await Promise.all([
    getBrowserUrlAndTitle(sessionId),
    captureBrowserScreenshot(sessionId),
  ]);
  const frame: BrowserSessionFrame = {
    sessionId,
    alive: Boolean(meta.url || shot.ok),
    controlMode: getBrowserControlMode(sessionId),
    url: meta.url,
    title: meta.title,
    screenshotBase64: shot.base64,
    updatedAt: new Date().toISOString(),
    error: !shot.ok ? shot.error : undefined,
  };
  sessionLastFrames.set(sessionId, frame);
  return frame;
}

export async function resizeBrowserViewport(
  sessionId: string,
  width: number,
  height: number
): Promise<BrowserSessionFrame> {
  const w = Math.max(320, Math.min(2560, Math.round(width)));
  const h = Math.max(320, Math.min(1800, Math.round(height)));
  await runAgentBrowser(sessionId, ['set', 'viewport', String(w), String(h)], 8000);
  return refreshBrowserFrame(sessionId);
}

export async function openBrowserUrl(
  sessionId: string,
  rawUrl: string,
  mode?: BrowserControlMode,
  viewport?: { width: number; height: number }
): Promise<BrowserSessionFrame> {
  const check = validateBrowserNavigationUrl(rawUrl);
  if (!check.ok) {
    const errFrame: BrowserSessionFrame = {
      sessionId,
      alive: false,
      controlMode: getBrowserControlMode(sessionId),
      url: rawUrl,
      title: '',
      screenshotBase64: null,
      updatedAt: new Date().toISOString(),
      error: check.error,
    };
    sessionLastFrames.set(sessionId, errFrame);
    return errFrame;
  }

  if (mode) setBrowserControlMode(sessionId, mode);
  if (viewport && viewport.width > 0 && viewport.height > 0) {
    const w = Math.max(320, Math.min(2560, Math.round(viewport.width)));
    const h = Math.max(320, Math.min(1800, Math.round(viewport.height)));
    await runAgentBrowser(sessionId, ['set', 'viewport', String(w), String(h)], 6000).catch(() => {});
  }
  const openRes = await runAgentBrowser(sessionId, ['open', check.url], 25_000);
  if (!openRes.ok) {
    const errFrame: BrowserSessionFrame = {
      sessionId,
      alive: false,
      controlMode: getBrowserControlMode(sessionId),
      url: check.url,
      title: '',
      screenshotBase64: null,
      updatedAt: new Date().toISOString(),
      error: openRes.stderr || 'Failed to open URL in browser.',
    };
    sessionLastFrames.set(sessionId, errFrame);
    return errFrame;
  }

  return refreshBrowserFrame(sessionId);
}

/**
 * Observes the active browser page: runs fast DOM snapshot first,
 * and automatically invokes lazy OCR on the screenshot when DOM text is sparse or includeOcr=true.
 */
export async function observeBrowserPage(
  sessionId: string,
  options?: { includeOcr?: boolean }
): Promise<BrowserObservation> {
  const [snapRes, meta] = await Promise.all([
    runAgentBrowser(sessionId, ['snapshot', '--json', '--compact'], 15_000),
    getBrowserUrlAndTitle(sessionId),
  ]);

  let snapshotText = '';
  let refs: Record<string, { role?: string; name?: string }> = {};
  let originUrl = meta.url;

  if (snapRes.ok && snapRes.stdout.trim()) {
    try {
      const parsed = JSON.parse(snapRes.stdout.trim()) as {
        data?: {
          snapshot?: string;
          refs?: Record<string, { role?: string; name?: string }>;
          origin?: string;
        };
      };
      snapshotText = parsed.data?.snapshot ?? snapRes.stdout.trim();
      refs = parsed.data?.refs ?? {};
      if (parsed.data?.origin) originUrl = parsed.data.origin;
    } catch {
      snapshotText = snapRes.stdout.trim();
    }
  }

  const domLooksSparse = snapshotText.replace(/\s+/g, '').length < 60;
  const needOcr = Boolean(options?.includeOcr || domLooksSparse);

  let ocr: OcrResult | null = null;
  const shot = await captureBrowserScreenshot(sessionId);
  if (needOcr && shot.buffer) {
    ocr = await recognizeScreen(shot.buffer);
  }

  sessionLastFrames.set(sessionId, {
    sessionId,
    alive: Boolean(originUrl || shot.ok),
    controlMode: getBrowserControlMode(sessionId),
    url: originUrl,
    title: meta.title,
    screenshotBase64: shot.base64,
    updatedAt: new Date().toISOString(),
  });

  return {
    ok: snapRes.ok || shot.ok,
    url: originUrl,
    title: meta.title,
    snapshot: snapshotText.slice(0, 12_000),
    refs,
    ocr,
    screenshotBase64: shot.base64,
    error: !snapRes.ok && !shot.ok ? snapRes.stderr || shot.error : undefined,
  };
}

export async function performManualBrowserInput(
  sessionId: string,
  input: {
    action: 'click_xy' | 'scroll' | 'type' | 'press' | 'back' | 'reload';
    x?: number;
    y?: number;
    deltaY?: number;
    text?: string;
    key?: string;
  }
): Promise<BrowserSessionFrame> {
  setBrowserControlMode(sessionId, 'manual');

  switch (input.action) {
    case 'click_xy': {
      const x = Math.max(0, Math.round(Number(input.x ?? 0)));
      const y = Math.max(0, Math.round(Number(input.y ?? 0)));
      await runAgentBrowser(sessionId, ['mouse', 'move', String(x), String(y)], 8000);
      await runAgentBrowser(sessionId, ['mouse', 'down', 'left'], 8000);
      await runAgentBrowser(sessionId, ['mouse', 'up', 'left'], 8000);
      break;
    }
    case 'scroll': {
      const dy = Math.round(Number(input.deltaY ?? 300));
      const dir = dy >= 0 ? 'down' : 'up';
      await runAgentBrowser(sessionId, ['scroll', dir, String(Math.abs(dy))], 8000);
      break;
    }
    case 'type': {
      if (input.text) {
        await runAgentBrowser(sessionId, ['keyboard', 'inserttext', input.text], 8000);
      }
      break;
    }
    case 'press': {
      if (input.key) {
        await runAgentBrowser(sessionId, ['press', input.key], 8000);
      }
      break;
    }
    case 'back':
      await runAgentBrowser(sessionId, ['back'], 10_000);
      break;
    case 'reload':
      await runAgentBrowser(sessionId, ['reload'], 12_000);
      break;
  }

  return refreshBrowserFrame(sessionId);
}

export async function closeBrowserSession(sessionId: string): Promise<void> {
  sessionControlModes.delete(sessionId);
  sessionLastFrames.delete(sessionId);
  await runAgentBrowser(sessionId, ['close'], 5000).catch(() => {});
}
