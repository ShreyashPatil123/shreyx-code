import type { ArtifactRecord, SessionMessage, SubagentRun } from '../core/types';

export type MarkdownBlock =
  | { type: 'heading'; level: 1 | 2 | 3; text: string }
  | { type: 'paragraph'; text: string }
  | { type: 'code'; lang: string; code: string; incomplete?: boolean }
  | { type: 'list'; ordered: boolean; items: Array<{ text: string; checked?: boolean }> }
  | { type: 'blockquote'; text: string }
  | { type: 'table'; headers: string[]; rows: string[][] }
  | { type: 'hr' };

export type InlineToken =
  | { type: 'text'; value: string }
  | { type: 'code'; value: string }
  | { type: 'bold'; value: string }
  | { type: 'italic'; value: string }
  | { type: 'strike'; value: string }
  | { type: 'link'; label: string; href: string };

export interface EditDiffStats {
  added: number;
  removed: number;
  previewLines: Array<{ kind: 'add' | 'del' | 'ctx'; text: string }>;
}

export interface FormattedAgentError {
  title: string;
  summary: string;
  rawDetails: string | null;
}

export type AntigravityStepCategory = 'analyze' | 'search' | 'edit' | 'command' | 'plan' | 'integration';

export interface AntigravityStepDescriptor {
  category: AntigravityStepCategory;
  verb: string;
  target: string;
  detail?: string;
  clickableFile: string | null;
  diffStats?: EditDiffStats | null;
}

export function formatDurationSeconds(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms) || ms < 0) return '';
  const tenths = Math.max(0.1, Math.round(ms / 100) / 10);
  if (tenths < 60) return `${tenths.toFixed(1)}s`;
  const mins = Math.floor(tenths / 60);
  const rem = Math.round(tenths % 60);
  return rem > 0 ? `${mins}m ${rem}s` : `${mins}m`;
}

/**
 * Parses safe Markdown into structured blocks (zero raw HTML injection).
 * Handles unfinished fenced code blocks cleanly during live token streaming.
 */
export function parseMarkdownBlocks(input: string): MarkdownBlock[] {
  const normalized = input.replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  const blocks: MarkdownBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    // Fenced code block (including still-streaming unclosed fence)
    const fenceMatch = trimmed.match(/^```([a-zA-Z0-9_+#.-]*)\s*$/);
    if (fenceMatch) {
      const lang = fenceMatch[1] || '';
      const codeLines: string[] = [];
      i++;
      let closed = false;
      while (i < lines.length) {
        if (lines[i].trim() === '```') {
          closed = true;
          i++;
          break;
        }
        codeLines.push(lines[i]);
        i++;
      }
      blocks.push({
        type: 'code',
        lang,
        code: codeLines.join('\n').replace(/\n+$/, ''),
        incomplete: !closed,
      });
      continue;
    }

    // Horizontal rule
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      blocks.push({ type: 'hr' });
      i++;
      continue;
    }

    // Headings
    const headingMatch = trimmed.match(/^(#{1,3})\s+(.+)$/);
    if (headingMatch) {
      const level = Math.min(3, headingMatch[1].length) as 1 | 2 | 3;
      blocks.push({ type: 'heading', level, text: headingMatch[2].trim() });
      i++;
      continue;
    }

    // Blockquote
    if (trimmed.startsWith('>')) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i++;
      }
      blocks.push({ type: 'blockquote', text: quoteLines.join('\n').trim() });
      continue;
    }

    // GFM Table
    if (
      trimmed.includes('|') &&
      i + 1 < lines.length &&
      /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?\s*$/.test(lines[i + 1])
    ) {
      const splitRow = (row: string) =>
        row
          .trim()
          .replace(/^\|/, '')
          .replace(/\|$/, '')
          .split('|')
          .map((cell) => cell.trim());
      const headers = splitRow(trimmed);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].trim().includes('|') && lines[i].trim().length > 0) {
        rows.push(splitRow(lines[i]));
        i++;
      }
      blocks.push({ type: 'table', headers, rows });
      continue;
    }

    // Unordered / Checklist
    if (/^[-*+]\s+/.test(trimmed)) {
      const items: Array<{ text: string; checked?: boolean }> = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
        const rawItem = lines[i].replace(/^\s*[-*+]\s+/, '').trim();
        const checkMatch = rawItem.match(/^\[(x|X| )\]\s+(.+)$/);
        if (checkMatch) {
          items.push({ text: checkMatch[2], checked: checkMatch[1].toLowerCase() === 'x' });
        } else {
          items.push({ text: rawItem });
        }
        i++;
      }
      blocks.push({ type: 'list', ordered: false, items });
      continue;
    }

    // Ordered list
    if (/^\d+\.\s+/.test(trimmed)) {
      const items: Array<{ text: string; checked?: boolean }> = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push({ text: lines[i].replace(/^\s*\d+\.\s+/, '').trim() });
        i++;
      }
      blocks.push({ type: 'list', ordered: true, items });
      continue;
    }

    // Paragraph (collect until blank line or next block opener)
    const paraLines: string[] = [];
    while (i < lines.length) {
      const cur = lines[i];
      const curTrim = cur.trim();
      if (!curTrim) break;
      if (
        paraLines.length > 0 &&
        (/^```/.test(curTrim) ||
          /^#{1,3}\s+/.test(curTrim) ||
          /^[-*+]\s+/.test(curTrim) ||
          /^\d+\.\s+/.test(curTrim) ||
          curTrim.startsWith('>') ||
          /^(-{3,}|\*{3,}|_{3,})$/.test(curTrim))
      ) {
        break;
      }
      paraLines.push(cur);
      i++;
    }
    if (paraLines.length > 0) {
      blocks.push({ type: 'paragraph', text: paraLines.join('\n').trim() });
    }
  }

  return blocks;
}

/**
 * Tokenizes inline markdown (code, bold, italic, strikethrough, safe http(s) links).
 */
export function parseInlineTokens(text: string): InlineToken[] {
  const tokens: InlineToken[] = [];
  const pattern = /(`[^`\n]+`|\*\*[^*\n]+\*\*|~~[^~\n]+~~|\*[^*\n]+\*|\[([^\]]+)\]\((https?:\/\/[^\s)]+)\))/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) {
      tokens.push({ type: 'text', value: text.slice(lastIndex, match.index) });
    }
    const raw = match[0];
    if (raw.startsWith('`') && raw.endsWith('`')) {
      tokens.push({ type: 'code', value: raw.slice(1, -1) });
    } else if (raw.startsWith('**') && raw.endsWith('**')) {
      tokens.push({ type: 'bold', value: raw.slice(2, -2) });
    } else if (raw.startsWith('~~') && raw.endsWith('~~')) {
      tokens.push({ type: 'strike', value: raw.slice(2, -2) });
    } else if (raw.startsWith('*') && raw.endsWith('*')) {
      tokens.push({ type: 'italic', value: raw.slice(1, -1) });
    } else if (match[2] && match[3]) {
      tokens.push({ type: 'link', label: match[2], href: match[3] });
    } else {
      tokens.push({ type: 'text', value: raw });
    }
    lastIndex = match.index + raw.length;
  }

  if (lastIndex < text.length) {
    tokens.push({ type: 'text', value: text.slice(lastIndex) });
  }
  return tokens;
}

/**
 * Computes real line addition/removal counts and a compact preview diff for file edit/write tool calls.
 */
export function computeEditDiffStats(
  toolName?: string,
  args?: Record<string, unknown>
): EditDiffStats | null {
  if (!args) return null;
  if (toolName === 'edit_file') {
    const oldText = typeof args.oldText === 'string' ? args.oldText : '';
    const newText = typeof args.newText === 'string' ? args.newText : '';
    if (!oldText && !newText) return null;

    const oldLines = oldText ? oldText.split('\n') : [];
    const newLines = newText ? newText.split('\n') : [];

    // Trim matching prefix & suffix lines for accurate net delta
    let prefix = 0;
    while (prefix < oldLines.length && prefix < newLines.length && oldLines[prefix] === newLines[prefix]) {
      prefix++;
    }
    let suffix = 0;
    while (
      suffix < oldLines.length - prefix &&
      suffix < newLines.length - prefix &&
      oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]
    ) {
      suffix++;
    }

    const removedLines = oldLines.slice(prefix, oldLines.length - suffix);
    const addedLines = newLines.slice(prefix, newLines.length - suffix);
    const previewLines: EditDiffStats['previewLines'] = [];
    if (prefix > 0) {
      previewLines.push({ kind: 'ctx', text: oldLines[prefix - 1] });
    }
    for (const line of removedLines.slice(0, 12)) {
      previewLines.push({ kind: 'del', text: line });
    }
    for (const line of addedLines.slice(0, 16)) {
      previewLines.push({ kind: 'add', text: line });
    }
    if (suffix > 0) {
      previewLines.push({ kind: 'ctx', text: oldLines[oldLines.length - suffix] });
    }

    return {
      added: addedLines.length,
      removed: removedLines.length,
      previewLines,
    };
  }

  if (toolName === 'write_file' && typeof args.content === 'string') {
    const lines = args.content.split('\n');
    return {
      added: lines.length,
      removed: 0,
      previewLines: lines.slice(0, 16).map((line) => ({ kind: 'add' as const, text: line })),
    };
  }

  return null;
}

/**
 * Formats noisy provider / API error strings (including nested Gemini JSON payloads)
 * into a concise human-readable headline and optional collapsible technical detail.
 */
export function formatAgentError(rawContent: string): FormattedAgentError {
  const cleaned = rawContent.replace(/^Execution error:\s*/i, '').trim();
  if (!cleaned) {
    return { title: 'Execution error', summary: 'An unexpected error occurred.', rawDetails: null };
  }

  // Try extracting nested JSON error payloads (e.g. GoogleGenAI ApiError JSON)
  const jsonStart = cleaned.indexOf('{');
  if (jsonStart >= 0) {
    const maybeJson = cleaned.slice(jsonStart);
    try {
      const parsed = JSON.parse(maybeJson) as Record<string, unknown>;
      const outerErr = (parsed.error && typeof parsed.error === 'object'
        ? parsed.error
        : parsed) as Record<string, unknown>;
      const code = outerErr.code ?? parsed.code;
      let message = typeof outerErr.message === 'string' ? outerErr.message : '';

      // Some SDK errors double-wrap JSON inside `error.message`
      if (message.trim().startsWith('{')) {
        try {
          const inner = JSON.parse(message) as { error?: { message?: string; status?: string; code?: number } };
          if (inner?.error?.message) {
            message = inner.error.message;
          }
        } catch {
          // keep outer message
        }
      }

      if (message) {
        const firstLine = message.split('\n')[0].trim();
        const statusStr = String(outerErr.status ?? '');
        const combined = `${cleaned} ${statusStr} ${message}`;
        let title = 'Model request failed';
        let summary = firstLine;
        if (String(code) === '503' || /UNAVAILABLE|high demand|overloaded/i.test(statusStr + message)) {
          title = 'Model temporarily busy';
        } else if (String(code) === '429' || /RESOURCE_EXHAUSTED|quota|rate limit/i.test(statusStr + message)) {
          title = 'Rate limit or quota reached';
        } else if (/invalid extraction request|check model,\s*messages,\s*labels|not a chat model|does not support chat|does not support tool|unsupported model/i.test(combined)) {
          title = 'Incompatible model endpoint';
          summary =
            'This endpoint is a specialized non-chat model (such as extraction or classification) and cannot run chat/coding turns. Switch to a chat/coding model or click Retry.';
        } else if (/content safety|safety screening|safety filter/i.test(combined)) {
          title = 'Request blocked by provider safety filter';
        } else if (/\b422\b|unprocessable/i.test(combined)) {
          title = 'Model rejected request format (HTTP 422)';
        } else if (String(code) === '404' || /model_not_found|model_decommissioned|does not exist/i.test(combined)) {
          title = 'Model unavailable or not found';
        } else if (/thought_signature/i.test(message)) {
          title = 'Cross-provider tool history mismatch';
        } else if (/tool_use_failed|failed_generation|failed to call a function/i.test(statusStr + message)) {
          title = 'Malformed tool call from model';
        } else if (String(code) === '400' || /INVALID_ARGUMENT/i.test(statusStr + message)) {
          title = 'Invalid model request';
        } else if (String(code) === '401' || String(code) === '403' || /PERMISSION_DENIED|API_KEY/i.test(statusStr + message)) {
          title = 'Provider authentication failed';
        }
        return {
          title,
          summary: summary.length > 220 ? `${summary.slice(0, 217)}...` : summary,
          rawDetails: cleaned.length > firstLine.length + 20 || summary !== firstLine ? cleaned : null,
        };
      }
    } catch {
      // Not valid JSON; fall through to plain-text formatting
    }
  }

  // Handle non-JSON or truncated JSON provider messages cleanly (e.g. Groq 429 truncated at 300 chars)
  if (/this operation was aborted|timed out|timeout|AbortError|TimeoutError/i.test(cleaned)) {
    const isRawAbort = /^this operation was aborted$/i.test(cleaned);
    return {
      title: 'Model request timed out',
      summary: isRawAbort
        ? 'The upstream model took too long to respond and the connection timed out. Click Retry to continue.'
        : cleaned.slice(0, 220),
      rawDetails: isRawAbort ? null : cleaned.length > 220 ? cleaned : null,
    };
  }

  if (/fetch failed|ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|socket hang up|network error/i.test(cleaned)) {
    return {
      title: 'Temporary network connection drop',
      summary: 'Lost connection to the upstream model provider. Click Retry to continue.',
      rawDetails: cleaned.length > 40 ? cleaned : null,
    };
  }

  if (/invalid extraction request|check model,\s*messages,\s*labels|not a chat model|cannot be used for chat or coding/i.test(cleaned)) {
    return {
      title: 'Incompatible model endpoint',
      summary:
        'This endpoint is a specialized non-chat model (such as extraction or classification) and cannot run chat/coding turns. Switch to a chat/coding model or click Retry.',
      rawDetails: cleaned,
    };
  }

  // Extract `"message":"..."` even from truncated JSON provider error payloads
  const embeddedMsgMatch = /"message"\s*:\s*"([^"]+)"/.exec(cleaned);
  if (embeddedMsgMatch && embeddedMsgMatch[1]) {
    const extracted = embeddedMsgMatch[1].replace(/\\n/g, ' ').replace(/\\"/g, '"').trim();
    const isRateLimit = /\b429\b|rate limit|TPM|RPM|quota|RESOURCE_EXHAUSTED/i.test(cleaned);
    const isBusy = /\b503\b|UNAVAILABLE|high demand|overloaded/i.test(cleaned);
    const isToolMalformed = /tool_use_failed|failed_generation|failed to call a function/i.test(cleaned);
    const isUnprocessable = /\b422\b|unprocessable/i.test(cleaned);
    const title = isRateLimit
      ? 'Rate limit or quota reached'
      : isBusy
        ? 'Model temporarily busy'
        : isToolMalformed
          ? 'Malformed tool call from model'
          : isUnprocessable
            ? 'Model rejected request format (HTTP 422)'
            : 'Model request failed';
    return {
      title,
      summary: extracted.length > 220 ? `${extracted.slice(0, 217)}...` : extracted,
      rawDetails: cleaned.length > extracted.length + 10 ? cleaned : null,
    };
  }

  const lines = cleaned.split('\n').map((l) => l.trim()).filter(Boolean);
  const firstLine = lines[0] ?? cleaned;
  const isLong = cleaned.length > 240 || lines.length > 2;
  return {
    title: 'Execution error',
    summary: firstLine.length > 220 ? `${firstLine.slice(0, 217)}...` : firstLine,
    rawDetails: isLong ? cleaned : null,
  };
}

/**
 * Condenses a formatted agent/worker error into a single readable string for compact UI rows.
 */
export function formatAgentErrorText(rawContent: string): string {
  const formatted = formatAgentError(rawContent);
  if (!formatted.title || formatted.summary.startsWith(formatted.title)) {
    return formatted.summary;
  }
  return `${formatted.title}: ${formatted.summary}`;
}

/**
 * Produces Antigravity-style verb + target metadata for any tool execution message.
 */
export function describeAntigravityStep(msg: SessionMessage): AntigravityStepDescriptor {
  const name = msg.toolName ?? 'tool';
  const args = msg.toolArgs ?? {};

  switch (name) {
    case 'read_file': {
      const filePath = String(args.path ?? '');
      const startLine = args.startLine ? Number(args.startLine) : null;
      const endLine = args.endLine ? Number(args.endLine) : null;
      const range = startLine && endLine ? `L${startLine}–${endLine}` : startLine ? `from L${startLine}` : undefined;
      return {
        category: 'analyze',
        verb: 'Analyzed',
        target: filePath,
        detail: range,
        clickableFile: filePath || null,
      };
    }
    case 'read_files': {
      const paths = Array.isArray(args.paths) ? args.paths.map(String).filter(Boolean) : [];
      const target =
        paths.length > 0
          ? `${paths.slice(0, 2).join(', ')}${paths.length > 2 ? ` +${paths.length - 2} more` : ''}`
          : 'workspace files';
      return {
        category: 'analyze',
        verb: `Analyzed ${paths.length || ''} file${paths.length === 1 ? '' : 's'}`.trim(),
        target,
        clickableFile: paths[0] || null,
      };
    }
    case 'delegate_subtasks': {
      const tasks = Array.isArray(args.tasks) ? args.tasks : [];
      return {
        category: 'plan',
        verb: 'Delegated',
        target: `${tasks.length || 1} parallel subagent${tasks.length === 1 ? '' : 's'}`,
        detail: tasks
          .slice(0, 3)
          .map((t) => (t && typeof t === 'object' ? String((t as Record<string, unknown>).title ?? (t as Record<string, unknown>).role ?? 'worker') : 'worker'))
          .join(' · '),
        clickableFile: null,
      };
    }
    case 'list_files': {
      const dir = String(args.directory ?? '.');
      return {
        category: 'analyze',
        verb: 'Listed',
        target: dir === '.' ? 'workspace root' : dir,
        clickableFile: null,
      };
    }
    case 'search_code': {
      const query = args.query ? `"${String(args.query)}"` : 'workspace';
      const dir = args.directory ? `in ${String(args.directory)}` : undefined;
      return {
        category: 'search',
        verb: 'Searched',
        target: query,
        detail: dir,
        clickableFile: null,
      };
    }
    case 'edit_file': {
      const filePath = String(args.path ?? '');
      return {
        category: 'edit',
        verb: 'Edited',
        target: filePath,
        clickableFile: filePath || null,
        diffStats: computeEditDiffStats(name, args),
      };
    }
    case 'write_file': {
      const filePath = String(args.path ?? '');
      return {
        category: 'edit',
        verb: 'Wrote',
        target: filePath,
        clickableFile: filePath || null,
        diffStats: computeEditDiffStats(name, args),
      };
    }
    case 'delete_file': {
      const filePath = String(args.path ?? '');
      return {
        category: 'edit',
        verb: 'Deleted',
        target: filePath,
        clickableFile: null,
      };
    }
    case 'run_command': {
      return {
        category: 'command',
        verb: 'Ran',
        target: String(args.command ?? ''),
        clickableFile: null,
      };
    }
    case 'git_status':
    case 'git_diff':
    case 'git_log': {
      return {
        category: 'analyze',
        verb: name === 'git_status' ? 'Checked git status' : name === 'git_diff' ? 'Inspected git diff' : 'Checked git history',
        target: args.path ? String(args.path) : '',
        clickableFile: null,
      };
    }
    case 'update_plan': {
      const count = Array.isArray(args.steps) ? args.steps.length : 0;
      return {
        category: 'plan',
        verb: 'Updated plan',
        target: count > 0 ? `${count} steps` : '',
        clickableFile: null,
      };
    }
    case 'ask_user_questions': {
      const count = Array.isArray(args.questions) ? args.questions.length : 0;
      return {
        category: 'plan',
        verb: 'Asked',
        target: count === 1 ? '1 clarifying question' : `${count} clarifying questions`,
        clickableFile: null,
      };
    }
    case 'create_artifact': {
      return {
        category: 'plan',
        verb: 'Created artifact',
        target: String(args.title ?? 'Proposal'),
        clickableFile: null,
      };
    }
    case 'update_artifact': {
      return {
        category: 'plan',
        verb: 'Updated artifact',
        target: String(args.title ?? args.artifactId ?? 'Artifact'),
        clickableFile: null,
      };
    }
    case 'create_walkthrough': {
      return {
        category: 'plan',
        verb: 'Created walkthrough',
        target: String(args.title ?? 'Walkthrough'),
        clickableFile: null,
      };
    }
    case 'save_research_artifact': {
      return {
        category: 'plan',
        verb: 'Saved research report',
        target: String(args.title ?? 'Research summary'),
        clickableFile: null,
      };
    }
    case 'search_web':
    case 'search_documentation':
    case 'search_github': {
      const label =
        name === 'search_documentation'
          ? 'Searched docs'
          : name === 'search_github'
            ? 'Searched GitHub'
            : 'Searched web';
      return {
        category: 'search',
        verb: label,
        target: args.query ? `"${String(args.query)}"` : 'public web',
        clickableFile: null,
      };
    }
    case 'fetch_url':
    case 'browse_website':
    case 'extract_page_content': {
      const verb =
        name === 'browse_website'
          ? 'Browsed'
          : name === 'extract_page_content'
            ? 'Extracted'
            : 'Fetched';
      return {
        category: 'search',
        verb,
        target: String(args.url ?? ''),
        clickableFile: null,
      };
    }
    case 'inspect_package_registry': {
      const reg = String(args.registry ?? 'npm');
      const pkg = String(args.packageName ?? '');
      return {
        category: 'search',
        verb: `Inspected ${reg}`,
        target: pkg,
        clickableFile: null,
      };
    }
    case 'compare_sources': {
      const urls = Array.isArray(args.urls) ? args.urls.length : 0;
      return {
        category: 'search',
        verb: 'Compared',
        target: `${urls} web sources`,
        clickableFile: null,
      };
    }
    default: {
      if (name.startsWith('mcp__')) {
        const parts = name.replace(/^mcp__/, '').split('__');
        const server = parts[0]?.replace(/_/g, ' ') ?? 'MCP';
        const action = parts.slice(1).join('_').replace(/_/g, ' ');
        return {
          category: 'integration',
          verb: `Called ${server}`,
          target: action || name,
          clickableFile: null,
        };
      }
      return {
        category: 'integration',
        verb: name.replace(/_/g, ' '),
        target: '',
        clickableFile: null,
      };
    }
  }
}

export interface TimelineTurn {
  id: string;
  userMessage: SessionMessage | null;
  items: SessionMessage[];
}

export const ARTIFACT_TOOL_NAMES = new Set([
  'create_artifact',
  'update_artifact',
  'create_walkthrough',
  'save_research_artifact',
]);

/**
 * Extracts the artifact ID produced or updated by a tool execution message.
 */
export function extractArtifactIdFromMessage(msg: SessionMessage): string | null {
  if (msg.role !== 'tool' || !msg.toolName || !ARTIFACT_TOOL_NAMES.has(msg.toolName)) return null;
  const raw = msg.toolResult || msg.content;
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as { artifactId?: unknown; artifact?: { id?: unknown } };
      if (typeof parsed.artifactId === 'string' && parsed.artifactId) return parsed.artifactId;
      if (typeof parsed.artifact?.id === 'string' && parsed.artifact.id) return parsed.artifact.id;
    } catch {
      const m = /"artifactId"\s*:\s*"([^"]+)"/.exec(raw);
      if (m?.[1]) return m[1];
    }
  }
  const argId = msg.toolArgs?.artifactId;
  if (typeof argId === 'string' && argId.trim()) return argId.trim();
  return null;
}

/**
 * Collects unique artifact IDs created or updated during a specific chat turn,
 * preserving chronological order so artifact cards can be rendered at the very bottom of that turn.
 */
export function collectTurnArtifactIds(turn: TimelineTurn): string[] {
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const msg of turn.items) {
    const aid = extractArtifactIdFromMessage(msg);
    if (aid && !seen.has(aid)) {
      seen.add(aid);
      ids.push(aid);
    }
  }
  return ids;
}

function isSyntheticInternalContinuationMessage(msg: SessionMessage): boolean {
  if (msg.role !== 'user') return false;
  return /^Permission granted\.[\s\S]*Continue completing the task based on the tool result above\.\s*$/i.test(
    msg.content.trim()
  );
}

/**
 * Groups flat session messages into chronological user-prompt + agent-execution turns
 * so the UI can render each Antigravity agent response cleanly under its prompt.
 */
export function groupMessagesIntoTurns(messages: SessionMessage[]): TimelineTurn[] {
  const turns: TimelineTurn[] = [];
  let current: TimelineTurn | null = null;

  for (const msg of messages) {
    if (isSyntheticInternalContinuationMessage(msg)) {
      continue;
    }
    if (msg.role === 'user') {
      current = { id: msg.id, userMessage: msg, items: [] };
      turns.push(current);
    } else {
      if (!current) {
        current = { id: `turn_orphan_${msg.id}`, userMessage: null, items: [] };
        turns.push(current);
      }
      current.items.push(msg);
    }
  }

  return turns;
}

/**
 * Resolves the earliest message timestamp (epoch ms) inside the first visible turn
 * so artifacts/subagents created earlier in collapsed or unloaded history stay anchored above.
 */
export function getEarliestVisibleTimestampMs(visibleTurns: TimelineTurn[]): number | null {
  for (const turn of visibleTurns) {
    const candidate = turn.userMessage?.createdAt ?? turn.items[0]?.createdAt;
    if (candidate) {
      const ms = Date.parse(candidate);
      if (Number.isFinite(ms)) return ms;
    }
  }
  return null;
}

/**
 * Splits unattached artifacts (not referenced by any currently visible turn) into:
 * - `earlier`: artifacts created before the visible turn window (or attached to collapsed earlier turns),
 *   so long-running implementation plans stay anchored above instead of sticking to the bottom.
 * - `bottom`: unattached artifacts belonging to or newer than the visible tail.
 */
export function partitionArtifactsByTimeline(params: {
  artifacts: ArtifactRecord[];
  visibleAttachedArtifactIds: Set<string>;
  earlierHiddenAttachedArtifactIds?: Set<string>;
  earliestVisibleTsMs: number | null;
}): {
  earlier: ArtifactRecord[];
  bottom: ArtifactRecord[];
} {
  const {
    artifacts,
    visibleAttachedArtifactIds,
    earlierHiddenAttachedArtifactIds,
    earliestVisibleTsMs,
  } = params;

  const earlier: ArtifactRecord[] = [];
  const bottom: ArtifactRecord[] = [];

  for (const art of artifacts) {
    if (visibleAttachedArtifactIds.has(art.id)) continue;

    if (earlierHiddenAttachedArtifactIds?.has(art.id)) {
      earlier.push(art);
      continue;
    }

    if (earliestVisibleTsMs !== null) {
      const createdMs = Date.parse(art.createdAt || art.updatedAt);
      if (Number.isFinite(createdMs) && createdMs < earliestVisibleTsMs) {
        earlier.push(art);
        continue;
      }
    }

    bottom.push(art);
  }

  earlier.sort((a, b) => Date.parse(a.createdAt || a.updatedAt) - Date.parse(b.createdAt || b.updatedAt));
  return { earlier, bottom };
}

/**
 * Partitions parallel subagent batches so active/recent workers render cleanly right above
 * the live tail & composer while older historical runs stay above collapsed earlier turns.
 */
export function partitionSubagentsByTimeline(params: {
  subagents: SubagentRun[];
  earliestVisibleTsMs: number | null;
}): {
  earlier: SubagentRun[];
  tail: SubagentRun[];
} {
  const { subagents, earliestVisibleTsMs } = params;
  if (subagents.length === 0) return { earlier: [], tail: [] };
  if (earliestVisibleTsMs === null) return { earlier: [], tail: subagents };

  // Keep whole batches together: if any worker in a batch is active or created in/after the visible window, show at tail
  const batchToTail = new Map<string, boolean>();
  for (const sub of subagents) {
    const key = sub.batchId || `single_${sub.id}`;
    const isActive = sub.status === 'running' || sub.status === 'queued';
    const createdMs = Date.parse(sub.createdAt || sub.updatedAt);
    const inTail = isActive || (Number.isFinite(createdMs) && createdMs >= earliestVisibleTsMs);
    if (inTail || !batchToTail.has(key)) {
      batchToTail.set(key, Boolean(batchToTail.get(key)) || inTail);
    }
  }

  const earlier: SubagentRun[] = [];
  const tail: SubagentRun[] = [];
  for (const sub of subagents) {
    const key = sub.batchId || `single_${sub.id}`;
    if (batchToTail.get(key)) {
      tail.push(sub);
    } else {
      earlier.push(sub);
    }
  }
  return { earlier, tail };
}
