import React, { useCallback, useEffect, useState } from 'react';
import { Copy, Download, FileText, RefreshCw, Send, Trash2 } from 'lucide-react';
import { api, type DebugLogClientEntry } from '../api/client';
import { Button } from './ui/Controls';

interface DebugLogsViewProps {
  onNotify: (msg: string, tone?: 'info' | 'error' | 'success') => void;
}

const LEVELS = [
  { id: 'all', label: 'All levels' },
  { id: 'error', label: 'Errors' },
  { id: 'warn', label: 'Warnings' },
  { id: 'info', label: 'Info' },
] as const;

const CATEGORIES = [
  { id: 'all', label: 'All categories' },
  { id: 'manual', label: 'Manual notes' },
  { id: 'test', label: 'Tests & commands' },
  { id: 'api', label: 'API' },
  { id: 'agent', label: 'Agent' },
  { id: 'provider', label: 'Providers' },
  { id: 'git', label: 'Git' },
  { id: 'project', label: 'Projects' },
  { id: 'client', label: 'Browser client' },
  { id: 'system', label: 'System' },
] as const;

function formatEntriesAsText(entries: DebugLogClientEntry[]): string {
  return entries
    .map((e) => {
      const line = `[${e.timestamp}] [${e.level.toUpperCase()}] [${e.source}/${e.category}] ${e.message}`;
      if (!e.details) return line;
      const details = typeof e.details === 'string' ? e.details : JSON.stringify(e.details);
      return `${line}\n  details: ${details}`;
    })
    .join('\n');
}

export const DebugLogsView: React.FC<DebugLogsViewProps> = ({ onNotify }) => {
  const [entries, setEntries] = useState<DebugLogClientEntry[]>([]);
  const [total, setTotal] = useState(0);
  const [sizeBytes, setSizeBytes] = useState(0);
  const [relativePath, setRelativePath] = useState('data/shreyx-debug.log');
  const [levelFilter, setLevelFilter] = useState<string>('all');
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [loading, setLoading] = useState(false);

  const [noteText, setNoteText] = useState('');
  const [noteLevel, setNoteLevel] = useState<'info' | 'warn' | 'error'>('info');
  const [savingNote, setSavingNote] = useState(false);

  const loadLogs = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.getDebugLogs({
        limit: 250,
        level: levelFilter,
        category: categoryFilter,
      });
      setEntries(res.entries);
      setTotal(res.total);
      setSizeBytes(res.sizeBytes);
      setRelativePath(res.relativePath);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to load diagnostic log.', 'error');
    } finally {
      setLoading(false);
    }
  }, [levelFilter, categoryFilter, onNotify]);

  useEffect(() => {
    void loadLogs();
  }, [loadLogs]);

  const handleAddNote = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = noteText.trim();
    if (!trimmed) return;
    setSavingNote(true);
    try {
      await api.appendDebugLog({
        level: noteLevel,
        source: 'manual',
        category: 'manual',
        message: trimmed,
        details: {
          viewport: typeof window !== 'undefined' ? `${window.innerWidth}x${window.innerHeight}` : null,
          path: typeof window !== 'undefined' ? window.location.pathname : null,
        },
      });
      setNoteText('');
      onNotify('Manual test note recorded to shreyx-debug.log.', 'success');
      await loadLogs();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to save note.', 'error');
    } finally {
      setSavingNote(false);
    }
  };

  const handleCopy = async () => {
    const text = formatEntriesAsText(entries);
    if (!text) {
      onNotify('No log entries to copy.', 'info');
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
      onNotify(`Copied ${entries.length} log entries.`, 'success');
    } catch {
      onNotify('Clipboard access blocked by browser.', 'error');
    }
  };

  const handleDownload = () => {
    const text = formatEntriesAsText(entries);
    const blob = new Blob([text || '(empty log)\n'], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `shreyx-debug-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.log`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const handleClear = async () => {
    try {
      await api.clearDebugLogs();
      onNotify('Diagnostic log cleared.', 'info');
      await loadLogs();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to clear log.', 'error');
    }
  };

  const levelColor = (level: DebugLogClientEntry['level']) => {
    if (level === 'error') return 'text-[var(--sx-danger)]';
    if (level === 'warn') return 'text-[var(--sx-warn)]';
    return 'text-[var(--sx-text-muted)]';
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-[16px] font-semibold tracking-tight text-[var(--sx-text-primary)]">
            Test &amp; Debug Log
          </h2>
          <p className="mt-0.5 text-[12.5px] text-[var(--sx-text-secondary)]">
            Captures API errors, agent tool &amp; test outputs, provider checks, browser exceptions, and manual test notes.
            Secrets and API keys are automatically redacted.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <Button variant="secondary" size="sm" onClick={() => void loadLogs()} disabled={loading}>
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
            Refresh
          </Button>
          <Button variant="secondary" size="sm" onClick={handleCopy}>
            <Copy className="h-3.5 w-3.5" aria-hidden="true" />
            Copy
          </Button>
          <Button variant="secondary" size="sm" onClick={handleDownload}>
            <Download className="h-3.5 w-3.5" aria-hidden="true" />
            Download
          </Button>
          <Button variant="secondary" size="sm" onClick={() => void handleClear()}>
            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
            Clear
          </Button>
        </div>
      </div>

      {/* Persistent File Summary */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] px-3.5 py-2.5 text-[12px]">
        <div className="flex items-center gap-2 text-[var(--sx-text-secondary)]">
          <FileText className="h-3.5 w-3.5 shrink-0 text-[var(--sx-text-muted)]" aria-hidden="true" />
          <span>Persisted on server:</span>
          <code className="font-mono text-[11.5px] text-[var(--sx-text-primary)]">{relativePath}</code>
        </div>
        <div className="font-mono text-[11px] text-[var(--sx-text-muted)]">
          {total} matching {total === 1 ? 'entry' : 'entries'} · {(sizeBytes / 1024).toFixed(1)} KB
        </div>
      </div>

      {/* Manual Test Note Composer */}
      <form
        onSubmit={handleAddNote}
        className="flex flex-col gap-2 rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] p-3 sm:flex-row sm:items-center"
      >
        <label htmlFor="manual-test-note" className="sr-only">
          Manual test note
        </label>
        <input
          id="manual-test-note"
          type="text"
          value={noteText}
          onChange={(e) => setNoteText(e.target.value)}
          placeholder="Record a manual test result, repro step, or observed bug..."
          className="h-8 min-w-0 flex-1 rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-surface)] px-2.5 text-[12.5px] text-[var(--sx-text-primary)] placeholder:text-[var(--sx-text-muted)] focus:border-[var(--sx-border-strong)] focus:outline-none"
        />
        <div className="flex items-center gap-2">
          <select
            aria-label="Note severity"
            value={noteLevel}
            onChange={(e) => setNoteLevel(e.target.value as 'info' | 'warn' | 'error')}
            className="h-8 rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-surface)] px-2 text-[12px] text-[var(--sx-text-primary)] focus:outline-none"
          >
            <option value="info">Note / Pass</option>
            <option value="warn">Warning</option>
            <option value="error">Bug / Fail</option>
          </select>
          <Button type="submit" variant="primary" size="sm" disabled={!noteText.trim() || savingNote}>
            <Send className="h-3.5 w-3.5" aria-hidden="true" />
            Log note
          </Button>
        </div>
      </form>

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-2">
        <select
          aria-label="Filter log level"
          value={levelFilter}
          onChange={(e) => setLevelFilter(e.target.value)}
          className="h-8 rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] px-2.5 text-[12px] text-[var(--sx-text-primary)] focus:outline-none"
        >
          {LEVELS.map((l) => (
            <option key={l.id} value={l.id}>
              {l.label}
            </option>
          ))}
        </select>

        <select
          aria-label="Filter log category"
          value={categoryFilter}
          onChange={(e) => setCategoryFilter(e.target.value)}
          className="h-8 rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] px-2.5 text-[12px] text-[var(--sx-text-primary)] focus:outline-none"
        >
          {CATEGORIES.map((c) => (
            <option key={c.id} value={c.id}>
              {c.label}
            </option>
          ))}
        </select>
      </div>

      {/* Entries Table / Feed */}
      <div className="overflow-hidden rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)]">
        {entries.length === 0 ? (
          <div className="px-4 py-10 text-center text-[12.5px] text-[var(--sx-text-muted)]">
            No log entries match the current filters.
          </div>
        ) : (
          <div className="max-h-[460px] divide-y divide-[var(--sx-border-subtle)] overflow-y-auto">
            {entries.map((entry) => (
              <div key={entry.id} className="px-3.5 py-2.5 text-[12px]">
                <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
                  <span className="font-mono text-[10.5px] text-[var(--sx-text-muted)]">
                    {entry.timestamp.replace('T', ' ').slice(0, 19)}
                  </span>
                  <span className={`font-mono text-[10.5px] font-medium uppercase ${levelColor(entry.level)}`}>
                    {entry.level}
                  </span>
                  <span className="font-mono text-[10.5px] text-[var(--sx-text-secondary)]">
                    {entry.source}/{entry.category}
                  </span>
                </div>
                <div className="mt-1 break-words text-[12.5px] text-[var(--sx-text-primary)]">{entry.message}</div>
                {entry.details && (
                  <pre className="mt-1.5 overflow-x-auto rounded bg-[var(--sx-surface)] px-2.5 py-1.5 font-mono text-[11px] leading-relaxed text-[var(--sx-text-secondary)]">
                    {typeof entry.details === 'string' ? entry.details : JSON.stringify(entry.details, null, 2)}
                  </pre>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
