import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Bot,
  CalendarClock,
  Cpu,
  FileCode2,
  FolderGit2,
  History,
  Home,
  Palette,
  Plug,
  Plus,
  Search,
  Settings,
  SlidersHorizontal,
  TerminalSquare,
  X,
} from 'lucide-react';
import type { RoutingMode, SessionRecord, ShreyXTheme } from '../core/types';
import type { EnrichedProjectClient, WorkspaceFileEntry } from '../api/client';

export type NavSection =
  | 'home'
  | 'session'
  | 'projects'
  | 'schedules'
  | 'agents'
  | 'models'
  | 'connections'
  | 'settings';

interface CommandItem {
  id: string;
  group: 'Actions' | 'Projects' | 'Navigation' | 'Themes' | 'Routing Mode' | 'Sessions' | 'Workspace Files';
  label: string;
  hint?: string;
  icon: React.ComponentType<{ className?: string }>;
  onSelect: () => void;
}

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  projects: EnrichedProjectClient[];
  activeProjectId: string;
  sessions: SessionRecord[];
  workspaceFiles: WorkspaceFileEntry[];
  onNavigate: (section: NavSection) => void;
  onSelectProject: (projectId: string) => void;
  onCreateProject: () => void;
  onSelectSession: (sessionId: string) => void;
  onCreateSession: () => void;
  onCreateCheckpoint: () => void;
  onChangeRoutingMode: (mode: RoutingMode) => void;
  onChangeTheme: (theme: ShreyXTheme) => void;
  onInspectFile: (relativePath: string) => void;
}

export const CommandPalette: React.FC<CommandPaletteProps> = ({
  open,
  onClose,
  projects,
  activeProjectId,
  sessions,
  workspaceFiles,
  onNavigate,
  onSelectProject,
  onCreateProject,
  onSelectSession,
  onCreateSession,
  onCreateCheckpoint,
  onChangeRoutingMode,
  onChangeTheme,
  onInspectFile,
}) => {
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setQuery('');
      setActiveIndex(0);
      window.setTimeout(() => inputRef.current?.focus(), 20);
    }
  }, [open]);

  const allItems = useMemo<CommandItem[]>(() => {
    const items: CommandItem[] = [
      {
        id: 'act-new-session',
        group: 'Actions',
        label: 'Start new session',
        hint: 'Home composer',
        icon: Plus,
        onSelect: () => {
          onCreateSession();
          onClose();
        },
      },
      {
        id: 'act-new-project',
        group: 'Actions',
        label: 'Create or open project...',
        hint: 'New workspace',
        icon: Plus,
        onSelect: () => {
          onCreateProject();
          onClose();
        },
      },
      {
        id: 'act-checkpoint',
        group: 'Actions',
        label: 'Create Git checkpoint',
        hint: 'Snapshot',
        icon: History,
        onSelect: () => {
          onCreateCheckpoint();
          onClose();
        },
      },
      ...projects.map((p) => ({
        id: `proj-${p.id}`,
        group: 'Projects' as const,
        label: `Switch project: ${p.name}`,
        hint: p.id === activeProjectId ? 'active' : p.git?.branch || p.rootPath,
        icon: FolderGit2,
        onSelect: () => {
          onSelectProject(p.id);
          onClose();
        },
      })),
      {
        id: 'nav-home',
        group: 'Navigation',
        label: 'Go to New Session (Home)',
        icon: Home,
        onSelect: () => {
          onNavigate('home');
          onClose();
        },
      },
      {
        id: 'nav-projects',
        group: 'Navigation',
        label: 'Go to Projects',
        icon: FolderGit2,
        onSelect: () => {
          onNavigate('projects');
          onClose();
        },
      },
      {
        id: 'nav-schedules',
        group: 'Navigation',
        label: 'Go to Scheduled Tasks',
        icon: CalendarClock,
        onSelect: () => {
          onNavigate('schedules');
          onClose();
        },
      },
      {
        id: 'nav-agents',
        group: 'Navigation',
        label: 'Go to Agents & Skills',
        icon: Bot,
        onSelect: () => {
          onNavigate('agents');
          onClose();
        },
      },
      {
        id: 'nav-models',
        group: 'Navigation',
        label: 'Go to Models & Routing',
        icon: Cpu,
        onSelect: () => {
          onNavigate('models');
          onClose();
        },
      },
      {
        id: 'nav-connections',
        group: 'Navigation',
        label: 'Go to Connections Center (Account, GitHub, MCP, Plugins)',
        icon: Plug,
        onSelect: () => {
          onNavigate('connections');
          onClose();
        },
      },
      {
        id: 'nav-settings',
        group: 'Navigation',
        label: 'Go to Settings (Themes, Security, Evals)',
        icon: Settings,
        onSelect: () => {
          onNavigate('settings');
          onClose();
        },
      },
      ...(
        [
          { id: 'graphite', label: 'Theme: Graphite Dark (Default)' },
          { id: 'midnight', label: 'Theme: Midnight Dark' },
          { id: 'charcoal', label: 'Theme: Warm Charcoal' },
          { id: 'porcelain', label: 'Theme: Porcelain Light' },
        ] as Array<{ id: ShreyXTheme; label: string }>
      ).map((t) => ({
        id: `theme-${t.id}`,
        group: 'Themes' as const,
        label: t.label,
        hint: t.id,
        icon: Palette,
        onSelect: () => {
          onChangeTheme(t.id);
          onClose();
        },
      })),
      ...(
        [
          { id: 'best-available', label: 'Routing: Best Available' },
          { id: 'cost-efficient', label: 'Routing: Cost Efficient' },
          { id: 'local-only', label: 'Routing: Local Only (strict local boundary)' },
          { id: 'cloud-only', label: 'Routing: Cloud Only' },
        ] as Array<{ id: RoutingMode; label: string }>
      ).map((r) => ({
        id: `route-${r.id}`,
        group: 'Routing Mode' as const,
        label: r.label,
        hint: r.id,
        icon: SlidersHorizontal,
        onSelect: () => {
          onChangeRoutingMode(r.id);
          onClose();
        },
      })),
      ...sessions.slice(0, 8).map((s) => ({
        id: `sess-${s.id}`,
        group: 'Sessions' as const,
        label: s.title,
        hint: s.status.replace('_', ' '),
        icon: TerminalSquare,
        onSelect: () => {
          onSelectSession(s.id);
          onNavigate('session');
          onClose();
        },
      })),
      ...workspaceFiles
        .filter((f) => f.type === 'file')
        .slice(0, 14)
        .map((f) => ({
          id: `file-${f.path}`,
          group: 'Workspace Files' as const,
          label: f.path,
          hint: `${f.size < 1024 ? `${f.size} B` : `${(f.size / 1024).toFixed(1)} KB`}`,
          icon: FileCode2,
          onSelect: () => {
            onInspectFile(f.path);
            onClose();
          },
        })),
    ];
    return items;
  }, [
    projects,
    activeProjectId,
    sessions,
    workspaceFiles,
    onCreateProject,
    onSelectProject,
    onCreateSession,
    onCreateCheckpoint,
    onNavigate,
    onChangeTheme,
    onChangeRoutingMode,
    onSelectSession,
    onInspectFile,
    onClose,
  ]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return allItems;
    return allItems.filter(
      (item) =>
        item.label.toLowerCase().includes(q) ||
        item.group.toLowerCase().includes(q) ||
        (item.hint ?? '').toLowerCase().includes(q)
    );
  }, [allItems, query]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  if (!open) return null;

  const grouped = new Map<string, Array<{ item: CommandItem; flatIndex: number }>>();
  filtered.forEach((item, idx) => {
    const arr = grouped.get(item.group) ?? [];
    arr.push({ item, flatIndex: idx });
    grouped.set(item.group, arr);
  });

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex((i) => Math.min(filtered.length - 1, i + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex((i) => Math.max(0, i - 1));
    } else if (e.key === 'Enter' && filtered[activeIndex]) {
      e.preventDefault();
      filtered[activeIndex].onSelect();
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Command palette"
      onKeyDown={handleKeyDown}
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/55 px-4 pt-[12vh] backdrop-blur-[2px]"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="w-full max-w-xl overflow-hidden rounded-[var(--sx-radius-lg)] border border-[var(--sx-border-strong)] bg-[var(--sx-panel)]"
        style={{ boxShadow: 'var(--sx-shadow-floating)' }}
      >
        <div className="flex items-center gap-3 border-b border-[var(--sx-border-subtle)] px-4 py-3">
          <Search className="h-4 w-4 shrink-0 text-[var(--sx-text-muted)]" aria-hidden="true" />
          <label htmlFor="command-palette-input" className="sr-only">
            Search commands, sessions, themes, and workspace files
          </label>
          <input
            ref={inputRef}
            id="command-palette-input"
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search commands, sessions, themes, routing, or files..."
            className="flex-1 bg-transparent text-[13.5px] text-[var(--sx-text-primary)] placeholder:text-[var(--sx-text-muted)] focus:outline-none"
          />
          <button
            type="button"
            aria-label="Close command palette"
            onClick={onClose}
            className="rounded p-1 text-[var(--sx-text-muted)] hover:bg-[var(--sx-hover)] hover:text-[var(--sx-text-primary)]"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="max-h-[54vh] overflow-y-auto py-2">
          {filtered.length === 0 ? (
            <div className="px-4 py-8 text-center text-[12.5px] text-[var(--sx-text-muted)]">
              No matches for "{query}".
            </div>
          ) : (
            Array.from(grouped.entries()).map(([groupName, entries]) => (
              <div key={groupName} className="mb-2 last:mb-0">
                <div className="px-4 py-1 text-[11px] font-medium text-[var(--sx-text-muted)]">{groupName}</div>
                {entries.map(({ item, flatIndex }) => {
                  const Icon = item.icon;
                  const isActive = flatIndex === activeIndex;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onMouseEnter={() => setActiveIndex(flatIndex)}
                      onClick={item.onSelect}
                      className={`flex w-full items-center justify-between gap-3 px-4 py-2 text-left text-[13px] transition-colors ${
                        isActive
                          ? 'bg-[var(--sx-hover)] text-[var(--sx-text-primary)]'
                          : 'text-[var(--sx-text-secondary)] hover:bg-[var(--sx-hover)]/60'
                      }`}
                    >
                      <span className="flex min-w-0 items-center gap-2.5">
                        <Icon className="h-4 w-4 shrink-0 text-[var(--sx-text-muted)]" aria-hidden="true" />
                        <span className="truncate">{item.label}</span>
                      </span>
                      {item.hint && (
                        <span className="shrink-0 font-mono text-[11px] text-[var(--sx-text-muted)]">{item.hint}</span>
                      )}
                    </button>
                  );
                })}
              </div>
            ))
          )}
        </div>

        <div className="flex items-center justify-between border-t border-[var(--sx-border-subtle)] bg-[var(--sx-sidebar)] px-4 py-2 text-[11px] text-[var(--sx-text-muted)]">
          <span>↑ ↓ to navigate · Enter to select</span>
          <span className="font-mono">Esc</span>
        </div>
      </div>
    </div>
  );
};
