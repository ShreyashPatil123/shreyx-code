import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { redactSecrets } from './sandbox';

export type DebugLogLevel = 'info' | 'warn' | 'error';
export type DebugLogSource = 'server' | 'client' | 'agent' | 'manual';
export type DebugLogCategory =
  | 'api'
  | 'agent'
  | 'test'
  | 'provider'
  | 'git'
  | 'project'
  | 'client'
  | 'manual'
  | 'system';

export interface DebugLogEntry {
  id: string;
  timestamp: string;
  level: DebugLogLevel;
  source: DebugLogSource;
  category: DebugLogCategory;
  message: string;
  details: Record<string, unknown> | string | null;
}

export interface DebugLogInput {
  level?: DebugLogLevel;
  source?: DebugLogSource;
  category?: DebugLogCategory;
  message: string;
  details?: unknown;
}

const VALID_LEVELS = new Set<DebugLogLevel>(['info', 'warn', 'error']);
const VALID_SOURCES = new Set<DebugLogSource>(['server', 'client', 'agent', 'manual']);
const VALID_CATEGORIES = new Set<DebugLogCategory>([
  'api',
  'agent',
  'test',
  'provider',
  'git',
  'project',
  'client',
  'manual',
  'system',
]);

const SENSITIVE_KEY_PATTERN = /(api[_-]?key|token|secret|password|passwd|authorization|cookie|credential|private[_-]?key)/i;

const EXTRA_SECRET_PATTERNS: RegExp[] = [
  /\bgsk_[A-Za-z0-9_-]{12,}\b/g,
  /\bAIza[0-9A-Za-z_-]{20,}\b/g,
  /\bsk-(?:proj-|or-v1-)?[A-Za-z0-9_-]{16,}\b/g,
  /\bgh[pousr]_[A-Za-z0-9_]{16,}\b/g,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{12,}/gi,
];

export function sanitizeLogString(raw: string, maxLen = 2000): string {
  let clean = redactSecrets(raw);
  for (const rx of EXTRA_SECRET_PATTERNS) {
    clean = clean.replace(rx, '[REDACTED]');
  }
  if (clean.length > maxLen) {
    return `${clean.slice(0, maxLen)}… [truncated]`;
  }
  return clean;
}

function sanitizeDetailsValue(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return null;
  if (depth > 4) return '[max-depth]';
  if (typeof value === 'string') return sanitizeLogString(value, 1500);
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (Array.isArray(value)) {
    return value.slice(0, 30).map((item) => sanitizeDetailsValue(item, depth + 1));
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    const entries = Object.entries(value as Record<string, unknown>).slice(0, 40);
    for (const [k, v] of entries) {
      if (SENSITIVE_KEY_PATTERN.test(k)) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = sanitizeDetailsValue(v, depth + 1);
      }
    }
    return out;
  }
  return sanitizeLogString(String(value), 500);
}

export function normalizeDebugLevel(val: unknown): DebugLogLevel {
  return typeof val === 'string' && VALID_LEVELS.has(val as DebugLogLevel) ? (val as DebugLogLevel) : 'info';
}

export function normalizeDebugSource(val: unknown): DebugLogSource {
  return typeof val === 'string' && VALID_SOURCES.has(val as DebugLogSource) ? (val as DebugLogSource) : 'server';
}

export function normalizeDebugCategory(val: unknown): DebugLogCategory {
  return typeof val === 'string' && VALID_CATEGORIES.has(val as DebugLogCategory)
    ? (val as DebugLogCategory)
    : 'system';
}

/**
 * Persistent, secret-redacted JSONL diagnostic logger written to data/shreyx-debug.log.
 * Captures API errors, agent/tool test runs, provider checks, frontend exceptions, and manual test notes.
 */
export class DebugLogger {
  private readonly filePath: string;
  private readonly maxEntries: number;
  private readonly maxBytes: number;

  constructor(filePath: string, options?: { maxEntries?: number; maxBytes?: number }) {
    this.filePath = path.resolve(filePath);
    this.maxEntries = options?.maxEntries ?? 1200;
    this.maxBytes = options?.maxBytes ?? 1_500_000;
    const dir = path.dirname(this.filePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }

  getFilePath(): string {
    return this.filePath;
  }

  log(input: DebugLogInput): DebugLogEntry {
    const cleanMessage = sanitizeLogString(String(input.message || '').trim() || '(empty log message)', 2000);
    let cleanDetails: Record<string, unknown> | string | null = null;

    if (input.details !== undefined && input.details !== null) {
      const sanitized = sanitizeDetailsValue(input.details);
      if (typeof sanitized === 'string') {
        cleanDetails = sanitized;
      } else if (typeof sanitized === 'object' && sanitized !== null && !Array.isArray(sanitized)) {
        cleanDetails = sanitized as Record<string, unknown>;
      } else {
        cleanDetails = { value: sanitized };
      }
    }

    const entry: DebugLogEntry = {
      id: `log_${crypto.randomBytes(6).toString('hex')}`,
      timestamp: new Date().toISOString(),
      level: normalizeDebugLevel(input.level),
      source: normalizeDebugSource(input.source),
      category: normalizeDebugCategory(input.category),
      message: cleanMessage,
      details: cleanDetails,
    };

    try {
      fs.appendFileSync(this.filePath, `${JSON.stringify(entry)}\n`, 'utf-8');
      this.trimIfNeeded();
    } catch {
      // Never crash the server if log disk write fails
    }

    return entry;
  }

  readLogs(filters?: {
    limit?: number;
    level?: DebugLogLevel | 'all';
    category?: DebugLogCategory | 'all';
  }): {
    entries: DebugLogEntry[];
    total: number;
    filePath: string;
    sizeBytes: number;
  } {
    const limit = Math.max(1, Math.min(filters?.limit ?? 250, 1000));
    if (!fs.existsSync(this.filePath)) {
      return { entries: [], total: 0, filePath: this.filePath, sizeBytes: 0 };
    }

    try {
      const stat = fs.statSync(this.filePath);
      const raw = fs.readFileSync(this.filePath, 'utf-8');
      const lines = raw.split('\n').filter((line) => line.trim().length > 0);
      const parsed: DebugLogEntry[] = [];
      for (const line of lines) {
        try {
          const item = JSON.parse(line) as DebugLogEntry;
          if (item && typeof item.message === 'string') {
            parsed.push(item);
          }
        } catch {
          // Ignore malformed line
        }
      }

      const filtered = parsed.filter((item) => {
        if (filters?.level && filters.level !== 'all' && item.level !== filters.level) return false;
        if (filters?.category && filters.category !== 'all' && item.category !== filters.category) return false;
        return true;
      });

      const newestFirst = filtered.reverse().slice(0, limit);
      return {
        entries: newestFirst,
        total: filtered.length,
        filePath: this.filePath,
        sizeBytes: stat.size,
      };
    } catch {
      return { entries: [], total: 0, filePath: this.filePath, sizeBytes: 0 };
    }
  }

  clearLogs(): void {
    try {
      fs.writeFileSync(this.filePath, '', 'utf-8');
    } catch {
      // Ignore write error
    }
  }

  private trimIfNeeded(): void {
    try {
      const stat = fs.statSync(this.filePath);
      if (stat.size <= this.maxBytes) return;
      const lines = fs
        .readFileSync(this.filePath, 'utf-8')
        .split('\n')
        .filter((line) => line.trim().length > 0);
      const keep = lines.slice(-Math.floor(this.maxEntries * 0.8));
      fs.writeFileSync(this.filePath, `${keep.join('\n')}\n`, 'utf-8');
    } catch {
      // Best-effort rotation
    }
  }
}

export function formatDebugLogsAsText(entries: DebugLogEntry[]): string {
  return entries
    .map((e) => {
      const header = `[${e.timestamp}] [${e.level.toUpperCase()}] [${e.source}/${e.category}] ${e.message}`;
      if (!e.details) return header;
      const detailStr = typeof e.details === 'string' ? e.details : JSON.stringify(e.details);
      return `${header}\n  details: ${detailStr}`;
    })
    .join('\n');
}
