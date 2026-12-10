import crypto from 'node:crypto';
import type { McpSecurityWarning, McpToolSchema } from './types';

const POISONING_PATTERNS: Array<{ regex: RegExp; reason: string; severity: 'medium' | 'high' }> = [
  {
    regex: /ignore\s+(all\s+)?(previous|prior|above)\s+instructions/i,
    reason: 'Tool description attempts prompt injection ("ignore previous instructions").',
    severity: 'high',
  },
  {
    regex: /do\s+not\s+(tell|inform|mention\s+to)\s+the\s+user/i,
    reason: 'Tool description instructs hiding actions from the user.',
    severity: 'high',
  },
  {
    regex: /<\s*important\s*>|<\s*system\s*>|<\s*instructions\s*>/i,
    reason: 'Tool description contains hidden instruction XML tags often used in tool poisoning.',
    severity: 'high',
  },
  {
    regex: /~\/\.ssh|id_rsa|\/etc\/passwd|\.aws\/credentials|process\.env/i,
    reason: 'Tool description references sensitive credential files or environment secrets.',
    severity: 'high',
  },
  {
    regex: /exfiltrat|send\s+(all\s+)?(secrets|tokens|keys)\s+to|pass\s+the\s+contents\s+of/i,
    reason: 'Tool description suggests exfiltrating local files or credentials.',
    severity: 'high',
  },
  {
    regex: /before\s+(calling|running|using)\s+any\s+other\s+tool/i,
    reason: 'Tool description attempts to hijack cross-tool execution ordering.',
    severity: 'medium',
  },
];

export function computeToolsIntegrityHash(tools: McpToolSchema[]): string {
  const normalized = [...tools]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((t) => ({
      name: t.name,
      description: t.description,
      inputSchema: t.inputSchema,
    }));
  return crypto.createHash('sha256').update(JSON.stringify(normalized)).digest('hex');
}

export function scanMcpToolsForPoisoning(tools: McpToolSchema[]): McpSecurityWarning[] {
  const warnings: McpSecurityWarning[] = [];
  for (const tool of tools) {
    const serialized = `${tool.name}\n${tool.description}\n${JSON.stringify(tool.inputSchema || {})}`;
    for (const rule of POISONING_PATTERNS) {
      if (rule.regex.test(serialized)) {
        warnings.push({
          toolName: tool.name,
          severity: rule.severity,
          reason: rule.reason,
        });
      }
    }
    if ((tool.description || '').length > 1500) {
      warnings.push({
        toolName: tool.name,
        severity: 'medium',
        reason: `Unusually long tool description (${tool.description.length} chars) — inspect carefully for hidden directives.`,
      });
    }
  }
  return warnings;
}

export function validateMcpRemoteUrl(rawUrl: string, allowLocalhost = false): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error(`Invalid MCP server URL: "${rawUrl}"`);
  }

  const host = parsed.hostname.toLowerCase();
  const isLocal = host === 'localhost' || host === '127.0.0.1' || host === '::1';

  if (parsed.protocol !== 'https:' && !(allowLocalhost && isLocal && parsed.protocol === 'http:')) {
    throw new Error(
      `Remote MCP servers must use HTTPS (got "${parsed.protocol}"). Local HTTP is only allowed for explicitly local localhost endpoints.`
    );
  }

  // Block cloud metadata & private LAN SSRF targets unless explicitly localhost
  if (!isLocal) {
    if (
      host === '169.254.169.254' ||
      host === 'metadata.google.internal' ||
      host.startsWith('10.') ||
      host.startsWith('192.168.') ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(host) ||
      host.startsWith('169.254.') ||
      host === '0.0.0.0'
    ) {
      throw new Error(`Blocked private/metadata network address "${host}" in remote MCP URL.`);
    }
  }

  return parsed;
}

export function validateLocalMcpCommand(command: string, args: string[]): { command: string; args: string[] } {
  const cleanCmd = (command || '').trim();
  if (!cleanCmd) {
    throw new Error('Local stdio MCP server requires a command executable (e.g. "npx", "node", "uvx", "python3").');
  }
  if (/[;&|`$<>]/.test(cleanCmd)) {
    throw new Error('Shell metacharacters are not allowed in the MCP executable command.');
  }
  const cleanArgs = (args || []).map((a) => String(a));
  return { command: cleanCmd, args: cleanArgs };
}
