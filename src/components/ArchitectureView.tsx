import React from 'react';
import type { HealthResponse } from '../api/client';
import type { SessionRecord } from '../core/types';

interface ArchitectureViewProps {
  health: HealthResponse | null;
  activeSession: SessionRecord | null;
}

const MODULES = [
  { name: 'Agent Core', path: 'src/core/agentCore.ts', scope: 'Autonomous loop, loop guardrails, pause/resume/cancel, redirection, iteration budgets.' },
  { name: 'Model Provider Registry', path: 'src/core/providers/', scope: 'Canonical interface with Gemini, OpenAI-compatible, Anthropic-compatible, and Ollama adapters.' },
  { name: 'Model Router', path: 'src/core/router.ts', scope: 'Capability-aware routing with hard local-only boundary and transparent selection decisions.' },
  { name: 'Tool Engine', path: 'src/core/toolEngine.ts', scope: 'Workspace file ops, code search, argv command execution, rollback snapshots, Git inspection.' },
  { name: 'Context Engine', path: 'src/core/contextEngine.ts', scope: 'Repo instruction discovery (AGENTS.md/CLAUDE.md/GEMINI.md), token compaction, TaskHandoff.' },
  { name: 'Execution Sandbox', path: 'src/core/sandbox.ts', scope: 'Realpath workspace confinement, command classifier, secret redaction, SSRF protection.' },
  { name: 'Subagent Orchestrator', path: 'src/core/orchestrator.ts', scope: 'Dynamic specialist delegation with role-scoped tool permissions, depth/concurrency limits, and file locks.' },
  { name: 'Session & Persistence', path: 'src/core/db.ts', scope: 'Local SQLite (node:sqlite) storing projects, providers, sessions, approvals, audit logs, and benchmarks.' },
];

export const ArchitectureView: React.FC<ArchitectureViewProps> = ({ health, activeSession }) => {
  return (
    <div className="h-full overflow-y-auto px-6 py-7">
      <div className="mx-auto max-w-6xl space-y-8">
        <header className="border-b border-[var(--sx-border-subtle)] pb-5">
          <h1 className="text-xl font-semibold tracking-tight text-[var(--sx-text-primary)]">
            Architecture, Memory &amp; ShreyX Ecosystem
          </h1>
          <p className="mt-1 text-[13px] leading-relaxed text-[var(--sx-text-secondary)]">
            Independent module boundaries, discovered repository instruction files, persistent task handoff state, and
            ecosystem integration roadmap.
          </p>
        </header>

        {/* Modular Engine Boundaries */}
        <section className="space-y-3">
          <h2 className="text-sm font-semibold text-[var(--sx-text-primary)]">Core Module Boundaries</h2>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {MODULES.map((m) => (
              <div
                key={m.name}
                className="rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] p-4 text-xs"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-[var(--sx-text-primary)]">{m.name}</span>
                  <span className="font-mono text-[11px] text-[var(--sx-accent)]">{m.path}</span>
                </div>
                <p className="mt-1.5 leading-relaxed text-[var(--sx-text-secondary)]">{m.scope}</p>
              </div>
            ))}
          </div>
        </section>

        {/* Discovered Repository Context */}
        <section className="space-y-3">
          <h2 className="text-sm font-semibold text-[var(--sx-text-primary)]">Discovered Repository Memory</h2>
          <div className="rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] p-4 space-y-4 text-xs">
            <div>
              <div className="font-medium text-[var(--sx-text-primary)]">
                Instruction Files (AGENTS.md / CLAUDE.md / GEMINI.md / SHREYX.md)
              </div>
              {health?.repoContext && health.repoContext.instructionFiles.length > 0 ? (
                <div className="mt-2.5 space-y-2">
                  {health.repoContext.instructionFiles.map((f) => (
                    <div
                      key={f.file}
                      className="rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-canvas)] p-3"
                    >
                      <div className="font-mono font-semibold text-[var(--sx-text-primary)]">{f.file}</div>
                      <pre className="mt-1.5 max-h-40 overflow-auto whitespace-pre-wrap font-mono text-[11px] text-[var(--sx-text-secondary)]">
                        {f.content}
                      </pre>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="mt-1.5 text-[var(--sx-text-muted)]">
                  No repository instruction markdown files detected at workspace root. Add an AGENTS.md file to inject
                  project-specific engineering standards automatically.
                </p>
              )}
            </div>

            {health?.repoContext?.packageSummary && (
              <div className="border-t border-[var(--sx-border-subtle)] pt-3.5">
                <div className="mb-1.5 font-medium text-[var(--sx-text-primary)]">Detected package.json Manifest</div>
                <pre className="max-h-48 overflow-auto rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-canvas)] p-3 font-mono text-[11px] text-[var(--sx-text-secondary)]">
                  {health.repoContext.packageSummary}
                </pre>
              </div>
            )}
          </div>
        </section>

        {/* Structured Handoff Artifact */}
        {activeSession && (
          <section className="space-y-3">
            <h2 className="text-sm font-semibold text-[var(--sx-text-primary)]">
              Active Session Structured Handoff ({activeSession.title})
            </h2>
            <pre className="max-h-72 overflow-auto rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] p-4 font-mono text-[11px] text-[var(--sx-text-secondary)]">
              {JSON.stringify(activeSession.handoff, null, 2)}
            </pre>
          </section>
        )}

        {/* ShreyX Ecosystem Integration Status (Honest Boundaries) */}
        <section className="space-y-3">
          <h2 className="text-sm font-semibold text-[var(--sx-text-primary)]">
            ShreyX Ecosystem &amp; Interoperability Boundaries
          </h2>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-3 text-xs">
            <div className="rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] p-4">
              <div className="font-semibold text-[var(--sx-text-primary)]">MCP External Tool Protocol</div>
              <p className="mt-1.5 leading-relaxed text-[var(--sx-text-secondary)]">
                ToolEngine exposes canonical JSON-Schema tool definitions designed to mount stdio and HTTP MCP tool
                servers in Phase 4 without changing AgentCore.
              </p>
            </div>
            <div className="rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] p-4">
              <div className="font-semibold text-[var(--sx-text-primary)]">ACP Editor Interoperability</div>
              <p className="mt-1.5 leading-relaxed text-[var(--sx-text-secondary)]">
                Session and ToolEngine events stream over structured JSON frames, ready for Agent Client Protocol editor
                adapters and Tauri 2 desktop packaging.
              </p>
            </div>
            <div className="rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] p-4">
              <div className="font-semibold text-[var(--sx-text-primary)]">ShreyX Bridge Remote Worker</div>
              <p className="mt-1.5 leading-relaxed text-[var(--sx-text-secondary)]">
                No synthetic Bridge API contract has been invented. Remote worker execution will bind to the verified
                ShreyX Bridge repository contract during Phase 5 integration.
              </p>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
};
