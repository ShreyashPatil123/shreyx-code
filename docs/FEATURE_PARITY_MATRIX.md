# Autonomous Coding Agent Feature-Parity Matrix

Independent technical comparison of **Google Antigravity**, **OpenAI Codex**, **Claude Code**, **Cursor**, **Manus**, and **ShreyX Code** based on publicly documented capabilities, open standards, and verified implementation in this codebase.

---

## 1. Capability Comparison Matrix

Legend:
- **Supported** — First-class documented/implemented capability.
- **Partial** — Available with documented constraints or narrower scope.
- **External / Optional** — Requires explicit external configuration, cloud service, or user credentials.

| # | Capability | Google Antigravity | OpenAI Codex | Claude Code | Cursor | Manus | ShreyX Code (Implemented) |
|---|---|---|---|---|---|---|---|
| 1 | **Local-first Git (no GitHub required)** | Supported (local workspace Git) | Supported (local CLI & app Git/worktrees) | Supported (native local `git`) | Supported (local Git + Source Control) | Partial (sandbox container workspace) | **Supported** — Auto `git init -b main` with no remote; preserves existing Git repos untouched; full local stage/unstage/commit/branch/compare/revert |
| 2 | **Repository-wide code understanding** | Supported (workspace indexer + artifacts) | Supported (repo context + `AGENTS.md`) | Supported (agentic search + `CLAUDE.md`) | Supported (semantic index + `@codebase`) | Supported (sandbox file inspection) | **Supported** — `contextEngine.ts` multi-folder discovery (`AGENTS.md`, `SHREYX.md`, `CLAUDE.md`, package manifests) + `list_files`/`search_code`/`read_file` |
| 3 | **Autonomous task planning** | Supported (Implementation Plan artifacts) | Supported (structured task plans) | Supported (Plan mode + todo tracking) | Supported (Plan Mode + checklists) | Supported (Planner + todo execution) | **Supported** — `plan_only` & `autonomous` modes, live `update_plan` tool persisted in SQLite and rendered in Plan Dock |
| 4 | **Multi-file implementation** | Supported (agent multi-file edits) | Supported (patch/diff application) | Supported (atomic read/edit/write loop) | Supported (Composer / Agent multi-file) | Supported (sandbox multi-file scripts) | **Supported** — `write_file` / `edit_file` / `delete_file` across primary & `@secondary` folders with automatic per-edit backups |
| 5 | **Dynamic specialist subagents** | Supported (Agent Manager multi-agent) | Supported (parallel task threads) | Supported (Subagents & Agent Teams) | Supported (Background & parallel agents) | Supported (multi-agent planner/executor/verifier) | **Supported** — `SubagentOrchestrator` (`architect`, `developer`, `reviewer`, `tester`, `researcher`, `security`) with role-scoped tool policies |
| 6 | **Parallel development & isolation** | Supported (Agent Manager workspaces) | Supported (Git worktrees & cloud sandboxes) | Supported (Git worktree isolation `--worktree`) | Supported (Git worktrees for parallel agents) | Supported (isolated cloud sandboxes) | **Supported** — File-lock conflict prevention, Git worktrees (`shreyx/<slug>`), isolated agent branches, concurrent subagent runs |
| 7 | **Terminal execution** | Supported (integrated agent terminal) | Supported (sandboxed shell exec) | Supported (Bash tool + permission rules) | Supported (integrated agent terminal) | Supported (full Linux container shell) | **Supported** — `run_command` via `execFile` (no shell injection), sandbox policy engine (`allow`/`require_approval`/`deny`), interactive Terminal pane |
| 8 | **Browser interaction & automation** | Supported (built-in headless/live Chrome agent) | External (via MCP / Playwright CLI) | External (via MCP / Playwright) | Supported (built-in Browser tool) | Supported (integrated cloud browser operator) | **Partial** — Embedded Browser Preview pane with live URL inspection + MCP browser servers when configured; no built-in desktop Chromium driver bundled in the web client |
| 9 | **Live application previews** | Supported (integrated preview pane) | Partial (local dev server + external browser) | Partial (local dev server) | Supported (inline preview / browser tab) | Supported (live sandbox preview URL) | **Supported** — `BrowserPreviewPane` iframe preview with reload/URL controls for local dev servers |
| 10 | **Code editing (human + agent)** | Supported (full IDE editor + inline diffs) | Partial (diff review + external IDE) | Partial (CLI + IDE extensions) | Supported (full VS Code-based IDE) | Partial (sandbox code viewer) | **Supported** — Built-in `EditorPane` file explorer + editor, direct saves to disk, immediate Git diff sync |
| 11 | **File operation visibility** | Supported (live file badges & artifacts) | Supported (tool call file logs) | Supported (streaming tool status) | Supported (inline file status & diff bar) | Supported (live action replay timeline) | **Supported** — Live SSE file activity feed (`reading`, `searching`, `editing`, `creating`, `testing`, `reviewing`) with durations & file links |
| 12 | **Real-time progress streaming** | Supported (thinking + step streaming) | Supported (streaming events & diffs) | Supported (streaming thoughts & tool calls) | Supported (streaming agent output) | Supported (live execution stream) | **Supported** — Server-Sent Events (`/api/sessions/:id/stream`) streaming thinking summaries, tool events, file activities, and response tokens |
| 13 | **Independent code review** | Supported (review comments on diffs/artifacts) | Supported (diff review + PR review) | Supported (code review subagent/commands) | Supported (Bugbot + inline diff review) | Partial (self-verification step) | **Supported** — `CodeReviewPane` inline & split diffs (including untracked files), line-level comments sent back to agent, dedicated `reviewer` role |
| 14 | **Automated testing** | Supported (agent runs test suites) | Supported (sandbox test execution) | Supported (test execution + hooks) | Supported (agent runs tests) | Supported (sandbox test execution) | **Supported** — Agent runs project `testCommand` / `node --test` / `npm test` via `run_command` and records structured verification entries |
| 15 | **Debugging & self-correction** | Supported (iterative fix loop) | Supported (error-driven retry loop) | Supported (multi-turn self-correction) | Supported (linter/test error loop) | Supported (observe-fix loop) | **Supported** — Multi-step `AgentCore` loop reads command stderr/test failures, edits code, re-verifies, plus provider failover (`failover.ts`) |
| 16 | **Git change review & local version control** | Supported (diffs, stage, commit, branches) | Supported (diffs, worktrees, commits) | Supported (diffs, commits, checkpoints) | Supported (full Git UI + checkpoints) | Partial (workspace snapshots) | **Supported** — Local stage/unstage, commit (safe identity handling without touching global config), branch create/switch, branch compare, safe file revert |
| 17 | **Checkpoints & state recovery** | Supported (artifacts & rollback) | Supported (worktree/patch revert) | Supported (rewind / checkpoints) | Supported (Composer checkpoints) | Supported (sandbox state replay) | **Supported** — `snapshotManager.ts` local workspace snapshots (`data/snapshots/<projectId>/`) + Git `stash create` refs + automatic pre-restore safety backups |
| 18 | **Long-running sessions & persistent recovery** | Supported (persistent workspaces/sessions) | Supported (async cloud & local sessions) | Supported (`--resume` persistent JSONL) | Supported (persisted composer history) | Supported (async cloud tasks) | **Supported** — SQLite-persisted sessions, messages, plans, approvals, subagents, pause/resume/cancel/redirect controls, scheduled automations |
| 19 | **Project-specific instructions** | Supported (workspace rules & workflows) | Supported (`AGENTS.md`) | Supported (`CLAUDE.md`) | Supported (`.cursor/rules`) | Partial (task-level instructions) | **Supported** — Auto-discovers `AGENTS.md`, `SHREYX.md`, `CLAUDE.md`, `.cursorrules`, plus per-project custom instructions & env vars in Project Settings |
| 20 | **Skills, MCP tools & plugins** | Supported (MCP + custom workflows) | Supported (MCP + skills) | Supported (MCP + skills + plugins + hooks) | Supported (MCP + rules) | Partial (built-in sandbox tools + MCP) | **Supported** — Full MCP client (`mcpManager.ts`, Official MCP Registry browser), ACP/plugin manifest manager, per-project enabled MCP filters |
| 21 | **Multiple local projects & multi-folder workspaces** | Supported (multi-root workspaces) | Supported (Projects + local folders) | Supported (directory-scoped + `--add-dir`) | Supported (VS Code multi-root workspaces) | Partial (task workspaces) | **Supported** — Unlimited independent projects (`projects` table), Create New / Open Existing / Clone modes, `@SecondaryFolder` multi-repo attachment |
| 22 | **Remote execution (opt-in)** | Supported (cloud models + optional remote) | Supported (Codex Cloud sandboxes) | Supported (remote/cloud sessions) | Supported (Background Agents in cloud) | Supported (cloud VM sandbox) | **External / Optional** — Optional GitHub OAuth & GitHub MCP integration when explicitly connected; local-first execution never requires remote auth |

---

## 2. Architecture & Open Standards Used in ShreyX Code

| Layer | Open Standard / Technology | ShreyX Implementation |
|---|---|---|
| **Local Version Control** | Native `git` CLI invoked safely via `child_process.execFile` (no shell interpolation) | `src/core/gitManager.ts` — `ensureLocalGitRepository`, `getGitStatus`, `getGitDiff` (staged + unstaged + untracked), `stageGitFiles`, `unstageGitFiles`, `createLocalGitCommit`, `listGitBranches`, `createGitBranch`, `createAgentWorkingBranch`, `switchGitBranch`, `compareGitBranches`, `revertGitFile`, `createGitWorktree` |
| **Safe State Recovery** | Content-copied workspace snapshots outside `.git` with atomic pre-restore backups | `src/core/snapshotManager.ts` — `createLocalSnapshot`, `listLocalSnapshots`, `restoreLocalSnapshot` |
| **Persistence** | Embedded SQLite (`node:sqlite` `DatabaseSync`) with WAL mode & non-destructive migrations | `src/core/db.ts` — Projects, sessions, messages, approvals, subagents, schedules, audit trail |
| **Tool & Extension Ecosystem** | Model Context Protocol (MCP) JSON-RPC 2.0 over Streamable HTTP / stdio + Agent Client Protocol (ACP) | `src/core/mcp/mcpManager.ts`, `src/core/plugins/pluginManager.ts`, `src/core/toolEngine.ts` |
| **Model Interoperability** | Provider-agnostic canonical tool/message layer (`@google/genai` + OpenAI-compatible SSE endpoints) | `src/core/providers/`, `src/core/router.ts`, `src/core/failover.ts` |
| **Workspace Sandboxing** | Trailing-separator path confinement, `execFile` argv parsing, env-var secret blocking, approval gates | `src/core/sandbox.ts`, `src/core/projectService.ts` |

---

## 3. Working Directory Safety & Local-First Guarantees

1. **Zero GitHub prerequisite**: Creating a new project or opening any existing local folder automatically initializes a local Git repository on `main` with **no remote origin** if `.git` is absent.
2. **Existing repositories preserved intact**: Opening an existing Git repository detects its current branch, remotes, commit identity, and uncommitted changes without overwriting config, changing the default branch, cleaning files, or removing remotes.
3. **Never modifies global Git config or invents commit identity**: If neither repo-local nor global `user.name`/`user.email` exists, `createLocalGitCommit` refuses to impersonate an author and prompts for explicit author details (applied ephemerally via `-c` or saved only to the repository's `.git/config` if opted in). Local checkpoints (`snapshotManager.ts`) work regardless of commit identity or whether any commit exists yet.
4. **Never pushes or creates remote repos automatically**: Remote operations are strictly opt-in and never triggered by local project creation, commits, branching, or checkpoints.
5. **Automatic pre-revert & pre-restore safety backups**: Reverting tracked file changes or restoring a prior snapshot automatically captures a safety snapshot of the current working tree first so user edits are never irreversibly lost.

---

## 4. Documented Limitations & Unavailable Capabilities

To remain transparent and accurate, the following capabilities are **not** claimed as native in this web-hosted runtime:

- **OS-level kernel/VM container isolation**: Unlike Manus or Codex Cloud's ephemeral Firecracker/Docker VMs, ShreyX executes local terminal commands on the host OS constrained by application-level path confinement (`resolveProjectPath`), `execFile` argument parsing (blocking shell metacharacters), protected-path guards, and user approval gates (`sandbox.ts`).
- **Native OS desktop folder picker dialog**: Because ShreyX runs as a browser web app, folder selection uses the server-backed `DirectoryPicker` filesystem browser (`/api/fs/browse`) rather than an Electron/native OS dialog.
- **Built-in autonomous desktop Chromium operator**: Live app previews render inside `BrowserPreviewPane`; programmatic DOM clicking/scraping by the agent requires an explicitly connected browser MCP server (e.g., Playwright MCP) rather than an embedded browser binary inside the app server.
- **Remote cloud execution containers**: Execution runs against local project directories and Git worktrees on the host; remote container runners are not provisioned automatically unless externally configured.
