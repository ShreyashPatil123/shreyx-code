import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import type { CanonicalToolDefinition } from './providers/types';
import type {
  AgentRole,
  ArtifactCitation,
  ArtifactDiagram,
  ArtifactRecord,
  ArtifactStatus,
  ArtifactType,
  ClarifyingQuestionItem,
  PermissionMode,
  ProjectRecord,
} from './types';
import type { ShreyXDatabase } from './db';
import type { WebResearchService } from './research/webResearchService';
import { computeNarrowPermissionScope, normalizeClarifyingQuestions } from './permissionScope';
import { ensureSimpleWordsSection, sanitizeSvg } from './artifacts/svgSanitizer';
import {
  evaluateCommandPolicy,
  isSensitiveFilePath,
  parseSafeCommandSegments,
  redactSecrets,
  resolveProjectPath,
  resolveSpawnTarget,
  resolveWorkspacePath,
  validateProjectEnvVars,
  wrapUntrustedContent,
} from './sandbox';
import {
  compareGitBranches,
  createGitCheckpoint,
  getGitDiff,
  getGitLog,
  getGitStatus,
  listGitBranches,
} from './gitManager';
import { createLocalSnapshot } from './snapshotManager';
import { createProjectWorkspace } from './projectService';
import {
  buildPreviewProxyUrl,
  previewServerManager,
  validatePreviewPort,
  type BrowserPreviewEvent,
} from './previewManager';
import {
  getBrowserControlMode,
  observeBrowserPage,
  openBrowserUrl,
  runAgentBrowser,
  setBrowserControlMode,
} from './browser/agentBrowser';
import { normalizeToolArguments } from './selfHealer';

const IGNORED_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  '.next',
  '.playwright-cli',
  'data',
  '.aistudio',
  'coverage',
  '__pycache__',
  '.venv',
]);

export type FileActivityOperation =
  | 'reading'
  | 'analyzing'
  | 'searching'
  | 'editing'
  | 'creating'
  | 'deleting'
  | 'formatting'
  | 'testing'
  | 'reviewing';

export interface LiveFileActivityEvent {
  id: string;
  fileName: string;
  relativePath: string;
  language: string;
  operation: FileActivityOperation;
  status: 'in_progress' | 'completed' | 'failed';
  agentRole: AgentRole;
  timestamp: string;
  durationMs?: number;
  diffAvailable?: boolean;
  summary?: string;
  /** Optional freshly written file content pushed over live SSE for instant zero-latency editor updates */
  content?: string;
}

export function detectFileLanguage(filePath: string): string {
  const lower = path.basename(filePath || '').toLowerCase();
  if (lower.endsWith('.tsx')) return 'tsx';
  if (lower.endsWith('.ts') || lower.endsWith('.mts') || lower.endsWith('.cts')) return 'typescript';
  if (lower.endsWith('.jsx')) return 'jsx';
  if (lower.endsWith('.js') || lower.endsWith('.mjs') || lower.endsWith('.cjs')) return 'javascript';
  if (lower.endsWith('.py') || lower.endsWith('.ipynb')) return 'python';
  if (lower.endsWith('.rs') || lower === 'cargo.toml') return 'rust';
  if (lower.endsWith('.go') || lower === 'go.mod') return 'go';
  if (lower.endsWith('.java') || lower === 'pom.xml' || lower === 'build.gradle') return 'java';
  if (lower.endsWith('.kt') || lower.endsWith('.kts') || lower === 'build.gradle.kts') return 'kotlin';
  if (/\.(cpp|cc|cxx|hpp|hh|hxx)$/i.test(lower) || lower === 'cmakelists.txt') return 'cpp';
  if (/\.(c|h)$/i.test(lower)) return 'c';
  if (lower.endsWith('.cs') || lower.endsWith('.csproj') || lower.endsWith('.sln')) return 'csharp';
  if (lower.endsWith('.dart') || lower === 'pubspec.yaml') return 'dart';
  if (lower.endsWith('.swift') || lower === 'package.swift') return 'swift';
  if (lower.endsWith('.php') || lower === 'composer.json') return 'php';
  if (lower.endsWith('.rb') || lower === 'gemfile') return 'ruby';
  if (lower.endsWith('.vue')) return 'vue';
  if (lower.endsWith('.svelte')) return 'svelte';
  if (lower.endsWith('.json') || lower.endsWith('.jsonc')) return 'json';
  if (lower.endsWith('.md') || lower.endsWith('.mdx')) return 'markdown';
  if (lower.endsWith('.css') || lower.endsWith('.scss')) return 'css';
  if (lower.endsWith('.html')) return 'html';
  if (lower.endsWith('.yml') || lower.endsWith('.yaml')) return 'yaml';
  if (lower.endsWith('.toml')) return 'toml';
  if (lower.endsWith('.sql')) return 'sql';
  if (lower.endsWith('.sh') || lower.endsWith('.bash') || lower.endsWith('.zsh')) return 'shell';
  if (lower === 'dockerfile' || lower.startsWith('dockerfile.')) return 'docker';
  if (lower.startsWith('.git') || lower === 'git') return 'git';
  return 'text';
}

export interface FileBackupEntry {
  relativePath: string;
  existedBefore: boolean;
  previousContent: string | null;
  timestamp: string;
}

export interface LiveCommandProgressEvent {
  id: string;
  command: string;
  cwd: string;
  status: 'running' | 'waiting' | 'completed' | 'failed';
  phaseLabel: string;
  elapsedMs: number;
  outputTail: string;
  exitCode?: number | null;
  approvalId?: string | null;
  startedAt: string;
  updatedAt: string;
}

export interface DelegateSubtaskSpec {
  title: string;
  role: AgentRole;
  task: string;
  targetFiles?: string[];
}

export interface ToolExecutionContext {
  project: ProjectRecord;
  sessionId: string;
  agentRole: AgentRole;
  activeRootOverride?: string | null;
  allowedTools?: string[];
  lockedFiles?: Set<string>;
  permissionMode?: PermissionMode;
  bypassApproval?: boolean;
  approvalId?: string | null;
  abortSignal?: AbortSignal;
  onPlanUpdate?: (steps: Array<{ title: string; description: string; role?: AgentRole; status?: string }>) => void;
  onVerificationRecord?: (entry: { command: string; passed: boolean; summary: string }) => void;
  onFileModified?: (relativePath: string) => void;
  onFileActivity?: (event: LiveFileActivityEvent) => void;
  onCommandProgress?: (event: LiveCommandProgressEvent) => void;
  onBrowserPreview?: (event: BrowserPreviewEvent) => void;
  onArtifactCreated?: (artifact: ArtifactRecord) => void;
  onArtifactUpdated?: (artifact: ArtifactRecord) => void;
  onProjectPromoted?: (project: ProjectRecord) => void;
  onDelegateSubtasks?: (tasks: DelegateSubtaskSpec[]) => Promise<{ ok: boolean; output: string }>;
}

export interface ToolExecutionResult {
  ok: boolean;
  output: string;
  metadata?: Record<string, unknown>;
  requiresApproval?: {
    actionType: 'command' | 'file_delete' | 'git_write' | 'secret_access';
    summary: string;
    riskLevel: 'medium' | 'high' | 'critical';
    details: Record<string, unknown>;
  };
  requiresUserInput?: {
    title?: string;
    questions: ClarifyingQuestionItem[];
  };
  durationMs: number;
}

export const CORE_TOOL_DEFINITIONS: CanonicalToolDefinition[] = [
  {
    name: 'create_project_folder',
    description:
      'Create a new local project folder under the user\'s Projects directory (with Git initialized) and immediately switch the current chat session into that project folder. Use this in No-Project chats or whenever the user asks to create a new project folder while chatting.',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Human-readable project name (e.g. "Todo App" or "Weather API").' },
        folderName: {
          type: 'string',
          description: 'Optional folder slug (e.g. "todo-app"). Auto-derived from name if omitted.',
        },
        description: { type: 'string', description: 'Optional short project description.' },
      },
      required: ['name'],
    },
  },
  {
    name: 'list_files',
    description: 'List files and directories inside the authorized workspace directory.',
    parameters: {
      type: 'object',
      properties: {
        directory: { type: 'string', description: 'Relative directory path (default ".").' },
        maxDepth: { type: 'integer', description: 'Maximum recursion depth (1 to 4, default 2).' },
      },
    },
  },
  {
    name: 'read_file',
    description: 'Read a text file in the workspace with line numbers.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative path to the file.' },
        startLine: { type: 'integer', description: 'Optional 1-based start line.' },
        endLine: { type: 'integer', description: 'Optional 1-based end line.' },
      },
      required: ['path'],
    },
  },
  {
    name: 'read_files',
    description: 'Batch read up to 10 workspace text files in a single call to minimize round trips.',
    parameters: {
      type: 'object',
      properties: {
        paths: {
          type: 'array',
          description: 'List of up to 10 relative file paths to read together.',
          items: { type: 'string' },
        },
        maxLinesPerFile: {
          type: 'integer',
          description: 'Optional max lines per file (default 140).',
        },
      },
      required: ['paths'],
    },
  },
  {
    name: 'search_code',
    description: 'Search text or regex patterns across source files in the workspace.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Search substring or regex.' },
        directory: { type: 'string', description: 'Optional subdirectory to scope search.' },
      },
      required: ['query'],
    },
  },
  {
    name: 'write_file',
    description: 'Create a new file or replace file contents within the workspace. Saves a rollback snapshot first.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative path to file.' },
        content: { type: 'string', description: 'Complete file content to write.' },
      },
      required: ['path', 'content'],
    },
  },
  {
    name: 'edit_file',
    description: 'Apply an exact string replacement inside an existing workspace file.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative path to file.' },
        oldText: { type: 'string', description: 'Exact existing substring to replace.' },
        newText: { type: 'string', description: 'Replacement text.' },
      },
      required: ['path', 'oldText', 'newText'],
    },
  },
  {
    name: 'delete_file',
    description: 'Delete a file inside the workspace (requires explicit user approval).',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative path to delete.' },
      },
      required: ['path'],
    },
  },
  {
    name: 'open_browser_preview',
    description:
      'Launch a project dev/static server (or open a running local/public URL) and immediately display it live inside ShreyX Code\'s built-in Browser pane. Use this whenever the user asks to run, preview, or open a web app, or after completing a runnable web project.',
    parameters: {
      type: 'object',
      properties: {
        command: {
          type: 'string',
          description:
            'Optional single command to start the local dev server (e.g. "npm run dev -- --host 127.0.0.1 --port 4173", "npx vite --host 127.0.0.1 --port 4173", "uvicorn app.main:app --host 127.0.0.1 --port 8000"). Omit if serving static files or opening an already-running URL.',
        },
        cwd: {
          type: 'string',
          description: 'Optional relative subdirectory inside the project to run the server in (e.g. "frontend").',
        },
        staticPath: {
          type: 'string',
          description:
            'Optional relative folder or HTML file to serve directly via built-in static server (e.g. "dist", "public", or "index.html") when no dev server command is needed.',
        },
        url: {
          type: 'string',
          description:
            'Optional already-running URL to open directly in the built-in Browser (e.g. "http://localhost:5173" or "https://example.com").',
        },
        port: {
          type: 'integer',
          description: 'Optional preferred local port (1024-65535, excluding 3000). Auto-selected if omitted.',
        },
        waitPath: {
          type: 'string',
          description: 'Optional path to probe until server responds (default "/").',
        },
        title: {
          type: 'string',
          description: 'Short label shown in the Browser pane header (e.g. "CampusOS App").',
        },
      },
    },
  },
  {
    name: 'run_command',
    description:
      'Execute a single direct command (no shell operators) inside the workspace (or optional cwd subfolder) to run tests, linters, typechecks, or builds.',
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'Command and arguments, e.g. "npm run lint" or "git status".' },
        cwd: {
          type: 'string',
          description: 'Optional relative subdirectory inside the project (e.g. "apps/frontend") instead of "cd ...".',
        },
      },
      required: ['command'],
    },
  },
  {
    name: 'git_status',
    description: 'Inspect Git branch, staged, modified, and untracked files.',
    parameters: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'git_diff',
    description: 'Inspect unstaged Git diff for the workspace or a specific file.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Optional relative file path.' },
      },
    },
  },
  {
    name: 'git_log',
    description: 'Inspect recent Git commit history.',
    parameters: {
      type: 'object',
      properties: {
        limit: { type: 'integer', description: 'Number of commits (default 10).' },
      },
    },
  },
  {
    name: 'git_branches',
    description: 'List local Git branches, including current branch and isolated agent branches.',
    parameters: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'git_compare',
    description: 'Compare two local Git branches or refs and inspect commit history and diff summary.',
    parameters: {
      type: 'object',
      properties: {
        base: { type: 'string', description: 'Base branch or ref name (e.g. main).' },
        target: { type: 'string', description: 'Target branch or ref name.' },
      },
      required: ['base', 'target'],
    },
  },
  {
    name: 'create_checkpoint',
    description: 'Create a local recoverable snapshot and Git checkpoint of the workspace before or after major changes (works without GitHub).',
    parameters: {
      type: 'object',
      properties: {
        label: { type: 'string', description: 'Short descriptive checkpoint label.' },
      },
      required: ['label'],
    },
  },
  {
    name: 'update_plan',
    description: 'Create or update the structured implementation plan steps for the current session.',
    parameters: {
      type: 'object',
      properties: {
        steps: {
          type: 'array',
          description: 'Ordered list of plan steps.',
          items: {
            type: 'object',
            properties: {
              title: { type: 'string' },
              description: { type: 'string' },
              role: { type: 'string' },
              status: { type: 'string', enum: ['pending', 'in_progress', 'completed', 'failed', 'blocked'] },
            },
            required: ['title', 'description'],
          },
        },
      },
      required: ['steps'],
    },
  },
  {
    name: 'ask_user_questions',
    description:
      'Ask 1 to 6 concise clarifying questions ONLY when material requirements, stack choices, architecture, or scope are genuinely unknown. Supports single_select, multi_select, short_text, long_text, config, and preference types. NEVER add an "Other" or "Custom" option — a single custom write-in field is provided automatically for selectable questions.',
    parameters: {
      type: 'object',
      properties: {
        title: {
          type: 'string',
          description: 'Optional short heading (e.g., "Before I plan the architecture").',
        },
        questions: {
          type: 'array',
          description: 'Ordered list of 1 to 6 concise clarifying questions.',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', description: 'Optional unique question identifier.' },
              question: { type: 'string', description: 'Clear, concise question text.' },
              context: { type: 'string', description: 'Optional 1-line note explaining why this choice matters.' },
              questionType: {
                type: 'string',
                enum: ['single_select', 'multi_select', 'short_text', 'long_text', 'config', 'preference'],
                description: 'Input control type. Defaults to single_select when options are provided, or short_text when omitted.',
              },
              multiSelect: {
                type: 'boolean',
                description: 'Set true to allow selecting multiple options.',
              },
              customPlaceholder: {
                type: 'string',
                description: 'Optional placeholder text for text inputs or the custom write-in field.',
              },
              options: {
                type: 'array',
                description: '2 to 5 concrete selectable options (omit for short_text/long_text; NEVER include "Other" or "Custom").',
                items: {
                  type: 'object',
                  properties: {
                    id: { type: 'string' },
                    label: { type: 'string', description: 'Concise option label.' },
                    description: {
                      type: 'string',
                      description: 'Short helpful trade-off or detail.',
                    },
                    recommended: {
                      type: 'boolean',
                      description: 'Set true to mark the recommended option.',
                    },
                  },
                  required: ['label'],
                },
              },
            },
            required: ['question'],
          },
        },
      },
      required: ['questions'],
    },
  },
  {
    name: 'create_artifact',
    description:
      'Create a structured, interactive artifact (implementation plan, architecture doc, technical proposal, system/data/workflow/sequence diagram, database design, UI/UX proposal, research report, security review, migration plan, testing strategy, roadmap, etc.) shown in ShreyX Code\'s side-by-side preview panel. For substantial proposals, ALWAYS include visual Mermaid/SVG diagrams where helpful and a plain-language "## In Simple Words" section after the technical explanation.',
    parameters: {
      type: 'object',
      properties: {
        type: {
          type: 'string',
          enum: [
            'implementation_plan',
            'technical_proposal',
            'architecture_doc',
            'research_report',
            'system_design',
            'workflow_diagram',
            'data_flow_diagram',
            'database_design',
            'sequence_diagram',
            'ui_ux_proposal',
            'migration_plan',
            'testing_strategy',
            'security_review',
            'roadmap',
            'task_list',
            'change_review',
            'walkthrough',
            'final_report',
          ],
          description: 'Artifact category.',
        },
        title: { type: 'string', description: 'Clear document title.' },
        summary: { type: 'string', description: '1-2 sentence concise summary shown on the clickable chat card.' },
        contentMarkdown: {
          type: 'string',
          description:
            'Full Markdown document with structured headings (Overview, Architecture, Phases, Risks, Testing, ## In Simple Words). May include fenced ```mermaid code blocks.',
        },
        simpleExplanation: {
          type: 'string',
          description: 'Clear plain-language explanation for non-experts (appended under "## In Simple Words" if not already present).',
        },
        diagrams: {
          type: 'array',
          description: 'Optional structured Mermaid or SVG diagrams rendered interactively with zoom/pan/export.',
          items: {
            type: 'object',
            properties: {
              title: { type: 'string' },
              kind: { type: 'string', enum: ['mermaid', 'svg'] },
              source: { type: 'string' },
              caption: { type: 'string' },
            },
            required: ['title', 'kind', 'source'],
          },
        },
        citations: {
          type: 'array',
          description: 'Optional list of verified web research sources cited in the artifact.',
          items: {
            type: 'object',
            properties: {
              title: { type: 'string' },
              url: { type: 'string' },
              publisher: { type: 'string' },
              publishedAt: { type: 'string' },
              excerpt: { type: 'string' },
            },
            required: ['title', 'url'],
          },
        },
        status: {
          type: 'string',
          enum: ['draft', 'awaiting_review', 'approved', 'in_progress', 'completed'],
          description: 'Initial artifact review status (defaults to awaiting_review for proposals, completed for walkthroughs).',
        },
      },
      required: ['type', 'title', 'summary', 'contentMarkdown'],
    },
  },
  {
    name: 'update_artifact',
    description:
      'Revise an existing session artifact (e.g. after user inline comments or change requests), automatically saving a new version in artifact history.',
    parameters: {
      type: 'object',
      properties: {
        artifactId: { type: 'string', description: 'ID of the artifact to revise.' },
        title: { type: 'string' },
        summary: { type: 'string' },
        contentMarkdown: { type: 'string' },
        simpleExplanation: { type: 'string' },
        diagrams: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              title: { type: 'string' },
              kind: { type: 'string', enum: ['mermaid', 'svg'] },
              source: { type: 'string' },
              caption: { type: 'string' },
            },
            required: ['title', 'kind', 'source'],
          },
        },
        status: {
          type: 'string',
          enum: ['draft', 'awaiting_review', 'changes_requested', 'approved', 'in_progress', 'completed', 'superseded', 'rejected'],
        },
        changeNote: { type: 'string', description: 'Brief note describing what changed in this revision.' },
      },
      required: ['artifactId'],
    },
  },
  {
    name: 'create_walkthrough',
    description:
      'Create a post-implementation Walkthrough artifact summarizing implemented changes, architecture updates, diagrams, verification results, and a plain-language summary.',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Walkthrough title.' },
        summary: { type: 'string', description: 'Short summary of what was implemented and verified.' },
        contentMarkdown: { type: 'string', description: 'Structured walkthrough Markdown including changed files, tests run, and results.' },
        simpleExplanation: { type: 'string', description: 'Plain-language summary of what changed and why it works.' },
        diagrams: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              title: { type: 'string' },
              kind: { type: 'string', enum: ['mermaid', 'svg'] },
              source: { type: 'string' },
              caption: { type: 'string' },
            },
            required: ['title', 'kind', 'source'],
          },
        },
      },
      required: ['title', 'summary', 'contentMarkdown'],
    },
  },
  {
    name: 'search_web',
    description:
      'Search the public web using ShreyX\'s free-first research providers (SearXNG, DuckDuckGo, Wikipedia, optional free-tier APIs) with full SSRF and prompt-injection protection.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Focused search query.' },
        maxResults: { type: 'integer', description: 'Number of results to return (1-10, default 6).' },
      },
      required: ['query'],
    },
  },
  {
    name: 'fetch_url',
    description:
      'Directly fetch and extract readable text from a public HTTP/HTTPS URL (official docs, release notes, changelogs, API references). Blocks private/internal/metadata addresses.',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'Public http:// or https:// URL to fetch.' },
      },
      required: ['url'],
    },
  },
  {
    name: 'browse_website',
    description:
      'Render a JavaScript-heavy public webpage in an isolated, cookie-free headless browser session and extract visible text.',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'Public http:// or https:// URL to render.' },
      },
      required: ['url'],
    },
  },
  {
    name: 'extract_page_content',
    description:
      'Fetch a public webpage and return structured title, description, headings, outbound links, and readable body text.',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'Public http:// or https:// URL.' },
      },
      required: ['url'],
    },
  },
  {
    name: 'search_documentation',
    description:
      'Search official framework, library, SDK, or API documentation with free-first web search.',
    parameters: {
      type: 'object',
      properties: {
        topic: { type: 'string', description: 'Feature, API, error, or concept to look up.' },
        technology: { type: 'string', description: 'Framework or library name (e.g. "React 19", "FastAPI", "PostgreSQL").' },
        officialDomain: { type: 'string', description: 'Optional official docs domain (e.g. "react.dev", "docs.python.org").' },
      },
      required: ['topic'],
    },
  },
  {
    name: 'search_github',
    description:
      'Search public GitHub repositories or issues using GitHub\'s free public API (no token required).',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'GitHub search query.' },
        kind: { type: 'string', enum: ['repositories', 'issues'], description: 'Search repositories or issues (default repositories).' },
        maxResults: { type: 'integer', description: 'Max items (1-10, default 5).' },
      },
      required: ['query'],
    },
  },
  {
    name: 'inspect_package_registry',
    description:
      'Inspect live package metadata (latest version, license, description, homepage) from npm, PyPI, or crates.io using free official registry APIs.',
    parameters: {
      type: 'object',
      properties: {
        registry: { type: 'string', enum: ['npm', 'pypi', 'crates'], description: 'Target package registry.' },
        packageName: { type: 'string', description: 'Exact package name (e.g. "mermaid", "fastapi", "tokio").' },
      },
      required: ['registry', 'packageName'],
    },
  },
  {
    name: 'compare_sources',
    description:
      'Fetch and compare up to 4 public documentation or technical URLs side by side to verify claims and trade-offs.',
    parameters: {
      type: 'object',
      properties: {
        urls: {
          type: 'array',
          items: { type: 'string' },
          description: '2 to 4 public http/https URLs to compare.',
        },
        focus: { type: 'string', description: 'Optional comparison focus or criteria.' },
      },
      required: ['urls'],
    },
  },
  {
    name: 'browser_automate',
    description:
      'Control the built-in ShreyX Browser (powered by agent-browser + lazy OCR fallback) when a task requires opening a live app or webpage, inspecting UI/canvas text, clicking refs, filling forms, or verifying visual behavior. Only call when browser interaction is genuinely needed.',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['open', 'observe', 'click', 'fill', 'press', 'scroll', 'back', 'reload'],
          description: 'Browser action to perform.',
        },
        url: { type: 'string', description: 'Target URL (for action="open").' },
        target: { type: 'string', description: 'Element ref (e.g. "@e3") or CSS selector (for click/fill).' },
        value: { type: 'string', description: 'Text to enter (for fill) or key name (for press, e.g. "Enter").' },
        direction: { type: 'string', enum: ['up', 'down'], description: 'Scroll direction (for scroll).' },
        includeOcr: {
          type: 'boolean',
          description: 'Force lazy OCR screen reading alongside DOM snapshot (auto-enabled if DOM is sparse).',
        },
      },
      required: ['action'],
    },
  },
  {
    name: 'save_research_artifact',
    description:
      'Persist a structured Research Report artifact with verified sources, citations, findings, and a plain-language summary for side-by-side review.',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Research report title.' },
        summary: { type: 'string', description: 'Concise findings summary.' },
        contentMarkdown: { type: 'string', description: 'Structured Markdown research report.' },
        simpleExplanation: { type: 'string', description: 'Plain-language takeaway.' },
        citations: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              title: { type: 'string' },
              url: { type: 'string' },
              publisher: { type: 'string' },
              publishedAt: { type: 'string' },
              excerpt: { type: 'string' },
            },
            required: ['title', 'url'],
          },
        },
      },
      required: ['title', 'summary', 'contentMarkdown'],
    },
  },
  {
    name: 'delegate_subtasks',
    description:
      'Launch 1 to 3 parallel specialist subagents (isolated contexts, disjoint folder/file scopes) to build features, fix/audit modules, or run backend/frontend test & verification suites simultaneously and return their merged summary reports.',
    parameters: {
      type: 'object',
      properties: {
        tasks: {
          type: 'array',
          description: '1 to 3 parallel tasks with non-overlapping targetFiles / directory prefixes.',
          items: {
            type: 'object',
            properties: {
              title: { type: 'string', description: 'Concise 2-5 word label shown in UI.' },
              role: {
                type: 'string',
                enum: [
                  'developer',
                  'debugger',
                  'tester',
                  'researcher',
                  'architect',
                  'code_reviewer',
                  'security_reviewer',
                  'ui_reviewer',
                ],
              },
              task: {
                type: 'string',
                description: 'Detailed implementation/verification instructions including API/type contracts.',
              },
              targetFiles: {
                type: 'array',
                items: { type: 'string' },
                description: 'Owned folder prefixes or file paths (e.g. ["apps/backend"]).',
              },
            },
            required: ['title', 'role', 'task'],
          },
        },
      },
      required: ['tasks'],
    },
  },
];

export interface McpToolBridge {
  getRegisteredAgentTools(filter?: { accountId?: string | null; projectId?: string | null }): Array<{
    serverId: string;
    serverName: string;
    originalToolName: string;
    definition: CanonicalToolDefinition;
  }>;
  callServerTool(
    serverId: string,
    toolName: string,
    args: Record<string, unknown>,
    options?: { bypassPermissionAsk?: boolean }
  ): Promise<{ ok: boolean; content: string; requiresApproval?: boolean }>;
}

export interface GitHubCapabilityBridge {
  getCapabilitySummary(currentAccountId: string | null): Promise<{
    connected: boolean;
    activeIdentity: string | null;
    actions: Array<{ action: string; domain: string; summary: string; readOnly: boolean; destructive: boolean }>;
  }>;
  execute(
    action: string,
    args: Record<string, unknown>,
    options: { currentAccountId: string | null; confirmedDestructive?: boolean }
  ): Promise<{
    ok: boolean;
    action: string;
    via: string;
    activeIdentity: string | null;
    requiresConfirmation?: boolean;
    entitlementRequired?: boolean;
    error?: string;
    data?: unknown;
  }>;
}

export class ToolEngine {
  private backups = new Map<string, FileBackupEntry[]>();
  private mcpBridge: McpToolBridge | null = null;
  private githubBridge: GitHubCapabilityBridge | null = null;
  private db: ShreyXDatabase | null = null;
  private researchService: WebResearchService | null = null;
  private activitySeq = 0;

  setMcpBridge(bridge: McpToolBridge | null): void {
    this.mcpBridge = bridge;
  }

  setGitHubBridge(bridge: GitHubCapabilityBridge | null): void {
    this.githubBridge = bridge;
  }

  setDatabase(db: ShreyXDatabase | null): void {
    this.db = db;
  }

  setResearchService(service: WebResearchService | null): void {
    this.researchService = service;
  }

  getDynamicTools(filter?: {
    accountId?: string | null;
    projectId?: string | null;
    enabledServerIds?: string[] | null;
  }): CanonicalToolDefinition[] {
    const tools: CanonicalToolDefinition[] = [];
    if (this.mcpBridge) {
      const allowedSet = Array.isArray(filter?.enabledServerIds) ? new Set(filter.enabledServerIds) : null;
      const registered = this.mcpBridge.getRegisteredAgentTools(filter);
      tools.push(
        ...registered
          .filter((t) => (!allowedSet ? true : allowedSet.has(t.serverId)))
          .map((t) => t.definition)
      );
    }
    if (this.githubBridge) {
      tools.push(
        {
          name: 'github_capabilities',
          description:
            'Discover available GitHub capability actions grouped by domain (repos, issues, pull_requests, actions, security, collaboration) and inspect active GitHub identity & MCP status.',
          parameters: {
            type: 'object',
            properties: {
              domain: {
                type: 'string',
                description: 'Optional domain filter: repos, issues, pull_requests, actions, security, collaboration.',
              },
            },
          },
        },
        {
          name: 'github_action',
          description:
            'Execute an authorized GitHub action (REST/GraphQL/MCP) using the device GitHub connection. Call github_capabilities first if unsure of action names. Destructive actions require explicit user approval.',
          parameters: {
            type: 'object',
            properties: {
              action: { type: 'string', description: 'GitHub capability action name (e.g., list_repos, get_pull_request_files, list_workflow_runs, create_pull_request_review).' },
              params: { type: 'object', description: 'Action arguments such as owner, repo, pullNumber, issueNumber, path, title, body.' },
            },
            required: ['action'],
          },
        }
      );
    }
    return tools;
  }

  private emitActivity(
    ctx: ToolExecutionContext,
    id: string,
    relPath: string,
    operation: FileActivityOperation,
    status: 'in_progress' | 'completed' | 'failed',
    extra?: { durationMs?: number; diffAvailable?: boolean; summary?: string; content?: string }
  ): void {
    if (!ctx.onFileActivity) return;
    ctx.onFileActivity({
      id,
      fileName: path.basename(relPath) || relPath,
      relativePath: relPath,
      language: detectFileLanguage(relPath),
      operation,
      status,
      agentRole: ctx.agentRole,
      timestamp: new Date().toISOString(),
      ...extra,
    });
  }

  getBackups(sessionId: string): FileBackupEntry[] {
    return this.backups.get(sessionId) ?? [];
  }

  rollbackLastEdit(sessionId: string, workspaceRoot: string, relativePath: string): { ok: boolean; message: string } {
    const list = this.backups.get(sessionId) ?? [];
    for (let i = list.length - 1; i >= 0; i--) {
      if (list[i].relativePath === relativePath) {
        const entry = list[i];
        const abs = resolveWorkspacePath(workspaceRoot, relativePath);
        if (entry.existedBefore && entry.previousContent !== null) {
          fs.writeFileSync(abs, entry.previousContent, 'utf8');
        } else if (!entry.existedBefore && fs.existsSync(abs)) {
          fs.unlinkSync(abs);
        }
        list.splice(i, 1);
        return { ok: true, message: `Rolled back "${relativePath}" to state prior to ${entry.timestamp}.` };
      }
    }
    return { ok: false, message: `No rollback snapshot recorded for "${relativePath}" in this session.` };
  }

  private recordBackup(sessionId: string, relativePath: string, absPath: string): void {
    const existedBefore = fs.existsSync(absPath);
    const previousContent = existedBefore ? fs.readFileSync(absPath, 'utf8') : null;
    const list = this.backups.get(sessionId) ?? [];
    list.push({
      relativePath,
      existedBefore,
      previousContent,
      timestamp: new Date().toISOString(),
    });
    this.backups.set(sessionId, list.slice(-50));
  }

  async execute(
    toolName: string,
    rawArgs: Record<string, unknown>,
    ctx: ToolExecutionContext
  ): Promise<ToolExecutionResult> {
    const start = Date.now();
    const actId = `fa_${++this.activitySeq}_${start}`;
    const args = normalizeToolArguments(toolName, rawArgs);
    const permissionMode: PermissionMode = ctx.permissionMode ?? 'auto';
    const effectiveBypass = Boolean(ctx.bypassApproval || permissionMode === 'turbo');

    if (ctx.allowedTools && !ctx.allowedTools.includes(toolName)) {
      return {
        ok: false,
        output: `Permission denied: agent role "${ctx.agentRole}" is not permitted to invoke tool "${toolName}".`,
        durationMs: Date.now() - start,
      };
    }

    try {
      // Dynamic MCP tool dispatch (`mcp__<slug>__<tool>`)
      if (toolName.startsWith('mcp__') && this.mcpBridge) {
        const registered = this.mcpBridge
          .getRegisteredAgentTools({ projectId: ctx.project.id })
          .find((t) => t.definition.name === toolName);
        if (!registered) {
          return {
            ok: false,
            output: `MCP tool "${toolName}" is not currently connected or enabled.`,
            durationMs: Date.now() - start,
          };
        }
        this.emitActivity(ctx, actId, `${registered.serverName}/${registered.originalToolName}`, 'analyzing', 'in_progress');
        const res = await this.mcpBridge.callServerTool(registered.serverId, registered.originalToolName, args, {
          bypassPermissionAsk: effectiveBypass,
        });
        if (res.requiresApproval) {
          this.emitActivity(ctx, actId, `${registered.serverName}/${registered.originalToolName}`, 'analyzing', 'failed', {
            durationMs: Date.now() - start,
            summary: 'Awaiting user approval',
          });
          return {
            ok: false,
            output: res.content,
            requiresApproval: {
              actionType: 'command',
              summary: `Run MCP tool: ${registered.serverName} → ${registered.originalToolName}`,
              riskLevel: 'medium',
              details: { toolName, args, serverId: registered.serverId },
            },
            durationMs: Date.now() - start,
          };
        }
        this.emitActivity(
          ctx,
          actId,
          `${registered.serverName}/${registered.originalToolName}`,
          'analyzing',
          res.ok ? 'completed' : 'failed',
          { durationMs: Date.now() - start }
        );
        return {
          ok: res.ok,
          output: wrapUntrustedContent(`mcp:${registered.serverName}:${registered.originalToolName}`, res.content),
          durationMs: Date.now() - start,
        };
      }

      const activeRoot = ctx.activeRootOverride || ctx.project.rootPath;

      switch (toolName) {
        case 'create_project_folder': {
          if (!this.db) {
            return {
              ok: false,
              output: 'Project workspace creation is unavailable because the database handle is not attached.',
              durationMs: Date.now() - start,
            };
          }
          const rawName = String(args.name ?? '').trim();
          const rawFolderName = typeof args.folderName === 'string' ? args.folderName.trim() : undefined;
          const rawDescription = typeof args.description === 'string' ? args.description.trim() : undefined;
          if (!rawName) {
            return {
              ok: false,
              output: 'Provide a non-empty project "name" when calling create_project_folder.',
              durationMs: Date.now() - start,
            };
          }
          this.emitActivity(ctx, actId, rawFolderName || rawName, 'creating', 'in_progress');
          const created = await createProjectWorkspace(this.db, {
            mode: 'new_folder',
            name: rawName,
            folderName: rawFolderName,
            description: rawDescription,
            initGit: true,
          });
          this.db.reassignSessionProject(ctx.sessionId, created.id);
          ctx.project = created;
          ctx.activeRootOverride = created.rootPath;
          ctx.onProjectPromoted?.(created);
          this.emitActivity(ctx, actId, created.name, 'creating', 'completed', {
            durationMs: Date.now() - start,
            summary: created.rootPath,
          });
          return {
            ok: true,
            output: `Created project folder "${created.name}" at ${created.rootPath} (projectId: ${created.id}, Git initialized) and switched this session into it. All subsequent write_file, edit_file, and run_command calls now run directly inside ${created.rootPath}.`,
            durationMs: Date.now() - start,
          };
        }

        case 'list_files': {
          const dirArg = typeof args.directory === 'string' && args.directory.trim() ? args.directory : '.';
          const maxDepth = Math.max(1, Math.min(4, Number(args.maxDepth ?? 2)));
          this.emitActivity(ctx, actId, dirArg, 'searching', 'in_progress');
          const resolved = resolveProjectPath(ctx.project, dirArg, activeRoot);
          const prefix = resolved.isPrimary ? '' : `@${resolved.folderName}/`;
          const rawEntries = this.walkDirectory(resolved.folderRoot, resolved.absPath, 0, maxDepth);
          const entries = prefix ? rawEntries.map((e) => `${prefix}${e}`) : rawEntries;

          if (dirArg === '.' && (ctx.project.secondaryFolders?.length ?? 0) > 0) {
            for (const sf of ctx.project.secondaryFolders) {
              entries.push(`@${sf.name}/ [attached folder: ${sf.path}${sf.role ? ` · ${sf.role}` : ''}]`);
            }
          }

          this.emitActivity(ctx, actId, dirArg, 'searching', 'completed', {
            durationMs: Date.now() - start,
            summary: `${entries.length} entries`,
          });
          return {
            ok: true,
            output: entries.length > 0 ? entries.join('\n') : '(empty directory)',
            durationMs: Date.now() - start,
          };
        }

        case 'read_file': {
          const relPath = String(args.path ?? '');
          this.emitActivity(ctx, actId, relPath, 'reading', 'in_progress');
          if (isSensitiveFilePath(relPath) && !effectiveBypass) {
            this.emitActivity(ctx, actId, relPath, 'reading', 'failed', {
              durationMs: Date.now() - start,
              summary: 'Approval required',
            });
            return {
              ok: false,
              output: `Reading sensitive file "${relPath}" requires explicit user approval.`,
              requiresApproval: {
                actionType: 'secret_access',
                summary: `Read sensitive file: ${relPath}`,
                riskLevel: 'high',
                details: { toolName, args },
              },
              durationMs: Date.now() - start,
            };
          }
          const resolved = resolveProjectPath(ctx.project, relPath, activeRoot);
          const absPath = resolved.absPath;
          if (!fs.existsSync(absPath) || fs.statSync(absPath).isDirectory()) {
            this.emitActivity(ctx, actId, relPath, 'reading', 'failed', { durationMs: Date.now() - start });
            return {
              ok: false,
              output: `File not found or is a directory: "${relPath}"`,
              durationMs: Date.now() - start,
            };
          }
          const raw = fs.readFileSync(absPath, 'utf8');
          const lines = raw.split('\n');
          const startLine = Math.max(1, Number(args.startLine ?? 1));
          const endLine = Math.min(lines.length, Number(args.endLine ?? Math.min(lines.length, startLine + 240)));
          const slice = lines
            .slice(startLine - 1, endLine)
            .map((line, idx) => `${startLine + idx}: ${line}`)
            .join('\n');
          const truncatedNote =
            endLine < lines.length ? `\n... (${lines.length - endLine} more lines omitted)` : '';
          this.emitActivity(ctx, actId, resolved.displayPath, 'reading', 'completed', {
            durationMs: Date.now() - start,
            summary: `Lines ${startLine}-${endLine}`,
          });
          return {
            ok: true,
            output: wrapUntrustedContent(resolved.displayPath, slice + truncatedNote),
            metadata: {
              path: relPath,
              displayPath: resolved.displayPath,
              startLine,
              endLine,
              totalLines: lines.length,
              truncated: endLine < lines.length || startLine > 1,
            },
            durationMs: Date.now() - start,
          };
        }

        case 'read_files': {
          const rawPaths = Array.isArray(args.paths) ? args.paths.map(String).filter(Boolean).slice(0, 10) : [];
          if (rawPaths.length === 0) {
            return { ok: false, output: 'read_files requires a non-empty paths array.', durationMs: Date.now() - start };
          }
          const maxLines = Math.max(20, Math.min(240, Number(args.maxLinesPerFile ?? 140)));
          const parts: string[] = [];
          const readSummaries: Array<{ displayPath: string; totalLines: number; endLine: number }> = [];
          for (const relPath of rawPaths) {
            if (isSensitiveFilePath(relPath) && !effectiveBypass) {
              return {
                ok: false,
                output: `Reading sensitive file "${relPath}" requires explicit user approval.`,
                requiresApproval: {
                  actionType: 'secret_access',
                  summary: `Read sensitive file: ${relPath}`,
                  riskLevel: 'high',
                  details: { toolName: 'read_file', args: { path: relPath } },
                },
                durationMs: Date.now() - start,
              };
            }
            const resolved = resolveProjectPath(ctx.project, relPath, activeRoot);
            if (!fs.existsSync(resolved.absPath) || fs.statSync(resolved.absPath).isDirectory()) {
              parts.push(`=== ${relPath} ===\n(File not found or is a directory)`);
              continue;
            }
            const raw = fs.readFileSync(resolved.absPath, 'utf8');
            const lines = raw.split('\n');
            const endLine = Math.min(lines.length, maxLines);
            const slice = lines
              .slice(0, endLine)
              .map((line, idx) => `${idx + 1}: ${line}`)
              .join('\n');
            const more = endLine < lines.length ? `\n... (${lines.length - endLine} more lines omitted)` : '';
            parts.push(wrapUntrustedContent(resolved.displayPath, slice + more));
            readSummaries.push({ displayPath: resolved.displayPath, totalLines: lines.length, endLine });
            this.emitActivity(ctx, `${actId}_${readSummaries.length}`, resolved.displayPath, 'reading', 'completed', {
              durationMs: Date.now() - start,
              summary: `Lines 1-${endLine}`,
            });
          }
          return {
            ok: true,
            output: parts.join('\n\n'),
            metadata: { readSummaries },
            durationMs: Date.now() - start,
          };
        }

        case 'search_code': {
          const query = String(args.query ?? '').trim();
          if (!query) {
            return { ok: false, output: 'search_code requires a non-empty query.', durationMs: Date.now() - start };
          }
          const dirArg = typeof args.directory === 'string' && args.directory.trim() ? args.directory : '.';
          this.emitActivity(ctx, actId, dirArg, 'searching', 'in_progress', { summary: `Query "${query}"` });
          const resolved = resolveProjectPath(ctx.project, dirArg, activeRoot);
          const prefix = resolved.isPrimary ? '' : `@${resolved.folderName}/`;
          const matches = this.searchFiles(resolved.folderRoot, resolved.absPath, query, 60).map((m) =>
            prefix ? `${prefix}${m}` : m
          );
          if (dirArg === '.' && matches.length < 60 && (ctx.project.secondaryFolders?.length ?? 0) > 0) {
            for (const sf of ctx.project.secondaryFolders) {
              if (matches.length >= 60 || !fs.existsSync(sf.path)) break;
              const secondaryHits = this.searchFiles(sf.path, sf.path, query, 60 - matches.length);
              matches.push(...secondaryHits.map((m) => `@${sf.name}/${m}`));
            }
          }
          this.emitActivity(ctx, actId, dirArg, 'searching', 'completed', {
            durationMs: Date.now() - start,
            summary: `${matches.length} match(es) for "${query}"`,
          });
          return {
            ok: true,
            output:
              matches.length > 0
                ? wrapUntrustedContent(`search:${query}`, matches.join('\n'))
                : `No matches found for "${query}".`,
            durationMs: Date.now() - start,
          };
        }

        case 'write_file': {
          const relPath = String(args.path ?? '');
          const content = String(args.content ?? '');
          const resolved = resolveProjectPath(ctx.project, relPath, activeRoot);
          const absCandidate = resolved.absPath;
          const op: FileActivityOperation = fs.existsSync(absCandidate) ? 'editing' : 'creating';
          this.emitActivity(ctx, actId, resolved.displayPath, op, 'in_progress');
          if (isSensitiveFilePath(relPath) && !effectiveBypass) {
            this.emitActivity(ctx, actId, resolved.displayPath, op, 'failed', {
              durationMs: Date.now() - start,
              summary: 'Approval required',
            });
            return {
              ok: false,
              output: `Modifying sensitive file "${relPath}" requires user approval.`,
              requiresApproval: {
                actionType: 'secret_access',
                summary: `Write sensitive file: ${relPath}`,
                riskLevel: 'critical',
                details: { toolName, args: { path: relPath, bytes: content.length } },
              },
              durationMs: Date.now() - start,
            };
          }
          if (this.isPathLocked(ctx.lockedFiles, relPath, resolved.displayPath)) {
            this.emitActivity(ctx, actId, resolved.displayPath, op, 'failed', {
              durationMs: Date.now() - start,
              summary: 'Locked by subagent',
            });
            return {
              ok: false,
              output: `File conflict prevented: "${relPath}" is currently locked by another active subagent.`,
              durationMs: Date.now() - start,
            };
          }
          this.recordBackup(ctx.sessionId, resolved.displayPath, absCandidate);
          fs.mkdirSync(path.dirname(absCandidate), { recursive: true });
          fs.writeFileSync(absCandidate, content, 'utf8');
          ctx.onFileModified?.(resolved.displayPath);
          this.emitActivity(ctx, actId, resolved.displayPath, op, 'completed', {
            durationMs: Date.now() - start,
            diffAvailable: true,
            summary: `${content.length} bytes`,
            content: !isSensitiveFilePath(relPath) && content.length <= 160_000 ? content : undefined,
          });
          return {
            ok: true,
            output: `Wrote ${content.length} bytes to ${resolved.displayPath} (rollback snapshot saved).`,
            durationMs: Date.now() - start,
          };
        }

        case 'edit_file': {
          const relPath = String(args.path ?? '');
          const oldText = String(args.oldText ?? '');
          const newText = String(args.newText ?? '');
          this.emitActivity(ctx, actId, relPath, 'editing', 'in_progress');
          if (isSensitiveFilePath(relPath) && !effectiveBypass) {
            this.emitActivity(ctx, actId, relPath, 'editing', 'failed', { durationMs: Date.now() - start });
            return {
              ok: false,
              output: `Editing sensitive file "${relPath}" requires user approval.`,
              requiresApproval: {
                actionType: 'secret_access',
                summary: `Edit sensitive file: ${relPath}`,
                riskLevel: 'critical',
                details: { toolName, args: { path: relPath } },
              },
              durationMs: Date.now() - start,
            };
          }
          const resolved = resolveProjectPath(ctx.project, relPath, activeRoot);
          if (this.isPathLocked(ctx.lockedFiles, relPath, resolved.displayPath)) {
            this.emitActivity(ctx, actId, resolved.displayPath, 'editing', 'failed', { durationMs: Date.now() - start });
            return {
              ok: false,
              output: `File conflict prevented: "${relPath}" is currently locked by another active subagent.`,
              durationMs: Date.now() - start,
            };
          }
          const absPath = resolved.absPath;
          if (!fs.existsSync(absPath)) {
            this.emitActivity(ctx, actId, resolved.displayPath, 'editing', 'failed', { durationMs: Date.now() - start });
            return { ok: false, output: `File "${relPath}" does not exist.`, durationMs: Date.now() - start };
          }
          const existing = fs.readFileSync(absPath, 'utf8');
          if (!oldText || !existing.includes(oldText)) {
            this.emitActivity(ctx, actId, resolved.displayPath, 'editing', 'failed', {
              durationMs: Date.now() - start,
              summary: !oldText ? 'Empty oldText' : 'Target text not found',
            });
            return {
              ok: false,
              output: !oldText
                ? `edit_file requires a non-empty oldText target string.`
                : `edit_file failed: exact target substring not found in "${relPath}". Read the file again before editing.`,
              durationMs: Date.now() - start,
            };
          }
          this.recordBackup(ctx.sessionId, resolved.displayPath, absPath);
          const updated = existing.replace(oldText, newText);
          fs.writeFileSync(absPath, updated, 'utf8');
          ctx.onFileModified?.(resolved.displayPath);
          this.emitActivity(ctx, actId, resolved.displayPath, 'editing', 'completed', {
            durationMs: Date.now() - start,
            diffAvailable: true,
            content: !isSensitiveFilePath(relPath) && updated.length <= 160_000 ? updated : undefined,
          });
          return {
            ok: true,
            output: `Updated ${resolved.displayPath} cleanly (rollback snapshot saved).`,
            durationMs: Date.now() - start,
          };
        }

        case 'delete_file': {
          const relPath = String(args.path ?? '');
          this.emitActivity(ctx, actId, relPath, 'deleting', 'in_progress');
          if (!effectiveBypass) {
            this.emitActivity(ctx, actId, relPath, 'deleting', 'failed', {
              durationMs: Date.now() - start,
              summary: 'Approval required',
            });
            return {
              ok: false,
              output: `Deleting "${relPath}" requires explicit user approval.`,
              requiresApproval: {
                actionType: 'file_delete',
                summary: `Delete workspace file: ${relPath}`,
                riskLevel: 'high',
                details: { toolName, args },
              },
              durationMs: Date.now() - start,
            };
          }
          const resolved = resolveProjectPath(ctx.project, relPath, activeRoot);
          const absPath = resolved.absPath;
          if (!fs.existsSync(absPath)) {
            this.emitActivity(ctx, actId, resolved.displayPath, 'deleting', 'failed', { durationMs: Date.now() - start });
            return { ok: false, output: `File "${relPath}" does not exist.`, durationMs: Date.now() - start };
          }
          this.recordBackup(ctx.sessionId, resolved.displayPath, absPath);
          fs.unlinkSync(absPath);
          ctx.onFileModified?.(resolved.displayPath);
          this.emitActivity(ctx, actId, resolved.displayPath, 'deleting', 'completed', {
            durationMs: Date.now() - start,
            diffAvailable: true,
          });
          return {
            ok: true,
            output: `Deleted ${resolved.displayPath} (snapshot preserved for rollback).`,
            durationMs: Date.now() - start,
          };
        }

        case 'run_command': {
          const command = String(args.command ?? '').trim();
          const requestedCwd = typeof args.cwd === 'string' && args.cwd.trim() ? args.cwd.trim() : null;
          let cmdCwd = activeRoot;
          if (requestedCwd) {
            const resolvedCwd = resolveProjectPath(ctx.project, requestedCwd, activeRoot);
            if (!fs.existsSync(resolvedCwd.absPath) || !fs.statSync(resolvedCwd.absPath).isDirectory()) {
              return {
                ok: false,
                output: `Working directory "${requestedCwd}" does not exist inside the project.`,
                durationMs: Date.now() - start,
              };
            }
            cmdCwd = resolvedCwd.absPath;
          }
          const cmdOp: FileActivityOperation = /test|vitest|jest|pytest|phpunit|rspec|ctest|lint|tsc|build|check|clippy|vet|analyze/i.test(command)
            ? 'testing'
            : /fmt|prettier|eslint --fix/i.test(command)
              ? 'formatting'
              : 'analyzing';
          this.emitActivity(ctx, actId, command, cmdOp, 'in_progress');

          const policy = evaluateCommandPolicy(command, {
            autoApproveSafeCommands: permissionMode === 'default' ? false : ctx.project.autoApproveSafeCommands,
          });

          if (policy.action === 'deny' && permissionMode !== 'turbo') {
            this.emitActivity(ctx, actId, command, cmdOp, 'failed', {
              durationMs: Date.now() - start,
              summary: 'Blocked by sandbox',
            });
            return {
              ok: false,
              output: `Command blocked by sandbox policy: ${policy.reason}`,
              durationMs: Date.now() - start,
            };
          }

          const shouldAskForCommand =
            !effectiveBypass &&
            (permissionMode === 'default' || policy.action === 'require_approval');

          if (shouldAskForCommand) {
            const actionType = command.startsWith('git ') ? 'git_write' : 'command';
            const riskLevel = policy.riskLevel === 'low' ? 'medium' : policy.riskLevel;
            const rawDetails: Record<string, unknown> = {
              toolName,
              command,
              cwd: cmdCwd,
              args: requestedCwd ? { command, cwd: requestedCwd } : { command },
              reason:
                permissionMode === 'default' && policy.action === 'allow'
                  ? 'Default permission mode requires explicit confirmation for terminal requests.'
                  : policy.reason,
              category: policy.category ?? 'unknown_binary',
            };
            const scope = computeNarrowPermissionScope(actionType, rawDetails, riskLevel);
            const preApprovedByScope =
              permissionMode === 'auto' &&
              scope.allowAlwaysEligible &&
              this.db !== null &&
              this.db.hasScopedPermission(ctx.project.id, actionType, scope.scopeKey);

            if (!preApprovedByScope) {
              this.emitActivity(ctx, actId, command, cmdOp, 'failed', {
                durationMs: Date.now() - start,
                summary: 'Approval required',
              });
              return {
                ok: false,
                output: `Approval required before running "${command}": ${rawDetails.reason}`,
                requiresApproval: {
                  actionType,
                  summary: `Execute command: ${command}`,
                  riskLevel,
                  details: {
                    ...rawDetails,
                    scopeKey: scope.scopeKey,
                    scopeLabel: scope.scopeLabel,
                    allowAlwaysEligible: permissionMode === 'auto' && scope.allowAlwaysEligible,
                    reversible: scope.reversible,
                  },
                },
                durationMs: Date.now() - start,
              };
            }
          }

          const segments = parseSafeCommandSegments(command);
          const projectEnvCheck = ctx.project.settings?.envVars
            ? validateProjectEnvVars(ctx.project.settings.envVars)
            : { valid: true as const, sanitized: {} };
          const safeProjectEnv = projectEnvCheck.valid ? projectEnvCheck.sanitized : {};
          const execEnv: NodeJS.ProcessEnv = {
            ...safeProjectEnv,
            PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin',
            HOME: process.env.HOME ?? '/tmp',
            NODE_ENV: safeProjectEnv.NODE_ENV ?? process.env.NODE_ENV ?? 'development',
            CI: 'true',
          };

          const isLongRunningCmd =
            /\b(install|ci|add|update|upgrade|build|compile|bundle|test|vitest|jest|pytest|phpunit|rspec|playwright|cypress|pip|pip3|uv|poetry|cargo|go\s+build|go\s+test|mvn|gradle|gradlew|dotnet|composer|swift|dart|flutter|cmake|ctest|next|vite|alembic|prisma)\b/i.test(
              command
            );
          const timeoutMs = isLongRunningCmd ? 180_000 : 60_000;
          const cmdStartedAt = new Date().toISOString();
          const cmdId = `cmd_${actId}`;

          const inferPhaseLabel = (cmd: string, recentOut: string, waiting: boolean): string => {
            const lowerCmd = cmd.toLowerCase();
            const lowerOut = recentOut.slice(-600).toLowerCase();
            if (/\b(npm|pnpm|yarn|bun)\s+.*\b(install|i|ci|add|update)\b/.test(lowerCmd) || /\b(pip|pip3|uv|poetry)\s+.*\b(install|sync|add)\b/.test(lowerCmd)) {
              if (lowerOut.includes('resolving') || lowerOut.includes('reify') || lowerOut.includes('collecting')) {
                return 'Resolving packages...';
              }
              if (lowerOut.includes('downloading') || lowerOut.includes('fetching')) {
                return 'Downloading packages...';
              }
              if (lowerOut.includes('building') || lowerOut.includes('linking')) {
                return 'Installing & linking packages...';
              }
              return waiting ? 'Installing dependencies (waiting on registry)...' : 'Installing dependencies...';
            }
            if (/\b(build|compile|tsc|vite\s+build|next\s+build|cargo\s+build|go\s+build|mvn|gradle|dotnet\s+build|swift\s+build|cmake)\b/.test(lowerCmd)) {
              return waiting ? 'Building project (compiling)...' : 'Building project...';
            }
            if (/\b(test|vitest|jest|pytest|phpunit|rspec|ctest|cargo\s+test|go\s+test|dotnet\s+test|flutter\s+test|dart\s+test|swift\s+test|playwright|cypress)\b/.test(lowerCmd)) {
              return waiting ? 'Running test suite (waiting)...' : 'Running tests...';
            }
            if (/\b(lint|eslint|ruff|mypy|typecheck|check)\b/.test(lowerCmd)) {
              return 'Checking code & types...';
            }
            return waiting ? 'Waiting for command output...' : 'Running command...';
          };

          let combinedLiveOutput = '';
          let lastChunkAt = Date.now();
          let lastEmitAt = 0;

          const emitCmdProgress = (
            status: LiveCommandProgressEvent['status'],
            exitCode?: number | null,
            force = false
          ) => {
            if (!ctx.onCommandProgress) return;
            const now = Date.now();
            if (!force && now - lastEmitAt < 220) return;
            lastEmitAt = now;
            const waiting = status === 'running' && now - lastChunkAt > 2500;
            const effectiveStatus: LiveCommandProgressEvent['status'] = waiting ? 'waiting' : status;
            const tail = redactSecrets(combinedLiveOutput).slice(-4000);
            ctx.onCommandProgress({
              id: cmdId,
              command,
              cwd: cmdCwd,
              status: effectiveStatus,
              phaseLabel:
                status === 'completed'
                  ? 'Completed'
                  : status === 'failed'
                    ? 'Failed'
                    : inferPhaseLabel(command, tail, waiting),
              elapsedMs: now - start,
              outputTail: tail,
              exitCode: exitCode ?? null,
              approvalId: ctx.approvalId ?? null,
              startedAt: cmdStartedAt,
              updatedAt: new Date(now).toISOString(),
            });
          };

          emitCmdProgress('running', null, true);

          const heartbeat = setInterval(() => {
            emitCmdProgress('running', null, true);
          }, 1000);

          const runSegmentStreaming = (seg: { binary: string; args: string[] }): Promise<{ code: number; output: string }> =>
            new Promise((resolve, reject) => {
              const spawnTarget = resolveSpawnTarget(seg.binary, seg.args, cmdCwd);
              const child = spawn(spawnTarget.command, spawnTarget.args, {
                cwd: cmdCwd,
                env: execEnv,
                shell: false,
                windowsHide: spawnTarget.windowsHide,
                stdio: ['ignore', 'pipe', 'pipe'],
              });
              let segOut = '';
              let settled = false;
              let timedOut = false;

              const finishErr = (err: Error) => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                ctx.abortSignal?.removeEventListener('abort', onAbort);
                reject(err);
              };

              const onAbort = () => {
                try {
                  child.kill('SIGTERM');
                } catch {
                  // ignore
                }
                finishErr(new Error('Command cancelled by user.'));
              };
              if (ctx.abortSignal?.aborted) {
                onAbort();
                return;
              }
              ctx.abortSignal?.addEventListener('abort', onAbort, { once: true });

              const timer = setTimeout(() => {
                timedOut = true;
                try {
                  child.kill('SIGTERM');
                } catch {
                  // ignore
                }
                setTimeout(() => {
                  try {
                    child.kill('SIGKILL');
                  } catch {
                    // ignore
                  }
                }, 1500).unref();
              }, timeoutMs);

              const handleData = (buf: Buffer) => {
                const text = buf.toString('utf8');
                lastChunkAt = Date.now();
                if (segOut.length < 512 * 1024) {
                  segOut += text;
                }
                combinedLiveOutput = (combinedLiveOutput + text).slice(-16000);
                emitCmdProgress('running');
              };

              child.stdout?.on('data', handleData);
              child.stderr?.on('data', handleData);
              child.on('error', (err) => finishErr(err));
              child.on('close', (code) => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                ctx.abortSignal?.removeEventListener('abort', onAbort);
                if (timedOut) {
                  const err = new Error(
                    `Command timed out after ${Math.round(timeoutMs / 1000)}s.`
                  ) as Error & { stdout?: string; code?: number };
                  err.stdout = segOut;
                  err.code = 124;
                  reject(err);
                  return;
                }
                if (code === 0) {
                  resolve({ code: 0, output: segOut.trim() });
                } else {
                  const err = new Error(
                    `Command exited with code ${code ?? 'unknown'}.`
                  ) as Error & { stdout?: string; code?: number };
                  err.stdout = segOut;
                  err.code = code ?? 1;
                  reject(err);
                }
              });
            });

          try {
            const outputChunks: string[] = [];
            for (const seg of segments) {
              const { output: segOut } = await runSegmentStreaming(seg);
              if (segOut) {
                outputChunks.push(segOut);
              }
            }
            clearInterval(heartbeat);
            const combined = redactSecrets(outputChunks.join('\n').trim()).slice(0, 8000);
            emitCmdProgress('completed', 0, true);
            ctx.onVerificationRecord?.({
              command,
              passed: true,
              summary: combined.slice(0, 220) || 'Exited with code 0',
            });
            this.emitActivity(ctx, actId, command, cmdOp, 'completed', {
              durationMs: Date.now() - start,
              summary: 'Exited 0',
            });
            return {
              ok: true,
              output: wrapUntrustedContent(`cmd:${command}`, combined || '(command succeeded with no output)'),
              durationMs: Date.now() - start,
            };
          } catch (execErr) {
            clearInterval(heartbeat);
            const errObj = execErr as { stdout?: string; stderr?: string; message?: string; code?: number };
            const combined = redactSecrets(
              [errObj.stdout, errObj.stderr, errObj.message].filter(Boolean).join('\n').trim()
            ).slice(0, 8000);
            emitCmdProgress('failed', typeof errObj.code === 'number' ? errObj.code : 1, true);
            ctx.onVerificationRecord?.({
              command,
              passed: false,
              summary: combined.slice(0, 220) || 'Non-zero exit code',
            });
            this.emitActivity(ctx, actId, command, cmdOp, 'failed', {
              durationMs: Date.now() - start,
              summary: 'Non-zero exit',
            });
            return {
              ok: false,
              output: wrapUntrustedContent(`cmd:${command}:error`, combined),
              durationMs: Date.now() - start,
            };
          }
        }

        case 'git_status': {
          this.emitActivity(ctx, actId, '.git', 'reviewing', 'in_progress', { summary: 'git status' });
          const status = await getGitStatus(activeRoot);
          this.emitActivity(ctx, actId, '.git', 'reviewing', 'completed', {
            durationMs: Date.now() - start,
            summary: `${status.branch} (${status.clean ? 'clean' : `${status.modified.length} modified`})`,
          });
          return {
            ok: true,
            output: JSON.stringify(status, null, 2),
            durationMs: Date.now() - start,
          };
        }

        case 'git_diff': {
          const rel = typeof args.path === 'string' && args.path.trim() ? args.path.trim() : undefined;
          if (rel) resolveWorkspacePath(activeRoot, rel);
          this.emitActivity(ctx, actId, rel || '.git', 'reviewing', 'in_progress', { summary: 'git diff' });
          const diff = await getGitDiff(activeRoot, rel);
          this.emitActivity(ctx, actId, rel || '.git', 'reviewing', 'completed', {
            durationMs: Date.now() - start,
            diffAvailable: true,
          });
          return {
            ok: true,
            output: wrapUntrustedContent('git_diff', diff.slice(0, 12000)),
            durationMs: Date.now() - start,
          };
        }

        case 'git_log': {
          const limit = Number(args.limit ?? 10);
          const log = await getGitLog(activeRoot, limit);
          return {
            ok: true,
            output: JSON.stringify(log, null, 2),
            durationMs: Date.now() - start,
          };
        }

        case 'git_branches': {
          const branches = await listGitBranches(activeRoot);
          return {
            ok: true,
            output: JSON.stringify(branches, null, 2),
            durationMs: Date.now() - start,
          };
        }

        case 'git_compare': {
          const base = String(args.base ?? '').trim();
          const target = String(args.target ?? '').trim();
          const comparison = await compareGitBranches(activeRoot, base, target);
          if (!comparison.ok) {
            return {
              ok: false,
              output: comparison.error || 'Unable to compare branches.',
              durationMs: Date.now() - start,
            };
          }
          return {
            ok: true,
            output: wrapUntrustedContent(
              `git_compare:${base}..${target}`,
              JSON.stringify(
                {
                  baseRef: comparison.baseRef,
                  targetRef: comparison.targetRef,
                  commits: comparison.commits,
                  stat: comparison.stat,
                  diffPreview: comparison.diff.slice(0, 8000),
                },
                null,
                2
              )
            ),
            durationMs: Date.now() - start,
          };
        }

        case 'create_checkpoint': {
          const label = String(args.label ?? 'agent-checkpoint').trim() || 'agent-checkpoint';
          this.emitActivity(ctx, actId, '.git', 'reviewing', 'in_progress', { summary: `Checkpoint: ${label}` });
          const status = await getGitStatus(activeRoot);
          const gitCp = await createGitCheckpoint(activeRoot, label);
          const snapshot = createLocalSnapshot({
            projectId: ctx.project.id,
            rootPath: activeRoot,
            label,
            gitBranch: status.branch,
            gitRef: gitCp.ref || status.lastCommit?.hash || null,
            kind: 'checkpoint',
          });
          this.emitActivity(ctx, actId, '.git', 'reviewing', 'completed', {
            durationMs: Date.now() - start,
            summary: `${snapshot.fileCount} files snapshotted`,
          });
          return {
            ok: true,
            output: JSON.stringify(
              {
                snapshotId: snapshot.id,
                label: snapshot.label,
                fileCount: snapshot.fileCount,
                gitRef: gitCp.ref || null,
                message: gitCp.ok
                  ? `Checkpoint saved (snapshot ${snapshot.id} + Git ref ${gitCp.ref.slice(0, 8)}).`
                  : `Local snapshot saved (${snapshot.id}, ${snapshot.fileCount} files).`,
              },
              null,
              2
            ),
            durationMs: Date.now() - start,
          };
        }

        case 'update_plan': {
          const steps = Array.isArray(args.steps)
            ? (args.steps as Array<{ title: string; description: string; role?: AgentRole; status?: string }>)
            : [];
          ctx.onPlanUpdate?.(steps);
          return {
            ok: true,
            output: `Plan updated with ${steps.length} step(s).`,
            durationMs: Date.now() - start,
          };
        }

        case 'github_capabilities': {
          if (!this.githubBridge) {
            return { ok: false, output: 'GitHub capability bridge is not configured.', durationMs: Date.now() - start };
          }
          const summary = await this.githubBridge.getCapabilitySummary(null);
          const domainFilter = typeof args.domain === 'string' ? args.domain.trim().toLowerCase() : '';
          const actions = domainFilter
            ? summary.actions.filter((a) => a.domain.toLowerCase() === domainFilter)
            : summary.actions;
          return {
            ok: true,
            output: JSON.stringify(
              {
                connected: summary.connected,
                activeIdentity: summary.activeIdentity,
                actionCount: actions.length,
                actions,
              },
              null,
              2
            ),
            durationMs: Date.now() - start,
          };
        }

        case 'github_action': {
          if (!this.githubBridge) {
            return { ok: false, output: 'GitHub capability bridge is not configured.', durationMs: Date.now() - start };
          }
          const action = String(args.action ?? '').trim();
          const params = (args.params && typeof args.params === 'object' ? args.params : {}) as Record<string, unknown>;
          const result = await this.githubBridge.execute(action, params, {
            currentAccountId: null,
            confirmedDestructive: effectiveBypass,
          });
          if (result.requiresConfirmation) {
            return {
              ok: false,
              output: result.error || `GitHub action "${action}" requires user approval.`,
              requiresApproval: {
                actionType: 'git_write',
                summary: `Approve GitHub action: ${action}`,
                riskLevel: 'high',
                details: { action, params },
              },
              durationMs: Date.now() - start,
            };
          }
          return {
            ok: result.ok,
            output: result.ok
              ? wrapUntrustedContent(`github:${action}`, JSON.stringify(result.data ?? {}, null, 2).slice(0, 14000))
              : result.error || `GitHub action "${action}" failed.`,
            durationMs: Date.now() - start,
          };
        }

        case 'ask_user_questions': {
          const rawQuestions = Array.isArray(args.questions) ? args.questions : [];
          const normalized = normalizeClarifyingQuestions(rawQuestions);

          if (normalized.length === 0) {
            return {
              ok: false,
              output: 'ask_user_questions requires at least 1 valid question.',
              durationMs: Date.now() - start,
            };
          }

          const title =
            typeof args.title === 'string' && args.title.trim()
              ? args.title.trim().slice(0, 120)
              : undefined;

          return {
            ok: true,
            output: `Waiting for user response to ${normalized.length} clarifying question${normalized.length === 1 ? '' : 's'}.`,
            requiresUserInput: {
              title,
              questions: normalized,
            },
            durationMs: Date.now() - start,
          };
        }

        case 'create_artifact':
        case 'create_walkthrough':
        case 'save_research_artifact': {
          if (!this.db) {
            return {
              ok: false,
              output: 'Artifact persistence database is not initialized.',
              durationMs: Date.now() - start,
            };
          }
          const artifactType: ArtifactType =
            toolName === 'create_walkthrough'
              ? 'walkthrough'
              : toolName === 'save_research_artifact'
                ? 'research_report'
                : (String(args.type ?? 'implementation_plan').trim() as ArtifactType);
          const title = String(args.title ?? '').trim() || 'Untitled Artifact';
          const summary = String(args.summary ?? '').trim();
          const rawMarkdown = String(args.contentMarkdown ?? '').trim();
          if (!rawMarkdown) {
            return { ok: false, output: 'contentMarkdown is required to create an artifact.', durationMs: Date.now() - start };
          }
          const ensured = ensureSimpleWordsSection(
            artifactType,
            rawMarkdown,
            typeof args.simpleExplanation === 'string' ? args.simpleExplanation : undefined
          );
          const rawDiagrams = Array.isArray(args.diagrams) ? args.diagrams : [];
          const diagrams: ArtifactDiagram[] = rawDiagrams
            .slice(0, 10)
            .map((d, i): ArtifactDiagram | null => {
              if (!d || typeof d !== 'object') return null;
              const obj = d as Record<string, unknown>;
              const kind = obj.kind === 'svg' ? 'svg' : 'mermaid';
              const src = String(obj.source ?? '').trim();
              if (!src) return null;
              const cleanSrc = kind === 'svg' ? sanitizeSvg(src) : src;
              if (!cleanSrc) return null;
              return {
                id: `diag_${i + 1}_${Date.now()}`,
                title: String(obj.title ?? `Diagram ${i + 1}`).trim(),
                kind,
                source: cleanSrc,
                caption: typeof obj.caption === 'string' && obj.caption.trim() ? obj.caption.trim() : undefined,
              };
            })
            .filter((d): d is ArtifactDiagram => Boolean(d));

          const rawCitations = Array.isArray(args.citations) ? args.citations : [];
          const citations: ArtifactCitation[] = rawCitations
            .slice(0, 30)
            .map((c, i): ArtifactCitation | null => {
              if (!c || typeof c !== 'object') return null;
              const obj = c as Record<string, unknown>;
              const url = String(obj.url ?? '').trim();
              if (!/^https?:\/\//i.test(url)) return null;
              return {
                id: `cit_${i + 1}_${Date.now()}`,
                title: String(obj.title ?? url).trim(),
                url,
                publisher: typeof obj.publisher === 'string' ? obj.publisher.trim() : undefined,
                publishedAt: typeof obj.publishedAt === 'string' ? obj.publishedAt.trim() : undefined,
                retrievedAt: new Date().toISOString(),
                excerpt: typeof obj.excerpt === 'string' ? obj.excerpt.trim().slice(0, 300) : undefined,
              };
            })
            .filter((c): c is ArtifactCitation => Boolean(c));

          const defaultStatus: ArtifactStatus =
            artifactType === 'walkthrough' || artifactType === 'final_report' || artifactType === 'research_report'
              ? 'completed'
              : 'awaiting_review';
          const status =
            typeof args.status === 'string' && args.status.trim()
              ? (args.status.trim() as ArtifactStatus)
              : defaultStatus;

          const created = this.db.createArtifact({
            projectId: ctx.project.id,
            sessionId: ctx.sessionId,
            type: artifactType,
            title,
            summary,
            contentMarkdown: ensured.contentMarkdown,
            simpleExplanation: ensured.simpleExplanation,
            diagrams,
            citations,
            status,
          });
          ctx.onArtifactCreated?.(created);
          return {
            ok: true,
            output: JSON.stringify(
              {
                artifactId: created.id,
                title: created.title,
                type: created.type,
                version: created.version,
                status: created.status,
                contentLength: created.contentMarkdown.length,
                diagramCount: created.diagrams.length,
                citationCount: created.citations.length,
                message: `Created interactive artifact "${created.title}" (${created.id}, ${created.contentMarkdown.length} chars, status: ${created.status}). Give a clear, concise summary in chat and invite the user to review and approve it in the side panel.`,
              },
              null,
              2
            ),
            durationMs: Date.now() - start,
          };
        }

        case 'update_artifact': {
          if (!this.db) {
            return { ok: false, output: 'Artifact persistence database is not initialized.', durationMs: Date.now() - start };
          }
          const artifactId = String(args.artifactId ?? '').trim();
          const existing = this.db.getArtifact(artifactId);
          if (!existing || existing.sessionId !== ctx.sessionId) {
            return { ok: false, output: `Artifact "${artifactId}" not found in this session.`, durationMs: Date.now() - start };
          }
          let contentMarkdown = typeof args.contentMarkdown === 'string' ? args.contentMarkdown : undefined;
          let simpleExplanation = typeof args.simpleExplanation === 'string' ? args.simpleExplanation : undefined;
          if (contentMarkdown) {
            const ensured = ensureSimpleWordsSection(existing.type, contentMarkdown, simpleExplanation);
            contentMarkdown = ensured.contentMarkdown;
            simpleExplanation = ensured.simpleExplanation;
          }
          let diagrams: ArtifactDiagram[] | undefined;
          if (Array.isArray(args.diagrams)) {
            diagrams = args.diagrams
              .slice(0, 10)
              .map((d, i): ArtifactDiagram | null => {
                if (!d || typeof d !== 'object') return null;
                const obj = d as Record<string, unknown>;
                const kind = obj.kind === 'svg' ? 'svg' : 'mermaid';
                const src = String(obj.source ?? '').trim();
                const cleanSrc = kind === 'svg' ? sanitizeSvg(src) : src;
                if (!cleanSrc) return null;
                return {
                  id: `diag_${i + 1}_${Date.now()}`,
                  title: String(obj.title ?? `Diagram ${i + 1}`).trim(),
                  kind,
                  source: cleanSrc,
                  caption: typeof obj.caption === 'string' && obj.caption.trim() ? obj.caption.trim() : undefined,
                };
              })
              .filter((d): d is ArtifactDiagram => Boolean(d));
          }
          const updated = this.db.updateArtifact(artifactId, {
            title: typeof args.title === 'string' ? args.title : undefined,
            summary: typeof args.summary === 'string' ? args.summary : undefined,
            contentMarkdown,
            simpleExplanation,
            diagrams,
            status: typeof args.status === 'string' ? (args.status as ArtifactStatus) : 'awaiting_review',
            changeNote: typeof args.changeNote === 'string' ? args.changeNote : undefined,
          });
          if (!updated) {
            return { ok: false, output: 'Failed to update artifact.', durationMs: Date.now() - start };
          }
          ctx.onArtifactUpdated?.(updated);
          return {
            ok: true,
            output: JSON.stringify(
              {
                artifactId: updated.id,
                title: updated.title,
                version: updated.version,
                status: updated.status,
                message: `Updated artifact "${updated.title}" to v${updated.version}.`,
              },
              null,
              2
            ),
            durationMs: Date.now() - start,
          };
        }

        case 'search_web': {
          if (!this.researchService) {
            return { ok: false, output: 'Web research service is not configured.', durationMs: Date.now() - start };
          }
          const query = String(args.query ?? '').trim();
          if (!query) return { ok: false, output: 'search_web requires a non-empty query.', durationMs: Date.now() - start };
          const maxResults = typeof args.maxResults === 'number' ? args.maxResults : 6;
          const res = await this.researchService.searchWeb({ query, maxResults, sessionKey: ctx.sessionId });
          return {
            ok: res.results.length > 0 || !res.notice,
            output: [
              res.providerUsed ? `Provider: ${res.providerUsed} (${res.results.length} results)` : null,
              res.notice ?? null,
              res.fencedOutput,
            ]
              .filter(Boolean)
              .join('\n\n'),
            durationMs: Date.now() - start,
          };
        }

        case 'fetch_url': {
          if (!this.researchService) {
            return { ok: false, output: 'Web research service is not configured.', durationMs: Date.now() - start };
          }
          const url = String(args.url ?? '').trim();
          const res = await this.researchService.fetchUrl({ url, sessionKey: ctx.sessionId });
          return {
            ok: res.status >= 200 && res.status < 400,
            output: res.fencedOutput,
            durationMs: Date.now() - start,
          };
        }

        case 'browse_website': {
          if (!this.researchService) {
            return { ok: false, output: 'Web research service is not configured.', durationMs: Date.now() - start };
          }
          const url = String(args.url ?? '').trim();
          const res = await this.researchService.browseWebsite({ url, sessionKey: ctx.sessionId });
          return {
            ok: true,
            output: res.fencedOutput,
            durationMs: Date.now() - start,
          };
        }

        case 'browser_automate': {
          const action = String(args.action ?? 'observe').trim() as
            | 'open'
            | 'observe'
            | 'click'
            | 'fill'
            | 'press'
            | 'scroll'
            | 'back'
            | 'reload';
          if (getBrowserControlMode(ctx.sessionId) === 'manual' && action !== 'open' && action !== 'observe') {
            setBrowserControlMode(ctx.sessionId, 'auto');
          } else {
            setBrowserControlMode(ctx.sessionId, 'auto');
          }
          this.emitActivity(ctx, actId, String(args.url || args.target || action), 'testing', 'in_progress', {
            summary: `Browser ${action}`,
          });

          try {
            if (action === 'open') {
              const rawUrl = String(args.url ?? '').trim();
              const frame = await openBrowserUrl(ctx.sessionId, rawUrl, 'auto');
              if (!frame.alive && frame.error) {
                this.emitActivity(ctx, actId, rawUrl, 'testing', 'failed', { durationMs: Date.now() - start });
                return { ok: false, output: frame.error, durationMs: Date.now() - start };
              }
            } else if (action === 'click') {
              const targetRef = String(args.target ?? '').trim();
              if (!targetRef) return { ok: false, output: 'click requires "target" ref or selector.', durationMs: Date.now() - start };
              const res = await runAgentBrowser(ctx.sessionId, ['click', targetRef], 15_000);
              if (!res.ok) return { ok: false, output: res.stderr || 'Click failed.', durationMs: Date.now() - start };
            } else if (action === 'fill') {
              const targetRef = String(args.target ?? '').trim();
              const value = String(args.value ?? '');
              if (!targetRef) return { ok: false, output: 'fill requires "target" ref or selector.', durationMs: Date.now() - start };
              const res = await runAgentBrowser(ctx.sessionId, ['fill', targetRef, value], 15_000);
              if (!res.ok) return { ok: false, output: res.stderr || 'Fill failed.', durationMs: Date.now() - start };
            } else if (action === 'press') {
              const key = String(args.value ?? 'Enter');
              await runAgentBrowser(ctx.sessionId, ['press', key], 10_000);
            } else if (action === 'scroll') {
              const dir = args.direction === 'up' ? 'up' : 'down';
              await runAgentBrowser(ctx.sessionId, ['scroll', dir, '400'], 10_000);
            } else if (action === 'back') {
              await runAgentBrowser(ctx.sessionId, ['back'], 10_000);
            } else if (action === 'reload') {
              await runAgentBrowser(ctx.sessionId, ['reload'], 12_000);
            }

            const obs = await observeBrowserPage(ctx.sessionId, {
              includeOcr: Boolean(args.includeOcr),
            });

            if (obs.url) {
              ctx.onBrowserPreview?.({
                sessionId: ctx.sessionId,
                port: null,
                url: obs.url,
                displayUrl: obs.url,
                title: obs.title || 'Automated Browser',
                status: 'running',
                logs: [`[agent-browser] ${action} -> ${obs.url}`],
                startedAt: new Date().toISOString(),
              });
            }

            this.emitActivity(ctx, actId, obs.url || action, 'testing', obs.ok ? 'completed' : 'failed', {
              durationMs: Date.now() - start,
              summary: obs.title || obs.url || action,
            });

            const lines = [
              `URL: ${obs.url || '(none)'}`,
              `Title: ${obs.title || '(none)'}`,
              '',
              'DOM Snapshot & Refs:',
              obs.snapshot || '(empty snapshot)',
            ];
            if (obs.ocr && obs.ocr.text) {
              lines.push('', 'Visual OCR Text (fallback eyes):', obs.ocr.text.slice(0, 4000));
            }
            return {
              ok: obs.ok,
              output: wrapUntrustedContent(`browser:${obs.url || action}`, lines.join('\n')),
              durationMs: Date.now() - start,
            };
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            this.emitActivity(ctx, actId, action, 'testing', 'failed', { durationMs: Date.now() - start });
            return { ok: false, output: `Browser automation error: ${msg}`, durationMs: Date.now() - start };
          }
        }

        case 'extract_page_content': {
          if (!this.researchService) {
            return { ok: false, output: 'Web research service is not configured.', durationMs: Date.now() - start };
          }
          const url = String(args.url ?? '').trim();
          const res = await this.researchService.extractPageContent({ url, sessionKey: ctx.sessionId });
          return {
            ok: true,
            output: res.fencedOutput,
            durationMs: Date.now() - start,
          };
        }

        case 'search_documentation': {
          if (!this.researchService) {
            return { ok: false, output: 'Web research service is not configured.', durationMs: Date.now() - start };
          }
          const topic = String(args.topic ?? '').trim();
          const res = await this.researchService.searchDocumentation({
            topic,
            technology: typeof args.technology === 'string' ? args.technology : undefined,
            officialDomain: typeof args.officialDomain === 'string' ? args.officialDomain : undefined,
            sessionKey: ctx.sessionId,
          });
          return {
            ok: res.results.length > 0 || !res.notice,
            output: [res.providerUsed ? `Provider: ${res.providerUsed}` : null, res.notice ?? null, res.fencedOutput]
              .filter(Boolean)
              .join('\n\n'),
            durationMs: Date.now() - start,
          };
        }

        case 'search_github': {
          if (!this.researchService) {
            return { ok: false, output: 'Web research service is not configured.', durationMs: Date.now() - start };
          }
          const query = String(args.query ?? '').trim();
          const kind = args.kind === 'issues' ? 'issues' : 'repositories';
          const maxResults = typeof args.maxResults === 'number' ? args.maxResults : 5;
          const res = await this.researchService.searchGitHub({
            query,
            kind,
            maxResults,
            sessionKey: ctx.sessionId,
          });
          return {
            ok: true,
            output: res.fencedOutput,
            durationMs: Date.now() - start,
          };
        }

        case 'inspect_package_registry': {
          if (!this.researchService) {
            return { ok: false, output: 'Web research service is not configured.', durationMs: Date.now() - start };
          }
          const registry =
            args.registry === 'pypi' ? 'pypi' : args.registry === 'crates' ? 'crates' : 'npm';
          const packageName = String(args.packageName ?? '').trim();
          const res = await this.researchService.inspectPackageRegistry({
            registry,
            packageName,
            sessionKey: ctx.sessionId,
          });
          return {
            ok: true,
            output: res.fencedOutput,
            durationMs: Date.now() - start,
          };
        }

        case 'compare_sources': {
          if (!this.researchService) {
            return { ok: false, output: 'Web research service is not configured.', durationMs: Date.now() - start };
          }
          const urls = Array.isArray(args.urls) ? args.urls.map(String).filter(Boolean) : [];
          if (urls.length === 0) {
            return { ok: false, output: 'compare_sources requires at least 1 URL.', durationMs: Date.now() - start };
          }
          const res = await this.researchService.compareSources({
            urls,
            focus: typeof args.focus === 'string' ? args.focus : undefined,
            sessionKey: ctx.sessionId,
          });
          return {
            ok: true,
            output: res.fencedOutput,
            durationMs: Date.now() - start,
          };
        }

        case 'open_browser_preview': {
          const command = typeof args.command === 'string' ? args.command.trim() : '';
          const cwd = typeof args.cwd === 'string' ? args.cwd.trim() : '';
          const staticPath = typeof args.staticPath === 'string' ? args.staticPath.trim() : '';
          const rawUrl = typeof args.url === 'string' ? args.url.trim() : '';
          const preferredPort = typeof args.port === 'number' ? args.port : undefined;
          const waitPath = typeof args.waitPath === 'string' && args.waitPath.trim() ? args.waitPath.trim() : '/';
          const title = typeof args.title === 'string' && args.title.trim() ? args.title.trim() : ctx.project.name;

          this.emitActivity(ctx, actId, title || 'browser-preview', 'testing', 'in_progress', {
            summary: command ? `Starting ${command}` : rawUrl || staticPath || 'Opening browser preview',
          });

          try {
            let previewEvent: BrowserPreviewEvent;

            if (command) {
              previewEvent = await previewServerManager.startCommandPreview({
                sessionId: ctx.sessionId,
                workspaceRoot: activeRoot,
                command,
                cwd: cwd || undefined,
                port: preferredPort,
                waitPath,
                title,
                envVars: ctx.project.settings?.envVars,
                autoApproveSafeCommands: ctx.project.autoApproveSafeCommands,
              });
            } else if (staticPath) {
              previewEvent = await previewServerManager.startStaticPreview({
                sessionId: ctx.sessionId,
                workspaceRoot: activeRoot,
                relativeDirOrFile: staticPath,
                title,
                port: preferredPort,
              });
            } else if (rawUrl) {
              // Convert http://localhost:<port>/... to same-origin loopback proxy URL so it renders inside HTTPS iframe
              let resolvedUrl = rawUrl;
              let displayUrl = rawUrl;
              let port: number | null = null;
              if (rawUrl.startsWith('/')) {
                resolvedUrl = rawUrl;
                displayUrl = rawUrl;
              } else {
                const parsed = new URL(rawUrl);
                if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
                  throw new Error('Browser preview only supports http://, https://, or relative URLs.');
                }
                const host = parsed.hostname.toLowerCase();
                if (host === 'localhost' || host === '127.0.0.1' || host === '[::1]') {
                  const validPort = validatePreviewPort(parsed.port || '80');
                  if (!validPort) {
                    throw new Error(`Invalid local preview port "${parsed.port}". Use an unprivileged port between 1024 and 65535 (excluding 3000).`);
                  }
                  port = validPort;
                  const subPath = `${parsed.pathname || '/'}${parsed.search || ''}`;
                  resolvedUrl = buildPreviewProxyUrl(validPort, subPath);
                  displayUrl = `http://localhost:${validPort}${subPath}`;
                }
              }
              previewEvent = {
                sessionId: ctx.sessionId,
                port,
                url: resolvedUrl,
                displayUrl,
                title,
                status: 'running',
                logs: [`Opened ${displayUrl} in ShreyX Browser`],
                startedAt: new Date().toISOString(),
              };
            } else {
              // Auto-detect static index.html or dist/index.html if no command/url was specified
              const autoStaticCandidates = ['dist', 'build', 'public', '.'];
              const matched = autoStaticCandidates.find((dir) => {
                const candidate = path.join(activeRoot, dir, 'index.html');
                return fs.existsSync(candidate);
              });
              if (!matched) {
                throw new Error(
                  'Provide a "command" (e.g. "npm run dev -- --host 127.0.0.1 --port 4173"), "staticPath" (e.g. "dist"), or "url" to open in the built-in Browser.'
                );
              }
              previewEvent = await previewServerManager.startStaticPreview({
                sessionId: ctx.sessionId,
                workspaceRoot: activeRoot,
                relativeDirOrFile: matched,
                title,
                port: preferredPort,
              });
            }

            ctx.onBrowserPreview?.(previewEvent);
            this.emitActivity(ctx, actId, previewEvent.displayUrl, 'testing', 'completed', {
              durationMs: Date.now() - start,
              summary: `Live in Browser (${previewEvent.displayUrl})`,
            });

            return {
              ok: true,
              output: JSON.stringify(
                {
                  status: previewEvent.status,
                  title: previewEvent.title,
                  displayUrl: previewEvent.displayUrl,
                  previewProxyUrl: previewEvent.url,
                  port: previewEvent.port,
                  note: 'The built-in ShreyX Browser pane has automatically opened and navigated to this live preview.',
                },
                null,
                2
              ),
              durationMs: Date.now() - start,
            };
          } catch (err) {
            const msg = err instanceof Error ? err.message : 'Failed to start browser preview.';
            this.emitActivity(ctx, actId, title || 'browser-preview', 'testing', 'failed', {
              durationMs: Date.now() - start,
              summary: msg.slice(0, 120),
            });
            return {
              ok: false,
              output: msg,
              durationMs: Date.now() - start,
            };
          }
        }

        case 'delegate_subtasks': {
          if (!ctx.onDelegateSubtasks) {
            return {
              ok: false,
              output: 'Parallel subagent delegation is unavailable in this execution context.',
              durationMs: Date.now() - start,
            };
          }
          const rawTasks = Array.isArray(args.tasks) ? args.tasks : [];
          const normalizedTasks: DelegateSubtaskSpec[] = rawTasks
            .filter((t): t is Record<string, unknown> => Boolean(t && typeof t === 'object'))
            .slice(0, 3)
            .map((t, idx) => ({
              title: String(t.title ?? `Worker ${idx + 1}`).trim().slice(0, 80),
              role: (typeof t.role === 'string' && t.role.trim() ? t.role.trim() : 'developer') as AgentRole,
              task: String(t.task ?? '').trim(),
              targetFiles: Array.isArray(t.targetFiles)
                ? t.targetFiles.map(String).map((s) => s.trim()).filter(Boolean)
                : [],
            }))
            .filter((t) => t.task.length > 0);
          if (normalizedTasks.length === 0) {
            return {
              ok: false,
              output: 'delegate_subtasks requires at least 1 task with a non-empty task description.',
              durationMs: Date.now() - start,
            };
          }
          const delegated = await ctx.onDelegateSubtasks(normalizedTasks);
          return {
            ok: delegated.ok,
            output: delegated.output,
            durationMs: Date.now() - start,
          };
        }

        default:
          return {
            ok: false,
            output: `Unknown tool "${toolName}".`,
            durationMs: Date.now() - start,
          };
      }
    } catch (err) {
      return {
        ok: false,
        output: err instanceof Error ? err.message : 'Tool execution error.',
        durationMs: Date.now() - start,
      };
    }
  }

  private isPathLocked(lockedFiles: Set<string> | undefined, relPath: string, displayPath: string): boolean {
    if (!lockedFiles || lockedFiles.size === 0) return false;
    const normalize = (p: string) => p.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '').toLowerCase();
    const candidates = [normalize(relPath), normalize(displayPath)].filter(Boolean);
    for (const rawLock of lockedFiles) {
      const lock = normalize(rawLock);
      if (!lock) continue;
      for (const target of candidates) {
        if (target === lock || target.startsWith(`${lock}/`)) {
          return true;
        }
      }
    }
    return false;
  }

  private walkDirectory(root: string, currentDir: string, depth: number, maxDepth: number): string[] {
    if (depth > maxDepth || !fs.existsSync(currentDir)) return [];
    const results: string[] = [];
    const items = fs.readdirSync(currentDir, { withFileTypes: true }).sort((a, b) => {
      if (a.isDirectory() && !b.isDirectory()) return -1;
      if (!a.isDirectory() && b.isDirectory()) return 1;
      return a.name.localeCompare(b.name);
    });

    for (const item of items) {
      if (IGNORED_DIRS.has(item.name)) continue;
      const fullPath = path.join(currentDir, item.name);
      const rel = path.relative(root, fullPath).replace(/\\/g, '/');
      if (item.isDirectory()) {
        results.push(`${rel}/`);
        if (depth < maxDepth) {
          results.push(...this.walkDirectory(root, fullPath, depth + 1, maxDepth));
        }
      } else {
        results.push(rel);
      }
      if (results.length >= 250) break;
    }
    return results;
  }

  private searchFiles(root: string, dir: string, query: string, maxHits: number): string[] {
    const hits: string[] = [];
    let regex: RegExp | null = null;
    try {
      regex = new RegExp(query, 'i');
    } catch {
      regex = null;
    }
    const lowerQuery = query.toLowerCase();

    const scanFile = (full: string) => {
      const rel = path.relative(root, full).replace(/\\/g, '/');
      if (isSensitiveFilePath(rel)) return;
      const stat = fs.statSync(full);
      if (stat.size > 300_000) return;
      const text = fs.readFileSync(full, 'utf8');
      if (text.includes('\0')) return;
      const lines = text.split('\n');
      for (let i = 0; i < lines.length; i++) {
        const matched = regex ? regex.test(lines[i]) : lines[i].toLowerCase().includes(lowerQuery);
        if (matched) {
          hits.push(`${rel}:${i + 1}: ${lines[i].trim().slice(0, 160)}`);
          if (hits.length >= maxHits) break;
        }
      }
    };

    const scan = (current: string) => {
      if (hits.length >= maxHits || !fs.existsSync(current)) return;
      const rootStat = fs.statSync(current);
      if (rootStat.isFile()) {
        scanFile(current);
        return;
      }
      if (!rootStat.isDirectory()) return;
      const items = fs.readdirSync(current, { withFileTypes: true });
      for (const item of items) {
        if (hits.length >= maxHits) break;
        if (IGNORED_DIRS.has(item.name)) continue;
        const full = path.join(current, item.name);
        if (item.isDirectory()) {
          scan(full);
        } else {
          scanFile(full);
        }
      }
    };

    scan(dir);
    return hits;
  }
}
