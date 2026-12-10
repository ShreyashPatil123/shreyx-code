import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  PluginAgentEntry,
  PluginCommandEntry,
  PluginCompatibilityReport,
  PluginHookEntry,
  PluginMcpBundleEntry,
  PluginPermission,
  PluginSkillEntry,
  PluginSourceEcosystem,
  ShreyXPluginManifest,
} from './types';

function slugifyPlugin(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || 'plugin'
  );
}

function readMarkdownDir(dirPath: string): Array<{ file: string; name: string; content: string }> {
  if (!fs.existsSync(dirPath) || !fs.statSync(dirPath).isDirectory()) return [];
  const results: Array<{ file: string; name: string; content: string }> = [];
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      const skillFile = path.join(full, 'SKILL.md');
      if (fs.existsSync(skillFile)) {
        results.push({
          file: path.join(entry.name, 'SKILL.md'),
          name: entry.name,
          content: fs.readFileSync(skillFile, 'utf8'),
        });
      }
    } else if (entry.isFile() && /\.(md|txt)$/i.test(entry.name)) {
      results.push({
        file: entry.name,
        name: entry.name.replace(/\.(md|txt)$/i, ''),
        content: fs.readFileSync(full, 'utf8'),
      });
    }
  }
  return results;
}

function parseMcpServersField(raw: unknown): PluginMcpBundleEntry[] {
  if (!raw || typeof raw !== 'object') return [];
  const obj = ((raw as Record<string, unknown>).mcpServers ?? raw) as Record<string, Record<string, unknown>>;
  if (!obj || typeof obj !== 'object') return [];
  const entries: PluginMcpBundleEntry[] = [];
  for (const [name, cfg] of Object.entries(obj)) {
    if (!cfg || typeof cfg !== 'object') continue;
    if (typeof cfg.url === 'string') {
      entries.push({
        name,
        transport: cfg.transport === 'sse' ? 'sse' : 'streamable-http',
        url: cfg.url,
      });
    } else if (typeof cfg.command === 'string') {
      entries.push({
        name,
        transport: 'stdio',
        command: cfg.command,
        args: Array.isArray(cfg.args) ? cfg.args.map(String) : [],
      });
    }
  }
  return entries;
}

function derivePermissions(input: {
  declared?: unknown;
  hasHooks: boolean;
  hasMcp: boolean;
  hasAgents: boolean;
}): PluginPermission[] {
  const valid = new Set<PluginPermission>([
    'read_files',
    'write_files',
    'run_commands',
    'network_access',
    'mcp_servers',
    'lifecycle_hooks',
    'git_operations',
  ]);
  const set = new Set<PluginPermission>(['read_files']);
  if (Array.isArray(input.declared)) {
    for (const p of input.declared) {
      if (valid.has(String(p) as PluginPermission)) {
        set.add(String(p) as PluginPermission);
      }
    }
  }
  if (input.hasHooks) set.add('lifecycle_hooks');
  if (input.hasMcp) set.add('mcp_servers');
  if (input.hasAgents) set.add('write_files');
  return Array.from(set);
}

export function computeManifestIntegrity(manifest: ShreyXPluginManifest): string {
  return crypto.createHash('sha256').update(JSON.stringify(manifest)).digest('hex');
}

/**
 * Normalizes a raw manifest JSON from ShreyX, Claude Code, Google Antigravity, or Codex formats
 * into ShreyXPluginManifest, explicitly reporting supported vs unsupported ecosystem features.
 */
export function adaptPluginManifestJson(
  raw: Record<string, unknown>,
  detectedFormat: PluginSourceEcosystem = 'shreyx',
  extra?: {
    skillsFromDisk?: PluginSkillEntry[];
    agentsFromDisk?: PluginAgentEntry[];
    commandsFromDisk?: PluginCommandEntry[];
    mcpFromDisk?: PluginMcpBundleEntry[];
    hooksFromDisk?: PluginHookEntry[];
  }
): ShreyXPluginManifest {
  const name = String(raw.name || raw.title || 'Unnamed Plugin').trim();
  const slug = slugifyPlugin(String(raw.slug || name));
  const version = String(raw.version || '1.0.0').trim();
  const description = String(raw.description || '').trim();
  const authorRaw = raw.author;
  const publisher =
    typeof raw.publisher === 'string'
      ? raw.publisher
      : typeof authorRaw === 'string'
        ? authorRaw
        : authorRaw && typeof authorRaw === 'object' && typeof (authorRaw as Record<string, unknown>).name === 'string'
          ? String((authorRaw as Record<string, unknown>).name)
          : 'Community';

  const supportedFeatures: string[] = [];
  const unsupportedFeatures: string[] = [];
  const warnings: string[] = [];

  // Skills
  const skills: PluginSkillEntry[] = [...(extra?.skillsFromDisk ?? [])];
  if (Array.isArray(raw.skills)) {
    for (const s of raw.skills) {
      if (typeof s === 'object' && s !== null) {
        const obj = s as Record<string, unknown>;
        skills.push({
          name: String(obj.name || 'skill'),
          description: String(obj.description || ''),
          instructions: String(obj.instructions || obj.content || ''),
        });
      }
    }
  }
  if (skills.length > 0) supportedFeatures.push(`${skills.length} skill prompt(s)`);

  // Agents
  const agents: PluginAgentEntry[] = [...(extra?.agentsFromDisk ?? [])];
  if (Array.isArray(raw.agents)) {
    for (const a of raw.agents) {
      if (typeof a === 'object' && a !== null) {
        const obj = a as Record<string, unknown>;
        agents.push({
          name: String(obj.name || 'agent'),
          role: String(obj.role || 'developer'),
          description: String(obj.description || ''),
          systemPrompt: typeof obj.systemPrompt === 'string' ? obj.systemPrompt : undefined,
        });
      }
    }
  }
  if (agents.length > 0) supportedFeatures.push(`${agents.length} specialist agent(s)`);

  // Slash commands
  const commands: PluginCommandEntry[] = [...(extra?.commandsFromDisk ?? [])];
  if (Array.isArray(raw.commands)) {
    for (const c of raw.commands) {
      if (typeof c === 'object' && c !== null) {
        const obj = c as Record<string, unknown>;
        commands.push({
          name: String(obj.name || 'cmd'),
          description: String(obj.description || ''),
          promptTemplate: String(obj.promptTemplate || obj.prompt || ''),
        });
      }
    }
  }
  if (commands.length > 0) supportedFeatures.push(`${commands.length} command(s)`);

  // Bundled MCP servers
  const mcpServers: PluginMcpBundleEntry[] = [
    ...(extra?.mcpFromDisk ?? []),
    ...parseMcpServersField(raw.mcpServers),
  ];
  if (mcpServers.length > 0) {
    supportedFeatures.push(`${mcpServers.length} bundled MCP server definition(s)`);
    warnings.push('Bundled MCP servers are inspected before connecting and require explicit approval.');
  }

  // Hooks (never executed silently!)
  const hooks: PluginHookEntry[] = [...(extra?.hooksFromDisk ?? [])];
  if (Array.isArray(raw.hooks)) {
    for (const h of raw.hooks) {
      if (typeof h === 'object' && h !== null) {
        const obj = h as Record<string, unknown>;
        hooks.push({
          event: String(obj.event || 'custom'),
          command: String(obj.command || ''),
          description: typeof obj.description === 'string' ? obj.description : undefined,
        });
      }
    }
  } else if (raw.hooks && typeof raw.hooks === 'object') {
    for (const [eventName, entries] of Object.entries(raw.hooks as Record<string, unknown>)) {
      if (Array.isArray(entries)) {
        for (const entry of entries) {
          if (entry && typeof entry === 'object') {
            const obj = entry as Record<string, unknown>;
            hooks.push({
              event: eventName,
              command: String(obj.command || ''),
              description: typeof obj.description === 'string' ? obj.description : undefined,
            });
          }
        }
      }
    }
  }
  if (hooks.length > 0) {
    warnings.push(
      `Plugin declares ${hooks.length} lifecycle hook(s). ShreyX NEVER executes hooks automatically on install; hooks remain disabled until explicitly approved.`
    );
  }

  // Transparently report unsupported vendor-specific features
  if (raw.lspServers) {
    unsupportedFeatures.push('lspServers (vendor IDE language-server bindings are not auto-attached in ShreyX Code)');
  }
  if (raw.outputStyles) {
    unsupportedFeatures.push('outputStyles (Claude Code proprietary output styling presets)');
  }
  if (raw.statusLine || raw.vscodeContributes) {
    unsupportedFeatures.push('Proprietary host UI chrome contributions');
  }
  if (detectedFormat !== 'shreyx' && raw.environmentVariables) {
    warnings.push('Plugin references environment variables; configure secrets securely via ShreyX Connections vault.');
  }

  const permissions = derivePermissions({
    declared: raw.permissions,
    hasHooks: hooks.length > 0,
    hasMcp: mcpServers.length > 0,
    hasAgents: agents.length > 0,
  });

  const compatibility: PluginCompatibilityReport = {
    detectedFormat,
    portable: unsupportedFeatures.length === 0,
    supportedFeatures: supportedFeatures.length > 0 ? supportedFeatures : ['Metadata & configuration manifest'],
    unsupportedFeatures,
    warnings,
  };

  return {
    slug,
    name,
    version,
    description,
    publisher,
    category: String(raw.category || 'Workflows'),
    homepage: typeof raw.homepage === 'string' ? raw.homepage : undefined,
    repositoryUrl: typeof raw.repository === 'string' ? raw.repository : typeof raw.repositoryUrl === 'string' ? raw.repositoryUrl : undefined,
    sourceEcosystem: detectedFormat,
    permissions,
    skills,
    agents,
    commands,
    hooks,
    mcpServers,
    compatibility,
  };
}

/**
 * Inspects a local plugin directory, automatically detecting ShreyX native, Claude Code
 * (.claude-plugin/plugin.json), Google Antigravity (.antigravity-plugin/plugin.json), or Codex manifests.
 */
export function inspectLocalPluginDirectory(dirPath: string): {
  manifest: ShreyXPluginManifest;
  integritySha256: string;
} {
  const absDir = path.resolve(dirPath);
  if (!fs.existsSync(absDir) || !fs.statSync(absDir).isDirectory()) {
    throw new Error(`Plugin directory does not exist: ${absDir}`);
  }

  const candidates: Array<{ rel: string; format: PluginSourceEcosystem }> = [
    { rel: 'shreyx-plugin.json', format: 'shreyx' },
    { rel: path.join('.claude-plugin', 'plugin.json'), format: 'claude-code' },
    { rel: path.join('.antigravity-plugin', 'plugin.json'), format: 'antigravity' },
    { rel: 'codex-plugin.json', format: 'codex' },
    { rel: 'plugin.json', format: 'local' },
  ];

  let chosen: { fullPath: string; format: PluginSourceEcosystem } | null = null;
  for (const c of candidates) {
    const fp = path.join(absDir, c.rel);
    if (fs.existsSync(fp) && fs.statSync(fp).isFile()) {
      chosen = { fullPath: fp, format: c.format };
      break;
    }
  }

  if (!chosen) {
    throw new Error(
      'No supported plugin manifest found (expected shreyx-plugin.json, .claude-plugin/plugin.json, .antigravity-plugin/plugin.json, or plugin.json).'
    );
  }

  const rawJson = JSON.parse(fs.readFileSync(chosen.fullPath, 'utf8')) as Record<string, unknown>;

  const skillsFromDisk: PluginSkillEntry[] = readMarkdownDir(path.join(absDir, 'skills')).map((item) => ({
    name: item.name,
    description: item.content.split('\n').find((l) => l.trim() && !l.startsWith('#'))?.trim().slice(0, 140) || item.name,
    instructions: item.content.slice(0, 8000),
    sourceFile: item.file,
  }));

  const agentsFromDisk: PluginAgentEntry[] = readMarkdownDir(path.join(absDir, 'agents')).map((item) => ({
    name: item.name,
    role: 'developer',
    description: item.content.split('\n').find((l) => l.trim() && !l.startsWith('#'))?.trim().slice(0, 140) || item.name,
    systemPrompt: item.content.slice(0, 6000),
  }));

  const commandsFromDisk: PluginCommandEntry[] = readMarkdownDir(path.join(absDir, 'commands')).map((item) => ({
    name: item.name,
    description: item.content.split('\n').find((l) => l.trim() && !l.startsWith('#'))?.trim().slice(0, 120) || item.name,
    promptTemplate: item.content.slice(0, 4000),
  }));

  let mcpFromDisk: PluginMcpBundleEntry[] = [];
  const mcpJsonPath = path.join(absDir, '.mcp.json');
  if (fs.existsSync(mcpJsonPath)) {
    try {
      mcpFromDisk = parseMcpServersField(JSON.parse(fs.readFileSync(mcpJsonPath, 'utf8')));
    } catch {
      // ignore malformed .mcp.json
    }
  }

  let hooksFromDisk: PluginHookEntry[] = [];
  const hooksPath = path.join(absDir, 'hooks', 'hooks.json');
  if (fs.existsSync(hooksPath)) {
    try {
      const parsedHooks = JSON.parse(fs.readFileSync(hooksPath, 'utf8')) as Record<string, unknown>;
      if (Array.isArray(parsedHooks.hooks)) {
        hooksFromDisk = (parsedHooks.hooks as Array<Record<string, unknown>>).map((h) => ({
          event: String(h.event || 'hook'),
          command: String(h.command || ''),
          description: typeof h.description === 'string' ? h.description : undefined,
        }));
      }
    } catch {
      // ignore
    }
  }

  const manifest = adaptPluginManifestJson(rawJson, chosen.format, {
    skillsFromDisk,
    agentsFromDisk,
    commandsFromDisk,
    mcpFromDisk,
    hooksFromDisk,
  });

  const integritySha256 = computeManifestIntegrity(manifest);
  return { manifest, integritySha256 };
}
