import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import {
  adaptPluginManifestJson,
  computeManifestIntegrity,
  inspectLocalPluginDirectory,
} from './manifestAdapters';
import type {
  InstalledPluginRecord,
  PluginActivityLog,
  PluginCatalogItem,
  ShreyXPluginManifest,
} from './types';

function nowIso(): string {
  return new Date().toISOString();
}

export const CURATED_PLUGIN_CATALOG: PluginCatalogItem[] = [
  {
    id: 'cat_pr_reviewer',
    slug: 'shreyx-pr-security-reviewer',
    name: 'PR & Security Audit Pack',
    version: '1.2.0',
    latestVersion: '1.2.0',
    description: 'Adds structured pull-request security audit skills, OWASP verification checklists, and /audit-pr slash command.',
    publisher: 'ShreyX Official',
    verifiedPublisher: true,
    category: 'Security & Review',
    sourceEcosystem: 'shreyx',
    manifest: {
      slug: 'shreyx-pr-security-reviewer',
      name: 'PR & Security Audit Pack',
      version: '1.2.0',
      description: 'Structured pull-request security audit skills, OWASP verification checklists, and /audit-pr command.',
      publisher: 'ShreyX Official',
      category: 'Security & Review',
      sourceEcosystem: 'shreyx',
      permissions: ['read_files', 'git_operations'],
      skills: [
        {
          name: 'owasp-diff-audit',
          description: 'Audits modified Git diffs for injection, secret exposure, auth bypass, and SSRF.',
          instructions: 'Inspect git diff hunks carefully. Verify parameterized queries, auth middleware, input validation, and no hardcoded secrets.',
        },
      ],
      agents: [
        {
          name: 'security-auditor',
          role: 'security_auditor',
          description: 'Reviews every changed file for privilege escalation and data exposure risks.',
        },
      ],
      commands: [
        {
          name: 'audit-pr',
          description: 'Audit current branch diff for security regressions',
          promptTemplate: 'Run git_diff and review all changes for authentication, validation, and secret-handling issues.',
        },
      ],
      hooks: [],
      mcpServers: [],
      compatibility: {
        detectedFormat: 'shreyx',
        portable: true,
        supportedFeatures: ['1 skill prompt(s)', '1 specialist agent(s)', '1 command(s)'],
        unsupportedFeatures: [],
        warnings: [],
      },
    },
  },
  {
    id: 'cat_tdd_verifier',
    slug: 'shreyx-tdd-loop',
    name: 'Test-Driven Verification Workflow',
    version: '1.1.0',
    latestVersion: '1.1.0',
    description: 'Adds red-green-refactor test workflows, regression test authoring skills, and /verify-suite command.',
    publisher: 'ShreyX Official',
    verifiedPublisher: true,
    category: 'Testing & QA',
    sourceEcosystem: 'shreyx',
    manifest: {
      slug: 'shreyx-tdd-loop',
      name: 'Test-Driven Verification Workflow',
      version: '1.1.0',
      description: 'Red-green-refactor testing workflow and automated regression verification.',
      publisher: 'ShreyX Official',
      category: 'Testing & QA',
      sourceEcosystem: 'shreyx',
      permissions: ['read_files', 'write_files', 'run_commands'],
      skills: [
        {
          name: 'tdd-red-green',
          description: 'Writes failing unit tests before implementing fixes and verifies green test passes.',
          instructions: 'Always write a minimal failing test reproducing the bug first, implement the fix, and verify the full suite passes.',
        },
      ],
      agents: [
        {
          name: 'qa-engineer',
          role: 'tester',
          description: 'Designs deterministic unit and integration test suites.',
        },
      ],
      commands: [
        {
          name: 'verify-suite',
          description: 'Execute project tests and summarize failing assertions',
          promptTemplate: 'Run the repository test suite and report exact failing tests with root causes.',
        },
      ],
      hooks: [],
      mcpServers: [],
      compatibility: {
        detectedFormat: 'shreyx',
        portable: true,
        supportedFeatures: ['1 skill prompt(s)', '1 specialist agent(s)', '1 command(s)'],
        unsupportedFeatures: [],
        warnings: [],
      },
    },
  },
  {
    id: 'cat_release_ops',
    slug: 'shreyx-release-changelog',
    name: 'GitHub Release & Changelog Pack',
    version: '1.0.4',
    latestVersion: '1.0.4',
    description: 'Automates semantic changelog generation, commit grouping, and release-readiness verification.',
    publisher: 'ShreyX Official',
    verifiedPublisher: true,
    category: 'Git & Releases',
    sourceEcosystem: 'shreyx',
    manifest: {
      slug: 'shreyx-release-changelog',
      name: 'GitHub Release & Changelog Pack',
      version: '1.0.4',
      description: 'Semantic changelog generation and release-readiness verification.',
      publisher: 'ShreyX Official',
      category: 'Git & Releases',
      sourceEcosystem: 'shreyx',
      permissions: ['read_files', 'git_operations'],
      skills: [
        {
          name: 'semantic-release-notes',
          description: 'Groups recent Git commits into Breaking Changes, Features, and Fixes.',
          instructions: 'Inspect git_log since the previous tag and produce clean release notes without fabricating commits.',
        },
      ],
      agents: [],
      commands: [
        {
          name: 'draft-release',
          description: 'Draft release notes from Git history',
          promptTemplate: 'Inspect git_log and draft structured semantic release notes for the upcoming version.',
        },
      ],
      hooks: [],
      mcpServers: [],
      compatibility: {
        detectedFormat: 'shreyx',
        portable: true,
        supportedFeatures: ['1 skill prompt(s)', '1 command(s)'],
        unsupportedFeatures: [],
        warnings: [],
      },
    },
  },
  {
    id: 'cat_docs_context7_bundle',
    slug: 'docs-architect-pack',
    name: 'Architecture Docs & Context7 Bundle',
    version: '1.0.0',
    latestVersion: '1.0.0',
    description: 'Bundles architecture decision record (ADR) skills with optional Context7 MCP documentation connector.',
    publisher: 'ShreyX Community',
    verifiedPublisher: true,
    category: 'Documentation',
    sourceEcosystem: 'claude-code',
    manifest: {
      slug: 'docs-architect-pack',
      name: 'Architecture Docs & Context7 Bundle',
      version: '1.0.0',
      description: 'ADR authoring skills plus Context7 documentation MCP server metadata.',
      publisher: 'ShreyX Community',
      category: 'Documentation',
      sourceEcosystem: 'claude-code',
      permissions: ['read_files', 'write_files', 'mcp_servers'],
      skills: [
        {
          name: 'adr-writer',
          description: 'Writes concise Architecture Decision Records documenting trade-offs and constraints.',
          instructions: 'Structure ADRs with Context, Decision, Alternatives Considered, and Consequences.',
        },
      ],
      agents: [],
      commands: [],
      hooks: [],
      mcpServers: [
        {
          name: 'Context7 Docs',
          transport: 'streamable-http',
          url: 'https://mcp.context7.com/mcp',
        },
      ],
      compatibility: {
        detectedFormat: 'claude-code',
        portable: true,
        supportedFeatures: ['1 skill prompt(s)', '1 bundled MCP server definition(s)'],
        unsupportedFeatures: [],
        warnings: ['Bundled MCP servers require explicit review before connecting in MCP Servers.'],
      },
    },
  },
];

export class PluginService {
  private pluginsDir: string;
  private fetchImpl: typeof fetch;
  private onAudit?: (action: string, outcome: 'success' | 'error' | 'blocked', details: Record<string, unknown>) => void;

  constructor(
    private db: DatabaseSync,
    options?: {
      dataDir?: string;
      fetchImpl?: typeof fetch;
      onAudit?: (action: string, outcome: 'success' | 'error' | 'blocked', details: Record<string, unknown>) => void;
    }
  ) {
    this.pluginsDir = path.join(options?.dataDir ?? path.resolve(process.cwd(), 'data'), 'plugins');
    this.fetchImpl = options?.fetchImpl ?? fetch;
    this.onAudit = options?.onAudit;
    this.migrate();
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS installed_plugins (
        id TEXT PRIMARY KEY,
        slug TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        version TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        publisher TEXT NOT NULL DEFAULT 'Community',
        category TEXT NOT NULL DEFAULT 'Workflows',
        source_ecosystem TEXT NOT NULL DEFAULT 'shreyx',
        install_source TEXT NOT NULL,
        install_path TEXT,
        enabled INTEGER NOT NULL DEFAULT 1,
        hooks_approved INTEGER NOT NULL DEFAULT 0,
        integrity_sha256 TEXT NOT NULL,
        manifest_json TEXT NOT NULL,
        rollback_snapshot_json TEXT,
        installed_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS plugin_activity_logs (
        id TEXT PRIMARY KEY,
        plugin_id TEXT NOT NULL,
        plugin_name TEXT NOT NULL,
        action TEXT NOT NULL,
        outcome TEXT NOT NULL,
        details TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL
      );
    `);
  }

  private logPluginActivity(pluginId: string, pluginName: string, action: string, outcome: 'success' | 'error' | 'blocked', details: string): void {
    const id = `plog_${crypto.randomBytes(6).toString('hex')}`;
    this.db
      .prepare(
        `INSERT INTO plugin_activity_logs (id, plugin_id, plugin_name, action, outcome, details, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(id, pluginId, pluginName, action, outcome, details, nowIso());
    this.onAudit?.(`plugin_${action}`, outcome, { pluginId, pluginName, details });
  }

  private mapInstalled(row: Record<string, unknown>): InstalledPluginRecord {
    const slug = String(row.slug);
    const catalogMatch = CURATED_PLUGIN_CATALOG.find((c) => c.slug === slug);
    const version = String(row.version);
    const availableUpdateVersion =
      catalogMatch && catalogMatch.latestVersion !== version ? catalogMatch.latestVersion : null;

    return {
      id: String(row.id),
      slug,
      name: String(row.name),
      version,
      availableUpdateVersion,
      description: String(row.description || ''),
      publisher: String(row.publisher || 'Community'),
      category: String(row.category || 'Workflows'),
      sourceEcosystem: String(row.source_ecosystem || 'shreyx') as InstalledPluginRecord['sourceEcosystem'],
      installSource: String(row.install_source || ''),
      installPath: row.install_path ? String(row.install_path) : null,
      enabled: Boolean(row.enabled),
      hooksApproved: Boolean(row.hooks_approved),
      integritySha256: String(row.integrity_sha256),
      manifest: JSON.parse(String(row.manifest_json)) as ShreyXPluginManifest,
      hasRollbackSnapshot: Boolean(row.rollback_snapshot_json),
      installedAt: String(row.installed_at),
      updatedAt: String(row.updated_at),
    };
  }

  listCatalog(filter?: { search?: string; category?: string }): PluginCatalogItem[] {
    const q = (filter?.search || '').trim().toLowerCase();
    const cat = (filter?.category || '').trim().toLowerCase();
    return CURATED_PLUGIN_CATALOG.filter((p) => {
      if (q) {
        const hit =
          p.name.toLowerCase().includes(q) ||
          p.description.toLowerCase().includes(q) ||
          p.publisher.toLowerCase().includes(q) ||
          p.category.toLowerCase().includes(q);
        if (!hit) return false;
      }
      if (cat && cat !== 'all' && p.category.toLowerCase() !== cat) return false;
      return true;
    });
  }

  listInstalled(): InstalledPluginRecord[] {
    const rows = this.db.prepare('SELECT * FROM installed_plugins ORDER BY updated_at DESC').all() as Array<
      Record<string, unknown>
    >;
    return rows.map((r) => this.mapInstalled(r));
  }

  getInstalled(id: string): InstalledPluginRecord | null {
    const row = this.db.prepare('SELECT * FROM installed_plugins WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapInstalled(row) : null;
  }

  listActivityLogs(limit = 50): PluginActivityLog[] {
    const rows = this.db
      .prepare('SELECT * FROM plugin_activity_logs ORDER BY created_at DESC LIMIT ?')
      .all(limit) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      pluginId: String(r.plugin_id),
      pluginName: String(r.plugin_name),
      action: String(r.action),
      outcome: String(r.outcome) as PluginActivityLog['outcome'],
      details: String(r.details || ''),
      createdAt: String(r.created_at),
    }));
  }

  /**
   * Inspects a local path, GitHub URL, or custom JSON manifest BEFORE installation so
   * the user can review permissions, compatibility, hooks, and integrity hash.
   */
  async inspectSource(input: {
    sourceType: 'catalog' | 'local_path' | 'github_url' | 'manifest_json';
    value: string;
  }): Promise<{ manifest: ShreyXPluginManifest; integritySha256: string; installSource: string }> {
    if (input.sourceType === 'catalog') {
      const item = CURATED_PLUGIN_CATALOG.find((c) => c.id === input.value || c.slug === input.value);
      if (!item) throw new Error(`Catalog plugin "${input.value}" not found.`);
      return {
        manifest: item.manifest,
        integritySha256: computeManifestIntegrity(item.manifest),
        installSource: `catalog:${item.slug}@${item.version}`,
      };
    }

    if (input.sourceType === 'local_path') {
      const inspected = inspectLocalPluginDirectory(input.value.trim());
      return {
        manifest: inspected.manifest,
        integritySha256: inspected.integritySha256,
        installSource: `local:${path.resolve(input.value.trim())}`,
      };
    }

    if (input.sourceType === 'manifest_json') {
      const parsed = JSON.parse(input.value) as Record<string, unknown>;
      const fmt = parsed.sourceEcosystem === 'claude-code' || parsed.sourceEcosystem === 'antigravity' || parsed.sourceEcosystem === 'codex'
        ? parsed.sourceEcosystem
        : 'shreyx';
      const manifest = adaptPluginManifestJson(parsed, fmt);
      return {
        manifest,
        integritySha256: computeManifestIntegrity(manifest),
        installSource: 'custom:manifest-json',
      };
    }

    // GitHub repository URL: https://github.com/owner/repo
    const match = input.value.trim().match(/^https:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git|\/)?$/);
    if (!match) {
      throw new Error('Enter a valid GitHub repository URL (e.g. https://github.com/owner/repo).');
    }
    const [, owner, repo] = match;
    const candidates: Array<{ file: string; format: ShreyXPluginManifest['sourceEcosystem'] }> = [
      { file: 'shreyx-plugin.json', format: 'shreyx' },
      { file: '.claude-plugin/plugin.json', format: 'claude-code' },
      { file: '.antigravity-plugin/plugin.json', format: 'antigravity' },
      { file: 'plugin.json', format: 'github' },
    ];

    for (const branch of ['main', 'master']) {
      for (const cand of candidates) {
        const rawUrl = `https://raw.githubusercontent.com/${owner}/${repo}/${branch}/${cand.file}`;
        try {
          const res = await this.fetchImpl(rawUrl, { signal: AbortSignal.timeout(8000) });
          if (res.ok) {
            const json = (await res.json()) as Record<string, unknown>;
            const manifest = adaptPluginManifestJson(
              { ...json, repositoryUrl: `https://github.com/${owner}/${repo}` },
              cand.format
            );
            return {
              manifest,
              integritySha256: computeManifestIntegrity(manifest),
              installSource: `github:${owner}/${repo}@${branch}`,
            };
          }
        } catch {
          // try next candidate
        }
      }
    }

    throw new Error(
      `No supported plugin manifest (shreyx-plugin.json, .claude-plugin/plugin.json, .antigravity-plugin/plugin.json, or plugin.json) found on main/master of ${owner}/${repo}.`
    );
  }

  /**
   * Installs a verified plugin AFTER explicit permission confirmation.
   * Crucially: `hooksApproved` ALWAYS starts as `false` — never silently runs hooks on install!
   */
  installPlugin(input: {
    manifest: ShreyXPluginManifest;
    installSource: string;
    permissionsApproved: boolean;
  }): InstalledPluginRecord {
    if (!input.permissionsApproved) {
      throw new Error('Explicit user permission approval is required before installing a plugin.');
    }

    const integritySha256 = computeManifestIntegrity(input.manifest);
    const ts = nowIso();
    const existing = this.db
      .prepare('SELECT * FROM installed_plugins WHERE slug = ?')
      .get(input.manifest.slug) as Record<string, unknown> | undefined;

    // Persist real manifest file on disk inside data/plugins/<slug>
    const pluginDir = path.join(this.pluginsDir, input.manifest.slug);
    fs.mkdirSync(pluginDir, { recursive: true });
    fs.writeFileSync(path.join(pluginDir, 'shreyx-plugin.json'), JSON.stringify(input.manifest, null, 2), 'utf8');

    if (existing) {
      const id = String(existing.id);
      const snapshot = JSON.stringify({
        version: existing.version,
        integritySha256: existing.integrity_sha256,
        manifest: JSON.parse(String(existing.manifest_json)),
      });
      this.db
        .prepare(
          `UPDATE installed_plugins
           SET name = ?, version = ?, description = ?, publisher = ?, category = ?,
               source_ecosystem = ?, install_source = ?, install_path = ?,
               hooks_approved = 0, integrity_sha256 = ?, manifest_json = ?,
               rollback_snapshot_json = ?, updated_at = ?
           WHERE id = ?`
        )
        .run(
          input.manifest.name,
          input.manifest.version,
          input.manifest.description,
          input.manifest.publisher,
          input.manifest.category,
          input.manifest.sourceEcosystem,
          input.installSource,
          pluginDir,
          integritySha256,
          JSON.stringify(input.manifest),
          snapshot,
          ts,
          id
        );
      this.logPluginActivity(
        id,
        input.manifest.name,
        'update',
        'success',
        `Updated to v${input.manifest.version} (SHA-256: ${integritySha256.slice(0, 12)}). Previous version saved for rollback.`
      );
      return this.getInstalled(id)!;
    }

    const id = `plg_${crypto.randomBytes(6).toString('hex')}`;
    this.db
      .prepare(
        `INSERT INTO installed_plugins
         (id, slug, name, version, description, publisher, category, source_ecosystem, install_source, install_path, enabled, hooks_approved, integrity_sha256, manifest_json, rollback_snapshot_json, installed_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 0, ?, ?, NULL, ?, ?)`
      )
      .run(
        id,
        input.manifest.slug,
        input.manifest.name,
        input.manifest.version,
        input.manifest.description,
        input.manifest.publisher,
        input.manifest.category,
        input.manifest.sourceEcosystem,
        input.installSource,
        pluginDir,
        integritySha256,
        JSON.stringify(input.manifest),
        ts,
        ts
      );

    this.logPluginActivity(
      id,
      input.manifest.name,
      'install',
      'success',
      `Installed v${input.manifest.version} from ${input.installSource} (SHA-256: ${integritySha256.slice(0, 12)}). Hooks disabled by default.`
    );
    return this.getInstalled(id)!;
  }

  setPluginEnabled(pluginId: string, enabled: boolean): InstalledPluginRecord | null {
    const existing = this.getInstalled(pluginId);
    if (!existing) return null;
    this.db
      .prepare('UPDATE installed_plugins SET enabled = ?, updated_at = ? WHERE id = ?')
      .run(enabled ? 1 : 0, nowIso(), pluginId);
    this.logPluginActivity(pluginId, existing.name, enabled ? 'enable' : 'disable', 'success', `Plugin ${enabled ? 'enabled' : 'disabled'}.`);
    return this.getInstalled(pluginId);
  }

  setHooksApproved(pluginId: string, approved: boolean): InstalledPluginRecord | null {
    const existing = this.getInstalled(pluginId);
    if (!existing) return null;
    this.db
      .prepare('UPDATE installed_plugins SET hooks_approved = ?, updated_at = ? WHERE id = ?')
      .run(approved ? 1 : 0, nowIso(), pluginId);
    this.logPluginActivity(
      pluginId,
      existing.name,
      approved ? 'hooks_approved' : 'hooks_revoked',
      'success',
      approved ? 'User explicitly approved lifecycle hooks.' : 'User revoked lifecycle hook execution.'
    );
    return this.getInstalled(pluginId);
  }

  rollbackPlugin(pluginId: string): InstalledPluginRecord {
    const row = this.db.prepare('SELECT * FROM installed_plugins WHERE id = ?').get(pluginId) as
      | Record<string, unknown>
      | undefined;
    if (!row) throw new Error('Plugin not found.');
    if (!row.rollback_snapshot_json) {
      throw new Error('No previous version snapshot available for rollback.');
    }
    const snap = JSON.parse(String(row.rollback_snapshot_json)) as {
      version: string;
      integritySha256: string;
      manifest: ShreyXPluginManifest;
    };
    this.db
      .prepare(
        `UPDATE installed_plugins
         SET version = ?, integrity_sha256 = ?, manifest_json = ?, rollback_snapshot_json = NULL, hooks_approved = 0, updated_at = ?
         WHERE id = ?`
      )
      .run(snap.version, snap.integritySha256, JSON.stringify(snap.manifest), nowIso(), pluginId);
    this.logPluginActivity(pluginId, String(row.name), 'rollback', 'success', `Rolled back to v${snap.version}.`);
    return this.getInstalled(pluginId)!;
  }

  uninstallPlugin(pluginId: string): boolean {
    const existing = this.getInstalled(pluginId);
    if (!existing) return false;
    if (existing.installPath && fs.existsSync(existing.installPath)) {
      try {
        fs.rmSync(existing.installPath, { recursive: true, force: true });
      } catch {
        // ignore fs cleanup error
      }
    }
    const res = this.db.prepare('DELETE FROM installed_plugins WHERE id = ?').run(pluginId);
    this.logPluginActivity(pluginId, existing.name, 'uninstall', 'success', `Uninstalled v${existing.version}.`);
    return Number(res.changes) > 0;
  }

  /** Returns active skills & commands contributed by enabled installed plugins for AgentCore prompt context. */
  getActivePluginContext(): {
    skills: Array<{ pluginName: string; name: string; instructions: string }>;
    commands: Array<{ pluginName: string; name: string; description: string; promptTemplate: string }>;
  } {
    const enabled = this.listInstalled().filter((p) => p.enabled);
    const skills: Array<{ pluginName: string; name: string; instructions: string }> = [];
    const commands: Array<{ pluginName: string; name: string; description: string; promptTemplate: string }> = [];
    for (const p of enabled) {
      for (const s of p.manifest.skills) {
        skills.push({ pluginName: p.name, name: s.name, instructions: s.instructions });
      }
      for (const c of p.manifest.commands) {
        commands.push({ pluginName: p.name, name: c.name, description: c.description, promptTemplate: c.promptTemplate });
      }
    }
    return { skills, commands };
  }
}
