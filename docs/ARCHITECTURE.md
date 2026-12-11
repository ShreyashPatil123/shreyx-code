# ShreyX Code — System Architecture & Engineering Decisions

## 1. Repository Audit Summary

- **Baseline Stack**: React 19, TypeScript, Vite 8, Tailwind CSS v4, Express 4, Node.js 22 (`node:sqlite` built-in SQLite), `@google/genai` SDK.
- **Architectural Transformation**: Converted the empty Vite SPA scaffold into a local-first, full-stack autonomous engineering runtime (`server.ts` + modular `src/core/*` engine + desktop-first React workbench).

## 2. Independent Module Boundaries

| Module | Location | Responsibility |
| --- | --- | --- |
| Canonical Types | `src/core/types.ts` | Shared contracts across sessions, plans, handoffs, providers, routing, approvals, subagents, and evaluations. |
| Persistence Engine | `src/core/db.ts` | Local SQLite (`data/shreyx.db`) using parameterized queries for projects, sessions, messages, approvals, subagents, providers, models, audit logs, and benchmarks. |
| Universal Provider Registry | `src/core/providers/` | Canonical `ModelProviderAdapter` interface preserving native capabilities across Gemini (`@google/genai`), OpenAI-compatible, Anthropic-compatible, and Ollama endpoints. |
| Capability-Aware Model Router | `src/core/router.ts` | Routes per role across `best-available`, `cost-efficient`, `local-only`, `cloud-only`, and `manual` modes. Enforces a hard boundary preventing cloud fallback in `local-only` mode. |
| Execution Sandbox | `src/core/sandbox.ts` | Realpath workspace boundary enforcement, argv command parsing without shell interpolation, command policy classification, secret redaction, SSRF URL guards, and honest OS isolation disclosure. |
| Git Workspace Manager | `src/core/gitManager.ts` | Safe `execFile('git', ...)` inspection for status, diffs, commit logs, and non-destructive stash-create checkpoints. |
| Tool Engine | `src/core/toolEngine.ts` | Real workspace tools (`list_files`, `read_file`, `search_code`, `write_file`, `edit_file`, `delete_file`, `run_command`, `git_*`, `update_plan`) with pre-edit rollback snapshots. |
| Context Engine | `src/core/contextEngine.ts` | Discovers repository instruction files (`AGENTS.md`, `CLAUDE.md`, `GEMINI.md`), polyglot manifests across 14+ languages (`languageSelector.ts`), installed toolchains, estimates token budgets, compacts long histories deterministically, and serializes `TaskHandoff` artifacts. |
| Polyglot Language & Toolchain Selector | `src/core/languageSelector.ts` | Inspects root & monorepo sub-packages (`apps/*`, `packages/*`, `services/*`), probes installed compilers/runtimes/package managers, maps native build/test/lint/run commands, and selects stacks objectively without Python bias. |
| Agent Core | `src/core/agentCore.ts` | Genuine loop (`understand -> gather_context -> plan -> execute -> observe -> evaluate -> correct -> verify -> complete`) with loop-guard strategy pivots, iteration limits, pause/resume/cancel, redirection, and approval pausing. |
| Subagent Orchestrator | `src/core/orchestrator.ts` | Spawns least-privilege specialist agents (`planner`, `architect`, `researcher`, `developer`, `debugger`, `tester`, `code_reviewer`, `security_reviewer`, `ui_reviewer`) with concurrency/depth limits and file locks. |
| Evaluation Harness | `src/core/evaluation.ts` | Reproducible deterministic benchmarks measuring ShreyX orchestration & safety invariants independently of LLMs. |

## 3. Security & Isolation Architecture

- **Credential Hygiene**: Provider configurations store environment variable identifiers (e.g., `GEMINI_API_KEY`, `OPENAI_API_KEY`) resolved exclusively on the server. No raw API keys enter browser state, HTTP payloads, logs, or SQLite.
- **No Shell Interpolation**: Commands are parsed into explicit argv vectors and executed via `execFile` with timeouts and output size caps; shell chaining (`&&`, `;`, `|`, `$()`) is blocked.
- **Untrusted Data Framing**: Workspace files, search matches, diffs, and terminal output are wrapped inside `<untrusted_data>` tags before entering model context.
- **Honest Isolation Disclosure**: The runtime inspects whether container isolation is active and transparently discloses exact host guarantees and limitations in the Security view.

## 4. Phased Roadmap & Ecosystem Boundaries

- **Phase 1 (Delivered)**: Modular core, SQLite persistence, Universal Model Manager (local + cloud adapters), Model Router, Sandbox & Approval queue, AgentCore execution loop, Git/File/Terminal ToolEngine, Desktop Workbench UI, and automated unit tests.
- **Phase 2 (Foundation Delivered, Expanding)**: Structured Task Handoff, deterministic context compaction, independent specialist code/security review subagents, and internal evaluation suite. Next: multi-round developer-evaluator auto-correction cycles.
- **Phase 3 (Foundation Delivered, Expanding)**: Role-scoped Subagent Orchestrator with file locks, depth/concurrency caps, and per-role routing. Next: isolated `git worktree` sandboxes per concurrent developer subagent.
- **Phase 4 (Planned)**: Playwright browser verification tool binding, stdio/HTTP MCP external server registry, ACP editor protocol adapter, and Tauri 2 native desktop packaging with OS keychain binding.
- **Phase 5 (Planned — Contract Pending)**: ShreyX Bridge remote-worker adapter (will integrate strictly against the actual Bridge repository contract once inspected; no synthetic contract invented).

## 5. Polyglot Language Selection & Root-Cause Fix (No Python Bias)

- **Root Causes Addressed**:
  1. `contextEngine.ts` previously parsed only `package.json`, leaving non-JS/TS and monorepo stacks invisible to the prompt.
  2. `agentCore.ts` lacked toolchain availability data and objective workload-based stack selection guidance, causing LLMs to default to Python out of training familiarity.
  3. `sandbox.ts` and `toolEngine.ts` had incomplete safe-command and file-language coverage for Kotlin, PHP, Ruby, Swift, C/C++ build systems, and .NET/JVM wrappers.
  4. `FileTechIcon.tsx` rendered boxed text badges (`PY`, `TS`, etc.) instead of authentic background-transparent official SVG logos across file and command actions.
- **Solution**: `languageSelector.ts` scans single-repo, monorepo, and polyglot workspaces across 14+ languages, probes local toolchains on `PATH`, recommends optimal stacks without defaulting to Python unnecessarily, flags missing toolchains rather than silently falling back to Python, and feeds native build/test/lint commands into `AgentCore`.
