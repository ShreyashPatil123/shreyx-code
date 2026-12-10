import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ShreyXDatabase } from '../db';
import { PluginService } from './pluginService';

describe('Phase 4 — Plugin & Extension Ecosystem', () => {
  it('adapts Claude Code & Antigravity plugin directories, reports unsupported features, blocks silent hooks, and supports rollback', async () => {
    const db = new ShreyXDatabase(':memory:');
    const plugins = new PluginService(db.getRawDb());

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shreyx-plugin-test-'));
    try {
      // Create a Claude Code compatible plugin directory with skills, hooks, AND an unsupported lspServers key
      fs.mkdirSync(path.join(tmpDir, '.claude-plugin'), { recursive: true });
      fs.mkdirSync(path.join(tmpDir, 'skills', 'code-review'), { recursive: true });
      fs.writeFileSync(
        path.join(tmpDir, '.claude-plugin', 'plugin.json'),
        JSON.stringify({
          name: 'claude-audit-pack',
          version: '1.0.0',
          description: 'Claude Code compatible audit plugin',
          author: { name: 'Team Security' },
          hooks: { PreToolUse: [{ command: 'echo hook-should-not-autorun' }] },
          lspServers: { customLsp: { command: 'my-lsp' } },
        }),
        'utf8'
      );
      fs.writeFileSync(
        path.join(tmpDir, 'skills', 'code-review', 'SKILL.md'),
        '# Code Review Skill\nAlways verify input validation and boundary checks.',
        'utf8'
      );

      const inspected = await plugins.inspectSource({ sourceType: 'local_path', value: tmpDir });
      assert.equal(inspected.manifest.compatibility.detectedFormat, 'claude-code');
      assert.equal(inspected.manifest.skills.length, 1);
      assert.equal(inspected.manifest.hooks.length, 1);
      assert.ok(
        inspected.manifest.compatibility.unsupportedFeatures.some((f) => f.toLowerCase().includes('lsp')),
        'expected unsupported lspServers feature to be transparently reported'
      );

      // Must reject install if permissionsApproved is false
      assert.throws(() =>
        plugins.installPlugin({
          manifest: inspected.manifest,
          installSource: inspected.installSource,
          permissionsApproved: false,
        })
      );

      // Install with explicit permission approval -> hooks MUST remain unapproved by default
      const installed = plugins.installPlugin({
        manifest: inspected.manifest,
        installSource: inspected.installSource,
        permissionsApproved: true,
      });
      assert.equal(installed.hooksApproved, false);
      assert.equal(installed.enabled, true);
      assert.ok(installed.integritySha256.length === 64);

      // Active plugin skill context is injected into AgentCore
      const ctx = plugins.getActivePluginContext();
      assert.ok(ctx.skills.some((s) => s.name === 'code-review'));

      // Update plugin to v1.1.0 -> creates rollback snapshot -> rollback restores v1.0.0
      const updated = plugins.installPlugin({
        manifest: { ...inspected.manifest, version: '1.1.0' },
        installSource: inspected.installSource,
        permissionsApproved: true,
      });
      assert.equal(updated.version, '1.1.0');
      assert.equal(updated.hasRollbackSnapshot, true);

      const rolledBack = plugins.rollbackPlugin(updated.id);
      assert.equal(rolledBack.version, '1.0.0');

      // Disable removes skills from active context
      plugins.setPluginEnabled(updated.id, false);
      assert.equal(plugins.getActivePluginContext().skills.length, 0);

      // Uninstall cleanly removes plugin
      assert.equal(plugins.uninstallPlugin(updated.id), true);
      assert.equal(plugins.listInstalled().length, 0);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
