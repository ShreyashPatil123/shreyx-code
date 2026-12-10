import React, { useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  Code2,
  Cpu,
  FolderGit2,
  Layers,
  Loader2,
  ShieldCheck,
  Terminal,
  Wrench,
} from 'lucide-react';
import type { AccountWorkspacePreferences, ShreyXAccount } from '../core/auth/types';
import type { ShreyXTheme } from '../core/types';
import { Button } from './ui/Controls';

interface OnboardingViewProps {
  account: ShreyXAccount;
  theme: ShreyXTheme;
  deviceGitHubCount: number;
  deviceMcpCount: number;
  onPreviewTheme: (theme: ShreyXTheme) => void;
  onComplete: (prefs: {
    roleFocus: AccountWorkspacePreferences['roleFocus'];
    defaultRunMode: 'autonomous' | 'plan_only';
    preferredTheme: ShreyXTheme;
    bio?: string;
  }) => Promise<void>;
  onSignOut: () => Promise<void>;
}

const ROLE_OPTIONS: Array<{
  id: AccountWorkspacePreferences['roleFocus'];
  title: string;
  description: string;
  defaultBio: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  {
    id: 'software_engineering',
    title: 'Software Engineering',
    description: 'Feature development, refactoring, debugging, and automated test suites.',
    defaultBio: 'Software Engineer',
    icon: Code2,
  },
  {
    id: 'fullstack_systems',
    title: 'Full-Stack & Systems',
    description: 'End-to-end web apps, APIs, database schemas, and architecture reviews.',
    defaultBio: 'Full-Stack Systems Engineer',
    icon: Layers,
  },
  {
    id: 'devops_automation',
    title: 'DevOps & Automation',
    description: 'CI/CD pipelines, infrastructure scripts, scheduled audits, and tooling.',
    defaultBio: 'Infrastructure & Automation Engineer',
    icon: Wrench,
  },
  {
    id: 'research_prototyping',
    title: 'Research & Prototyping',
    description: 'Rapid technical exploration, benchmarks, and multi-model comparisons.',
    defaultBio: 'Research Engineer',
    icon: Cpu,
  },
];

const THEME_OPTIONS: Array<{ id: ShreyXTheme; label: string; swatch: string; note: string }> = [
  { id: 'graphite', label: 'Graphite Dark', swatch: '#111113', note: 'Neutral monochrome focus' },
  { id: 'midnight', label: 'Midnight Dark', swatch: '#121417', note: 'Cool slate depth' },
  { id: 'charcoal', label: 'Warm Charcoal', swatch: '#171615', note: 'Warm obsidian + clay' },
  { id: 'porcelain', label: 'Porcelain Light', swatch: '#f9f9f8', note: 'Daylight studio canvas' },
];

export const OnboardingView: React.FC<OnboardingViewProps> = ({
  account,
  theme,
  deviceGitHubCount,
  deviceMcpCount,
  onPreviewTheme,
  onComplete,
  onSignOut,
}) => {
  const [step, setStep] = useState<0 | 1 | 2>(0);
  const [roleFocus, setRoleFocus] = useState<AccountWorkspacePreferences['roleFocus']>(
    account.workspacePreferences?.roleFocus || 'software_engineering'
  );
  const [defaultRunMode, setDefaultRunMode] = useState<'autonomous' | 'plan_only'>(
    account.workspacePreferences?.defaultRunMode || 'plan_only'
  );
  const [selectedTheme, setSelectedTheme] = useState<ShreyXTheme>(theme);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const selectedRoleMeta = ROLE_OPTIONS.find((r) => r.id === roleFocus) ?? ROLE_OPTIONS[0];

  const handleFinish = async (skip = false) => {
    setSaving(true);
    setError(null);
    try {
      await onComplete({
        roleFocus,
        defaultRunMode: skip ? 'autonomous' : defaultRunMode,
        preferredTheme: selectedTheme,
        bio: account.bio || selectedRoleMeta.defaultBio,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save workspace setup.');
      setSaving(false);
    }
  };

  return (
    <div
      data-testid="shreyx-onboarding-screen"
      className="flex min-h-screen w-screen flex-col bg-[var(--sx-canvas)] text-[var(--sx-text-primary)]"
    >
      {/* Minimal 3-zone top bar */}
      <header className="flex h-14 shrink-0 items-center justify-between border-b border-[var(--sx-border-subtle)] px-5 sm:px-8">
        <div className="flex items-center gap-2.5">
          <span className="flex h-6 w-6 items-center justify-center rounded-[6px] bg-[var(--sx-cta-bg)] font-mono text-[10.5px] font-bold tracking-tighter text-[var(--sx-cta-fg)]">
            SX
          </span>
          <span className="text-[14px] font-semibold tracking-tight text-[var(--sx-text-primary)] whitespace-nowrap">
            ShreyX Code
          </span>
        </div>

        <div className="hidden items-center gap-3 font-mono text-[11.5px] text-[var(--sx-text-muted)] sm:flex">
          <span className={step === 0 ? 'text-[var(--sx-text-primary)]' : ''}>01. Role</span>
          <span aria-hidden="true">/</span>
          <span className={step === 1 ? 'text-[var(--sx-text-primary)]' : ''}>02. Agent &amp; Theme</span>
          <span aria-hidden="true">/</span>
          <span className={step === 2 ? 'text-[var(--sx-text-primary)]' : ''}>03. Ready</span>
        </div>

        <div className="flex items-center gap-3">
          <button
            type="button"
            disabled={saving}
            onClick={() => void handleFinish(true)}
            className="text-[12.5px] text-[var(--sx-text-secondary)] transition-colors hover:text-[var(--sx-text-primary)] whitespace-nowrap"
          >
            Skip setup
          </button>
          <span aria-hidden="true" className="text-[var(--sx-border-strong)]">·</span>
          <button
            type="button"
            disabled={saving}
            onClick={() => void onSignOut()}
            className="text-[12.5px] text-[var(--sx-text-muted)] transition-colors hover:text-[var(--sx-text-primary)] whitespace-nowrap"
          >
            Sign out
          </button>
        </div>
      </header>

      {/* Centered Setup Content */}
      <main className="flex flex-1 items-center justify-center px-5 py-10 sm:px-8">
        <div className="w-full max-w-[660px] motion-safe:animate-[sxFadeUp_220ms_cubic-bezier(0.16,1,0.3,1)]">
          <div className="mb-8">
            <div className="font-mono text-[11.5px] text-[var(--sx-text-muted)] tabular-nums">
              Welcome, {account.displayName} · Step {step + 1} of 3
            </div>
            <h1 className="mt-2 text-[24px] font-semibold tracking-tight text-[var(--sx-text-primary)] [text-wrap:balance] sm:text-[28px]">
              {step === 0 && 'How will you use ShreyX Code?'}
              {step === 1 && 'Configure agent autonomy & appearance'}
              {step === 2 && 'Your engineering workspace is ready'}
            </h1>
            <p className="mt-2 text-[13.5px] leading-relaxed text-[var(--sx-text-secondary)]">
              {step === 0 &&
                'Tailor your initial workspace focus. You can adjust any preference later from Settings.'}
              {step === 1 &&
                'Choose how ShreyX executes multi-step tasks by default and pick your preferred editor theme.'}
              {step === 2 &&
                'Review how your account session and device-level integrations stay cleanly separated.'}
            </p>
          </div>

          {error && (
            <div
              role="alert"
              className="mb-6 rounded-[var(--sx-radius-sm)] border border-[var(--sx-danger)]/40 bg-[var(--sx-danger-surface)] px-3.5 py-2.5 text-[12.5px] text-[var(--sx-danger)]"
            >
              {error}
            </div>
          )}

          {/* STEP 1: Role Selection */}
          {step === 0 && (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {ROLE_OPTIONS.map((opt) => {
                const Icon = opt.icon;
                const active = roleFocus === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setRoleFocus(opt.id)}
                    aria-pressed={active}
                    className={`flex flex-col items-start rounded-[var(--sx-radius-md)] border p-4 text-left transition-colors ${
                      active
                        ? 'border-[var(--sx-border-strong)] bg-[var(--sx-raised)]'
                        : 'border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] hover:border-[var(--sx-border-strong)] hover:bg-[var(--sx-raised)]/60'
                    }`}
                  >
                    <div className="flex w-full items-center justify-between">
                      <Icon className="h-4 w-4 text-[var(--sx-text-secondary)]" aria-hidden="true" />
                      {active && <Check className="h-4 w-4 text-[var(--sx-text-primary)]" aria-hidden="true" />}
                    </div>
                    <div className="mt-3 text-[13.5px] font-medium text-[var(--sx-text-primary)]">
                      {opt.title}
                    </div>
                    <p className="mt-1 text-[12px] leading-relaxed text-[var(--sx-text-muted)]">
                      {opt.description}
                    </p>
                  </button>
                );
              })}
            </div>
          )}

          {/* STEP 2: Autonomy Mode & Theme */}
          {step === 1 && (
            <div className="space-y-7">
              <div>
                <h2 className="text-[12.5px] font-medium text-[var(--sx-text-secondary)]">
                  Default agent execution mode
                </h2>
                <div className="mt-2.5 grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <button
                    type="button"
                    onClick={() => setDefaultRunMode('plan_only')}
                    aria-pressed={defaultRunMode === 'plan_only'}
                    className={`rounded-[var(--sx-radius-md)] border p-4 text-left transition-colors ${
                      defaultRunMode === 'plan_only'
                        ? 'border-[var(--sx-border-strong)] bg-[var(--sx-raised)]'
                        : 'border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] hover:border-[var(--sx-border-strong)]'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-[13.5px] font-medium text-[var(--sx-text-primary)]">
                        Agent-assisted (Plan first)
                      </span>
                      {defaultRunMode === 'plan_only' && (
                        <Check className="h-4 w-4 text-[var(--sx-text-primary)]" aria-hidden="true" />
                      )}
                    </div>
                    <p className="mt-1.5 text-[12px] leading-relaxed text-[var(--sx-text-muted)]">
                      Proposes architecture plans and asks before applying edits or running commands.
                    </p>
                  </button>

                  <button
                    type="button"
                    onClick={() => setDefaultRunMode('autonomous')}
                    aria-pressed={defaultRunMode === 'autonomous'}
                    className={`rounded-[var(--sx-radius-md)] border p-4 text-left transition-colors ${
                      defaultRunMode === 'autonomous'
                        ? 'border-[var(--sx-border-strong)] bg-[var(--sx-raised)]'
                        : 'border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] hover:border-[var(--sx-border-strong)]'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-[13.5px] font-medium text-[var(--sx-text-primary)]">
                        Autonomous execution
                      </span>
                      {defaultRunMode === 'autonomous' && (
                        <Check className="h-4 w-4 text-[var(--sx-text-primary)]" aria-hidden="true" />
                      )}
                    </div>
                    <p className="mt-1.5 text-[12px] leading-relaxed text-[var(--sx-text-muted)]">
                      Plans, edits files, runs verification commands, and pauses only for high-risk actions.
                    </p>
                  </button>
                </div>
              </div>

              <div>
                <h2 className="text-[12.5px] font-medium text-[var(--sx-text-secondary)]">
                  Interface theme
                </h2>
                <div className="mt-2.5 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                  {THEME_OPTIONS.map((t) => {
                    const active = selectedTheme === t.id;
                    return (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() => {
                          setSelectedTheme(t.id);
                          onPreviewTheme(t.id);
                        }}
                        aria-pressed={active}
                        className={`rounded-[var(--sx-radius-md)] border p-3 text-left transition-colors ${
                          active
                            ? 'border-[var(--sx-border-strong)] bg-[var(--sx-raised)]'
                            : 'border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] hover:border-[var(--sx-border-strong)]'
                        }`}
                      >
                        <div className="flex items-center justify-between">
                          <span
                            className="h-4 w-4 rounded-full border border-[var(--sx-border-strong)]"
                            style={{ backgroundColor: t.swatch }}
                          />
                          {active && <Check className="h-3.5 w-3.5 text-[var(--sx-text-primary)]" aria-hidden="true" />}
                        </div>
                        <div className="mt-2.5 text-[12.5px] font-medium text-[var(--sx-text-primary)]">
                          {t.label}
                        </div>
                        <div className="mt-0.5 text-[11px] text-[var(--sx-text-muted)]">{t.note}</div>
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          )}

          {/* STEP 3: Summary & Device Connection Architecture */}
          {step === 2 && (
            <div className="divide-y divide-[var(--sx-border-subtle)] rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)]">
              <div className="flex items-start gap-3.5 p-4">
                <Terminal className="mt-0.5 h-4 w-4 shrink-0 text-[var(--sx-text-secondary)]" aria-hidden="true" />
                <div>
                  <div className="text-[13.5px] font-medium text-[var(--sx-text-primary)]">
                    Unified agent workspace
                  </div>
                  <p className="mt-1 text-[12.5px] leading-relaxed text-[var(--sx-text-muted)]">
                    Launch sessions with <code className="font-mono text-[var(--sx-text-secondary)]">@file</code> references and{' '}
                    <code className="font-mono text-[var(--sx-text-secondary)]">/</code> slash commands, inspect live diffs, run terminal verification, and manage subagents in one cockpit.
                  </p>
                </div>
              </div>

              <div className="flex items-start gap-3.5 p-4">
                <FolderGit2 className="mt-0.5 h-4 w-4 shrink-0 text-[var(--sx-text-secondary)]" aria-hidden="true" />
                <div>
                  <div className="text-[13.5px] font-medium text-[var(--sx-text-primary)]">
                    Device-scoped GitHub &amp; MCP integrations
                  </div>
                  <p className="mt-1 text-[12.5px] leading-relaxed text-[var(--sx-text-muted)]">
                    GitHub identities ({deviceGitHubCount} connected) and MCP servers ({deviceMcpCount} configured) are stored in the encrypted device vault and survive ShreyX sign-outs or account switches.
                  </p>
                </div>
              </div>

              <div className="flex items-start gap-3.5 p-4">
                <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-[var(--sx-success)]" aria-hidden="true" />
                <div>
                  <div className="text-[13.5px] font-medium text-[var(--sx-text-primary)]">
                    Account-protected access
                  </div>
                  <p className="mt-1 text-[12.5px] leading-relaxed text-[var(--sx-text-muted)]">
                    Signed in as <span className="font-mono text-[var(--sx-text-secondary)]">{account.email}</span> ·{' '}
                    {selectedRoleMeta.title} · {defaultRunMode === 'plan_only' ? 'Plan first' : 'Autonomous'} mode.
                  </p>
                </div>
              </div>
            </div>
          )}

          {/* Footer Navigation */}
          <div className="mt-8 flex items-center justify-between gap-3">
            {step > 0 ? (
              <Button
                type="button"
                variant="secondary"
                size="md"
                disabled={saving}
                onClick={() => setStep((s) => (s > 0 ? ((s - 1) as 0 | 1 | 2) : 0))}
              >
                <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Back</span>
              </Button>
            ) : (
              <div />
            )}

            {step < 2 ? (
              <Button
                type="button"
                variant="primary"
                size="md"
                onClick={() => setStep((s) => (s < 2 ? ((s + 1) as 0 | 1 | 2) : 2))}
              >
                <span>Continue</span>
                <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
              </Button>
            ) : (
              <Button
                type="button"
                variant="primary"
                size="md"
                disabled={saving}
                onClick={() => void handleFinish(false)}
              >
                {saving ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                <span>Open workspace</span>
              </Button>
            )}
          </div>
        </div>
      </main>
    </div>
  );
};
