import React, { useRef, useState } from 'react';
import {
  CornerDownLeft,
  MoreHorizontal,
  PanelBottom,
  PanelRight,
  Terminal as TerminalIcon,
  Trash2,
} from 'lucide-react';
import { api } from '../api/client';
import { ActionMenu } from './ui/Controls';

export interface TerminalEntry {
  id: string;
  command: string;
  output: string;
  ok: boolean;
  durationMs?: number;
}

interface TerminalPaneProps {
  projectId: string;
  sessionId: string;
  entries: TerminalEntry[];
  onAddEntry: (entry: TerminalEntry) => void;
  onClearEntries: () => void;
  onAfterCommand: () => void;
  onApprovalRequired?: () => void;
  dockPosition: 'right' | 'bottom';
  onToggleDockPosition: () => void;
}

export const TerminalPane: React.FC<TerminalPaneProps> = ({
  projectId,
  sessionId,
  entries,
  onAddEntry,
  onClearEntries,
  onAfterCommand,
  onApprovalRequired,
  dockPosition,
  onToggleDockPosition,
}) => {
  const [command, setCommand] = useState('');
  const [running, setRunning] = useState(false);
  const [historyIndex, setHistoryIndex] = useState(-1);
  const scrollRef = useRef<HTMLDivElement>(null);

  const execute = async (cmdText: string) => {
    const trimmed = cmdText.trim();
    if (!trimmed || running) return;
    setRunning(true);
    setCommand('');
    setHistoryIndex(-1);
    try {
      const res = await api.runTerminalCommand(projectId, sessionId, trimmed);
      onAddEntry({
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        command: trimmed,
        output: res.output || (res.approvalRequired ? 'Paused — waiting for your permission above.' : '(no output)'),
        ok: res.ok,
        durationMs: res.durationMs,
      });
      if (res.approvalRequired) {
        onApprovalRequired?.();
      }
      onAfterCommand();
    } catch (err) {
      onAddEntry({
        id: `${Date.now()}-err`,
        command: trimmed,
        output: err instanceof Error ? err.message : 'Command failed',
        ok: false,
      });
    } finally {
      setRunning(false);
      window.setTimeout(() => {
        scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' });
      }, 40);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowUp' && entries.length > 0) {
      e.preventDefault();
      const nextIdx = historyIndex < 0 ? entries.length - 1 : Math.max(0, historyIndex - 1);
      setHistoryIndex(nextIdx);
      setCommand(entries[nextIdx].command);
    } else if (e.key === 'ArrowDown' && historyIndex >= 0) {
      e.preventDefault();
      if (historyIndex >= entries.length - 1) {
        setHistoryIndex(-1);
        setCommand('');
      } else {
        const nextIdx = historyIndex + 1;
        setHistoryIndex(nextIdx);
        setCommand(entries[nextIdx].command);
      }
    }
  };

  return (
    <div className="flex h-full flex-col bg-[var(--sx-canvas)]">
      {/* Terminal Header */}
      <div className="flex items-center justify-between gap-2 border-b border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] px-3 py-1.5">
        <div className="flex items-center gap-2">
          <TerminalIcon className="h-3.5 w-3.5 text-[var(--sx-text-muted)]" aria-hidden="true" />
          <span className="text-[12px] font-medium text-[var(--sx-text-primary)]">Terminal</span>
          <span className="font-mono text-[10.5px] text-[var(--sx-text-muted)]">workspace-confined</span>
        </div>

        <ActionMenu
          trigger={<MoreHorizontal className="h-3.5 w-3.5" aria-hidden="true" />}
          triggerLabel="Terminal actions"
          triggerClassName="inline-flex h-7 w-7 items-center justify-center rounded-[var(--sx-radius-sm)] text-[var(--sx-text-muted)] hover:bg-[var(--sx-hover)] hover:text-[var(--sx-text-primary)]"
          sections={[
            {
              id: 'term-layout',
              label: 'Terminal',
              items: [
                {
                  id: 'toggle-dock',
                  label: dockPosition === 'right' ? 'Dock at bottom' : 'Dock on right',
                  icon: dockPosition === 'right' ? PanelBottom : PanelRight,
                  onSelect: onToggleDockPosition,
                },
                {
                  id: 'clear',
                  label: 'Clear output',
                  icon: Trash2,
                  disabled: entries.length === 0,
                  onSelect: onClearEntries,
                },
              ],
            },
          ]}
        />
      </div>

      {/* Output Stream */}
      <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto p-3 font-mono text-[12px] leading-[1.55]">
        {entries.length === 0 ? (
          <div className="text-[var(--sx-text-muted)]">
            Non-harmful workspace commands run immediately. Harmful or destructive commands pause for on-screen permission.
          </div>
        ) : (
          <div className="space-y-3">
            {entries.map((entry) => (
              <div key={entry.id}>
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-[var(--sx-text-primary)]">
                    <span className={entry.ok ? 'text-[var(--sx-success)]' : 'text-[var(--sx-danger)]'}>$</span>
                    <span>{entry.command}</span>
                  </div>
                  {entry.durationMs !== undefined && (
                    <span className="text-[10.5px] text-[var(--sx-text-muted)] tabular-nums">{entry.durationMs}ms</span>
                  )}
                </div>
                <pre className="mt-1 whitespace-pre-wrap break-words text-[11.5px] text-[var(--sx-text-secondary)]">
                  {entry.output}
                </pre>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Command Input Line */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void execute(command);
        }}
        className="flex items-center gap-2 border-t border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] px-3 py-2"
      >
        <span className="font-mono text-[12px] text-[var(--sx-text-muted)]">$</span>
        <input
          type="text"
          value={command}
          onChange={(e) => setCommand(e.target.value)}
          onKeyDown={handleKeyDown}
          disabled={running}
          placeholder={running ? 'Running command...' : 'Enter shell command (↑/↓ for history)...'}
          className="flex-1 bg-transparent font-mono text-[12px] text-[var(--sx-text-primary)] placeholder:text-[var(--sx-text-muted)] focus:outline-none"
        />
        <button
          type="submit"
          disabled={!command.trim() || running}
          aria-label="Run command"
          className="inline-flex items-center gap-1 rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] px-2 py-1 text-[11px] text-[var(--sx-text-secondary)] hover:bg-[var(--sx-hover)] hover:text-[var(--sx-text-primary)] disabled:opacity-40"
        >
          <CornerDownLeft className="h-3 w-3" aria-hidden="true" />
          Run
        </button>
      </form>
    </div>
  );
};
