import type {
  ApprovalRequest,
  ClarifyingQuestionItem,
  QuestionOption,
  QuestionType,
} from './types';

export interface DerivedPermissionScope {
  /** Narrow, non-wildcard scope identifier (never '*' or global). */
  scopeKey: string;
  /** Human-readable explanation of what "Always allow" grants for this project. */
  scopeLabel: string;
  /** True only when the action is non-destructive / safe enough for narrow project-scoped persistence. */
  allowAlwaysEligible: boolean;
  /** Whether the operation can normally be undone or reversed. */
  reversible: boolean;
  /** Concise target shown in the permission prompt (command, file path, host, or branch). */
  target: string;
  /** Parsed command tokens if this is a command execution approval. */
  parsedArgs: string[];
}

const NEVER_ALLOW_ALWAYS_CATEGORIES = new Set([
  'destructive_filesystem',
  'destructive_git',
  'database_or_infra',
  'inline_code_eval',
  'process_control',
]);

const DESTRUCTIVE_CMD_PATTERNS = [
  /\brm\b/i,
  /\brmdir\b/i,
  /\bunlink\b/i,
  /\bshred\b/i,
  /\bgit\s+(reset\s+--hard|clean\s+-[a-z]*f|push\s+.*(-f|--force|--force-with-lease)|branch\s+-D|rebase)\b/i,
  /\b(drop\s+table|drop\s+database|truncate\s+table|delete\s+from)\b/i,
  /\b(kill|killall|pkill|shutdown|reboot)\b/i,
  /\bchmod\b|\bchown\b/i,
];

function tokenizeCommand(command: string): string[] {
  const tokens: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i];
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (current) {
        tokens.push(current);
        current = '';
      }
      continue;
    }
    current += ch;
  }
  if (current) tokens.push(current);
  return tokens;
}

function extractUrlHostname(tokens: string[]): string | null {
  for (const token of tokens) {
    if (/^https?:\/\//i.test(token)) {
      try {
        return new URL(token).hostname.toLowerCase();
      } catch {
        return null;
      }
    }
  }
  return null;
}

/**
 * Derives a strictly narrow, project-scoped permission descriptor for any approval request.
 * Critical, irreversible, secret-access, or destructive actions are NEVER eligible for "Always allow".
 */
export function computeNarrowPermissionScope(
  actionType: ApprovalRequest['actionType'],
  details: Record<string, unknown>,
  riskLevel: ApprovalRequest['riskLevel'] = 'high'
): DerivedPermissionScope {
  const command = typeof details.command === 'string' ? details.command.trim() : '';
  const targetPath = typeof details.path === 'string' ? details.path.trim() : '';
  const category = typeof details.category === 'string' ? details.category.trim() : '';
  const tokens = command ? tokenizeCommand(command) : [];

  if (actionType === 'secret_access') {
    return {
      scopeKey: 'secret:once-only',
      scopeLabel: 'One-time approval only',
      allowAlwaysEligible: false,
      reversible: false,
      target: targetPath || String(details.target ?? 'Protected credential'),
      parsedArgs: tokens,
    };
  }

  if (actionType === 'file_delete') {
    return {
      scopeKey: `file_delete:${targetPath || 'unknown'}`,
      scopeLabel: 'One-time approval only (file deletions cannot be auto-approved)',
      allowAlwaysEligible: false,
      reversible: false,
      target: targetPath || 'Selected file',
      parsedArgs: tokens,
    };
  }

  const isDestructive =
    riskLevel === 'critical' ||
    NEVER_ALLOW_ALWAYS_CATEGORIES.has(category) ||
    (command.length > 0 && DESTRUCTIVE_CMD_PATTERNS.some((rx) => rx.test(command)));

  if (actionType === 'command' && tokens.length > 0) {
    const bin = tokens[0].toLowerCase().replace(/^.*\//, '');
    const sub = tokens[1] && !tokens[1].startsWith('-') ? tokens[1].toLowerCase() : '';

    // Package manager mutations: narrow to exact manager + subcommand (e.g. npm:install, pip:install)
    if (['npm', 'pnpm', 'yarn', 'bun', 'npx', 'pip', 'pip3', 'uv', 'cargo', 'go', 'composer'].includes(bin)) {
      const scopeSub = sub || 'run';
      return {
        scopeKey: `cmd:${bin}:${scopeSub}`,
        scopeLabel: `Allow "${bin} ${scopeSub}" commands in this project`,
        allowAlwaysEligible: !isDestructive,
        reversible: true,
        target: command,
        parsedArgs: tokens,
      };
    }

    // Network transfer commands: narrow strictly to exact command + destination host (never wildcard hosts)
    if (['curl', 'wget', 'http', 'httpie'].includes(bin)) {
      const host = extractUrlHostname(tokens);
      const hasWriteFlag = tokens.some((t) => /^(-X|--request|-d|--data|-F|--form|-T|--upload-file)$/i.test(t));
      return {
        scopeKey: host ? `cmd:${bin}:host:${host}` : `cmd:${bin}:once-only`,
        scopeLabel: host
          ? `Allow read-only "${bin}" requests to ${host} in this project`
          : 'One-time approval only (destination host not explicit)',
        allowAlwaysEligible: Boolean(host) && !hasWriteFlag && !isDestructive,
        reversible: !hasWriteFlag,
        target: command,
        parsedArgs: tokens,
      };
    }

    // Git commands: narrow to exact subcommand, disallow destructive/force ops
    if (bin === 'git') {
      const scopeSub = sub || 'op';
      const isForce = tokens.some((t) => t === '-f' || t === '--force' || t === '--hard' || t === '-D');
      const isRemotePush = scopeSub === 'push';
      return {
        scopeKey: `cmd:git:${scopeSub}`,
        scopeLabel: isRemotePush
          ? 'Allow "git push" for this project'
          : `Allow "git ${scopeSub}" in this project`,
        allowAlwaysEligible: !isDestructive && !isForce && !isRemotePush,
        reversible: !isDestructive && !isForce && !isRemotePush,
        target: command,
        parsedArgs: tokens,
      };
    }

    // Other binaries: narrow to binary + subcommand if non-destructive
    const scopeKey = sub ? `cmd:${bin}:${sub}` : `cmd:${bin}`;
    return {
      scopeKey,
      scopeLabel: sub
        ? `Allow "${bin} ${sub}" commands in this project`
        : `Allow "${bin}" commands in this project`,
      allowAlwaysEligible: !isDestructive,
      reversible: !isDestructive,
      target: command,
      parsedArgs: tokens,
    };
  }

  if (actionType === 'git_write') {
    const op = String(details.operation ?? details.category ?? 'write').toLowerCase();
    return {
      scopeKey: `git_write:${op}`,
      scopeLabel: `Allow local Git "${op}" operations in this project`,
      allowAlwaysEligible: !isDestructive && op !== 'push' && op !== 'reset',
      reversible: !isDestructive,
      target: command || targetPath || op,
      parsedArgs: tokens,
    };
  }

  if (actionType === 'external_network') {
    const urlStr = typeof details.url === 'string' ? details.url : '';
    let host = '';
    try {
      if (urlStr) host = new URL(urlStr).hostname.toLowerCase();
    } catch {
      host = '';
    }
    return {
      scopeKey: host ? `net:host:${host}` : 'net:once-only',
      scopeLabel: host
        ? `Allow network requests to ${host} in this project`
        : 'One-time approval only',
      allowAlwaysEligible: Boolean(host) && !isDestructive,
      reversible: true,
      target: urlStr || command || 'External network request',
      parsedArgs: tokens,
    };
  }

  return {
    scopeKey: `action:${actionType}:once-only`,
    scopeLabel: 'One-time approval only',
    allowAlwaysEligible: false,
    reversible: !isDestructive,
    target: command || targetPath || actionType,
    parsedArgs: tokens,
  };
}

/**
 * Regex detecting LLM-emitted redundant "Other / Custom / Specify" options that duplicate
 * the built-in custom write-in box in WorkspaceQuestionDock.
 */
const REDUNDANT_OTHER_OPTION_RX =
  /^(other|custom|something else|none of the above|specify|type your own|other\s*\(.*\)|custom\s*\(.*\)|other\s*[-:—].*)$/i;

export function isRedundantOtherOption(label: string): boolean {
  const cleaned = label.trim().replace(/^\d+[.)]\s*/, '').trim();
  if (!cleaned) return true;
  if (REDUNDANT_OTHER_OPTION_RX.test(cleaned)) return true;
  if (/^other\b/i.test(cleaned) && /(specify|custom|explain|type|own|enter)/i.test(cleaned)) {
    return true;
  }
  return false;
}

const VALID_QUESTION_TYPES = new Set<QuestionType>([
  'single_select',
  'multi_select',
  'short_text',
  'long_text',
  'config',
  'preference',
]);

/**
 * Normalizes LLM-produced clarifying questions:
 * - Strips duplicate "Other (specify)" / "Custom" options (since the UI provides one clean write-in box)
 * - Deduplicates option labels
 * - Supports all 6 question types (`single_select`, `multi_select`, `short_text`, `long_text`, `config`, `preference`)
 * - Preserves text-only questions (`short_text` / `long_text`) without requiring options
 */
export function normalizeClarifyingQuestions(rawQuestions: unknown[]): ClarifyingQuestionItem[] {
  const normalized: ClarifyingQuestionItem[] = [];

  for (let idx = 0; idx < Math.min(rawQuestions.length, 6); idx += 1) {
    const raw = rawQuestions[idx];
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as Record<string, unknown>;
    const questionText = String(item.question ?? '').trim();
    if (!questionText) continue;

    const rawType = typeof item.questionType === 'string' ? (item.questionType.trim() as QuestionType) : undefined;
    const explicitType = rawType && VALID_QUESTION_TYPES.has(rawType) ? rawType : undefined;

    const rawOptions = Array.isArray(item.options) ? item.options : [];
    const seenLabels = new Set<string>();
    const options: QuestionOption[] = [];

    for (let optIdx = 0; optIdx < rawOptions.length; optIdx += 1) {
      const optRaw = rawOptions[optIdx];
      if (typeof optRaw === 'string') {
        const label = optRaw.trim();
        if (!label || isRedundantOtherOption(label)) continue;
        const key = label.toLowerCase();
        if (seenLabels.has(key)) continue;
        seenLabels.add(key);
        options.push({ id: `opt_${idx + 1}_${options.length + 1}`, label });
        continue;
      }
      if (!optRaw || typeof optRaw !== 'object') continue;
      const o = optRaw as Record<string, unknown>;
      const label = String(o.label ?? '').trim();
      if (!label || isRedundantOtherOption(label)) continue;
      const key = label.toLowerCase();
      if (seenLabels.has(key)) continue;
      seenLabels.add(key);
      const description = typeof o.description === 'string' && o.description.trim() ? o.description.trim() : undefined;
      options.push({
        id: String(o.id ?? `opt_${idx + 1}_${options.length + 1}`),
        label,
        description,
        recommended: Boolean(o.recommended),
      });
    }

    const isTextOnlyType = explicitType === 'short_text' || explicitType === 'long_text';
    const resolvedType: QuestionType =
      explicitType ??
      (options.length === 0
        ? 'short_text'
        : Boolean(item.multiSelect)
          ? 'multi_select'
          : 'single_select');

    const multiSelect = resolvedType === 'multi_select' || Boolean(item.multiSelect);

    // If it was meant to be selectable with options but all options were invalid, gracefully turn it into short_text
    const finalType: QuestionType = !isTextOnlyType && options.length === 0 ? 'short_text' : resolvedType;

    normalized.push({
      id: String(item.id ?? `q_${idx + 1}`),
      question: questionText,
      context: typeof item.context === 'string' && item.context.trim() ? item.context.trim() : undefined,
      questionType: finalType,
      multiSelect: finalType === 'multi_select' || (finalType !== 'short_text' && finalType !== 'long_text' && multiSelect),
      options: finalType === 'short_text' || finalType === 'long_text' ? [] : options.slice(0, 6),
      allowCustom: item.allowCustom !== false,
      customPlaceholder:
        typeof item.customPlaceholder === 'string' && item.customPlaceholder.trim()
          ? item.customPlaceholder.trim()
          : undefined,
    });
  }

  return normalized;
}
