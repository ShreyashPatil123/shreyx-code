import React, { useMemo, useState } from 'react';
import { Activity, Check, FileText, Globe, Layers, Palette, Shield } from 'lucide-react';
import type { HealthResponse } from '../api/client';
import type {
  ApprovalRequest,
  AuditEvent,
  EvaluationRun,
  ProjectRecord,
  SandboxDisclosure,
  SessionRecord,
  ShreyXTheme,
} from '../core/types';
import { SecurityView } from './SecurityView';
import { EvaluationsView } from './EvaluationsView';
import { ArchitectureView } from './ArchitectureView';
import { DebugLogsView } from './DebugLogsView';
import { WebResearchSettingsView } from './WebResearchSettingsView';
import { VerticalSectionNav, type VerticalNavItem } from './ui/Controls';

interface SettingsViewProps {
  theme: ShreyXTheme;
  onChangeTheme: (theme: ShreyXTheme) => void;
  project: ProjectRecord;
  sandbox: SandboxDisclosure | null;
  approvals: ApprovalRequest[];
  auditEvents: AuditEvent[];
  evaluations: EvaluationRun[];
  health: HealthResponse | null;
  activeSession: SessionRecord | null;
  onRefresh: () => Promise<void>;
  onNotify: (msg: string, tone?: 'info' | 'error' | 'success') => void;
}

type SettingsTab = 'appearance' | 'security' | 'research' | 'evaluations' | 'debug_logs' | 'architecture';

const THEME_CARDS: Array<{
  id: ShreyXTheme;
  name: string;
  reference: string;
  description: string;
  swatches: { canvas: string; sidebar: string; panel: string; text: string; accent: string };
}> = [
  {
    id: 'graphite',
    name: 'Graphite Dark',
    reference: 'Default · Neutral Graphite',
    description: 'Low-glare matte obsidian surfaces with crisp off-white primary actions and zero blue cast.',
    swatches: { canvas: '#111113', sidebar: '#161618', panel: '#1C1C1F', text: '#F4F4F5', accent: '#EDEDEF' },
  },
  {
    id: 'midnight',
    name: 'Midnight Dark',
    reference: 'Cool Charcoal',
    description: 'Deep slate-charcoal workspace surfaces paired with restrained steel accents for long sessions.',
    swatches: { canvas: '#121417', sidebar: '#16191D', panel: '#1C2026', text: '#F0F3F7', accent: '#8FA8C8' },
  },
  {
    id: 'charcoal',
    name: 'Warm Charcoal',
    reference: 'Warm Obsidian',
    description: 'Editorial warm dark surfaces with muted clay accent and comfortable long-form contrast.',
    swatches: { canvas: '#171615', sidebar: '#1D1C1A', panel: '#242220', text: '#F2EFEA', accent: '#D98A63' },
  },
  {
    id: 'porcelain',
    name: 'Porcelain Light',
    reference: 'Matte Daylight',
    description: 'Crisp porcelain daylight canvas with warm paper surfaces and high-contrast ink controls.',
    swatches: { canvas: '#F9F9F8', sidebar: '#F2F2EF', panel: '#FFFFFF', text: '#181817', accent: '#181817' },
  },
];

export const SettingsView: React.FC<SettingsViewProps> = ({
  theme,
  onChangeTheme,
  project,
  sandbox,
  approvals,
  auditEvents,
  evaluations,
  health,
  activeSession,
  onRefresh,
  onNotify,
}) => {
  const [tab, setTab] = useState<SettingsTab>('appearance');

  const pendingApprovals = approvals.filter((a) => a.status === 'pending').length;

  const navItems: Array<VerticalNavItem<SettingsTab>> = useMemo(
    () => [
      { id: 'appearance', label: 'Appearance', icon: Palette, group: 'Workspace' },
      {
        id: 'security',
        label: 'Security & Sandbox',
        icon: Shield,
        group: 'Workspace',
        meta: pendingApprovals > 0 ? pendingApprovals : null,
        statusDot: pendingApprovals > 0 ? 'warn' : null,
      },
      { id: 'research', label: 'Web Research', icon: Globe, group: 'Workspace' },
      { id: 'evaluations', label: 'Evaluations', icon: Activity, group: 'Diagnostics' },
      { id: 'debug_logs', label: 'Test & Debug Log', icon: FileText, group: 'Diagnostics' },
      { id: 'architecture', label: 'Architecture', icon: Layers, group: 'Diagnostics' },
    ],
    [pendingApprovals]
  );

  return (
    <div className="h-full overflow-y-auto px-5 py-6 sm:px-8">
      <div className="mx-auto max-w-6xl space-y-6">
        <header className="border-b border-[var(--sx-border-subtle)] pb-4">
          <h1 className="text-[18px] font-semibold tracking-tight text-[var(--sx-text-primary)]">Settings</h1>
          <p className="mt-0.5 text-[12.5px] text-[var(--sx-text-secondary)]">
            Configure appearance, sandbox security policies, evaluation benchmarks, and workspace diagnostics.
          </p>
        </header>

        <div className="md:flex md:items-start md:gap-8">
          <VerticalSectionNav ariaLabel="Settings sections" items={navItems} value={tab} onChange={setTab} />

          <div className="min-w-0 flex-1">
            {tab === 'appearance' && (
              <div className="space-y-6">
                <div>
                  <h2 className="text-[16px] font-semibold tracking-tight text-[var(--sx-text-primary)]">
                    Appearance
                  </h2>
                  <p className="mt-0.5 text-[12.5px] text-[var(--sx-text-secondary)]">
                    Changes apply immediately across all panes, editors, diffs, and terminals.
                  </p>
                </div>

                <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
                  {THEME_CARDS.map((card) => {
                    const selected = theme === card.id;
                    return (
                      <button
                        key={card.id}
                        type="button"
                        onClick={() => onChangeTheme(card.id)}
                        className={`flex flex-col rounded-[var(--sx-radius-md)] border p-4 text-left transition-colors ${
                          selected
                            ? 'border-[var(--sx-text-primary)] bg-[var(--sx-panel)]'
                            : 'border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] hover:border-[var(--sx-border-strong)]'
                        }`}
                      >
                        <div
                          className="mb-3 flex h-16 w-full overflow-hidden rounded-[var(--sx-radius-sm)] border"
                          style={{
                            backgroundColor: card.swatches.canvas,
                            borderColor: card.id === 'porcelain' ? '#E4E4E0' : '#2E2E32',
                          }}
                        >
                          <div
                            className="w-1/4 space-y-1.5 border-r p-2"
                            style={{
                              backgroundColor: card.swatches.sidebar,
                              borderColor: card.id === 'porcelain' ? '#E4E4E0' : '#2A2A2E',
                            }}
                          >
                            <div className="h-1.5 w-8 rounded-sm opacity-70" style={{ backgroundColor: card.swatches.text }} />
                            <div className="h-1.5 w-10 rounded-sm opacity-30" style={{ backgroundColor: card.swatches.text }} />
                          </div>
                          <div className="flex flex-1 flex-col justify-between p-2">
                            <div className="space-y-1">
                              <div className="h-1.5 w-24 rounded-sm opacity-75" style={{ backgroundColor: card.swatches.text }} />
                              <div className="h-1.5 w-32 rounded-sm opacity-30" style={{ backgroundColor: card.swatches.text }} />
                            </div>
                            <div
                              className="flex items-center justify-between rounded px-2 py-1"
                              style={{ backgroundColor: card.swatches.panel }}
                            >
                              <div className="h-1.5 w-16 rounded-sm opacity-35" style={{ backgroundColor: card.swatches.text }} />
                              <div className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: card.swatches.accent }} />
                            </div>
                          </div>
                        </div>

                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[13.5px] font-medium text-[var(--sx-text-primary)]">{card.name}</span>
                          {selected && (
                            <span className="inline-flex items-center gap-1 font-mono text-[11px] text-[var(--sx-text-primary)]">
                              <Check className="h-3.5 w-3.5" aria-hidden="true" />
                              Active
                            </span>
                          )}
                        </div>
                        <span className="mt-0.5 font-mono text-[11px] text-[var(--sx-text-muted)]">{card.reference}</span>
                        <p className="mt-1 text-[12px] leading-relaxed text-[var(--sx-text-secondary)]">
                          {card.description}
                        </p>
                      </button>
                    );
                  })}
                </div>

                <div className="rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] p-4">
                  <div className="text-[13px] font-medium text-[var(--sx-text-primary)]">Keyboard shortcuts</div>
                  <div className="mt-3 grid grid-cols-1 gap-x-8 gap-y-2.5 text-[12px] text-[var(--sx-text-secondary)] sm:grid-cols-2">
                    <div className="flex items-center justify-between">
                      <span>Command palette</span>
                      <kbd className="font-mono text-[11px] text-[var(--sx-text-muted)]">⌘K / Ctrl+K</kbd>
                    </div>
                    <div className="flex items-center justify-between">
                      <span>Toggle sidebar</span>
                      <kbd className="font-mono text-[11px] text-[var(--sx-text-muted)]">⌘B / Ctrl+B</kbd>
                    </div>
                    <div className="flex items-center justify-between">
                      <span>Cycle conversation density</span>
                      <kbd className="font-mono text-[11px] text-[var(--sx-text-muted)]">Ctrl+O</kbd>
                    </div>
                    <div className="flex items-center justify-between">
                      <span>Toggle Side Chat</span>
                      <kbd className="font-mono text-[11px] text-[var(--sx-text-muted)]">⌘; / Ctrl+;</kbd>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {tab === 'security' && (
              <div className="-mx-5 -my-6 sm:-mx-6">
                <SecurityView
                  project={project}
                  sandbox={sandbox}
                  approvals={approvals}
                  auditEvents={auditEvents}
                  onRefresh={onRefresh}
                  onNotify={onNotify}
                />
              </div>
            )}

            {tab === 'research' && <WebResearchSettingsView onNotify={(msg) => onNotify(msg, 'info')} />}

            {tab === 'evaluations' && (
              <div className="-mx-5 -my-6 sm:-mx-6">
                <EvaluationsView evaluations={evaluations} onRefresh={onRefresh} onNotify={onNotify} />
              </div>
            )}

            {tab === 'debug_logs' && <DebugLogsView onNotify={onNotify} />}

            {tab === 'architecture' && (
              <div className="-mx-5 -my-6 sm:-mx-6">
                <ArchitectureView health={health} activeSession={activeSession} />
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
