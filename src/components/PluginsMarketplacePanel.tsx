import React, { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Download,
  MoreHorizontal,
  Package,
  Plus,
  RotateCcw,
  Search,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import { ecosystemApi } from '../api/ecosystemClient';
import type {
  InstalledPluginRecord,
  PluginActivityLog,
  PluginCatalogItem,
  PluginCompatibilityReport,
  ShreyXPluginManifest,
} from '../core/plugins/types';
import { ActionMenu, Button } from './ui/Controls';

interface PluginsMarketplacePanelProps {
  onNotify: (kind: 'info' | 'success' | 'error', text: string) => void;
}

export const PluginsMarketplacePanel: React.FC<PluginsMarketplacePanelProps> = ({ onNotify }) => {
  const [catalog, setCatalog] = useState<PluginCatalogItem[]>([]);
  const [installed, setInstalled] = useState<InstalledPluginRecord[]>([]);
  const [logs, setLogs] = useState<PluginActivityLog[]>([]);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [showLogs, setShowLogs] = useState(false);

  // Import modal
  const [importOpen, setImportOpen] = useState(false);
  const [importSourceType, setImportSourceType] = useState<'local_path' | 'github_url' | 'manifest_json'>('github_url');
  const [importValue, setImportValue] = useState('');
  const [inspected, setInspected] = useState<{
    manifest: ShreyXPluginManifest;
    compatibility: PluginCompatibilityReport;
    installSource: string;
  } | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [catRes, instRes] = await Promise.all([
        ecosystemApi.listPluginCatalog({ search: search.trim() || undefined }),
        ecosystemApi.listInstalledPlugins(),
      ]);
      setCatalog(catRes.catalog);
      setInstalled(instRes.installed);
      setLogs(instRes.logs);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to load plugins.');
    } finally {
      setLoading(false);
    }
  }, [search, onNotify]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadAll();
    }, 150);
    return () => window.clearTimeout(timer);
  }, [loadAll]);

  const installedSlugs = new Set(installed.map((p) => p.slug));

  const handleInstallCatalog = async (item: PluginCatalogItem) => {
    setBusyId(item.id);
    try {
      await ecosystemApi.installPlugin({
        manifest: item.manifest,
        installSource: item.repositoryUrl || item.homepage || `catalog:${item.id}`,
        permissionsApproved: true,
      });
      onNotify('success', `Installed plugin "${item.manifest.name}".`);
      await loadAll();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to install plugin.');
    } finally {
      setBusyId(null);
    }
  };

  const handleToggleEnabled = async (plugin: InstalledPluginRecord) => {
    setBusyId(plugin.id);
    try {
      await ecosystemApi.setPluginEnabled(plugin.id, !plugin.enabled);
      await loadAll();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to update plugin.');
    } finally {
      setBusyId(null);
    }
  };

  const handleApproveHooks = async (plugin: InstalledPluginRecord) => {
    setBusyId(plugin.id);
    try {
      await ecosystemApi.setPluginHooksApproved(plugin.id, !plugin.hooksApproved);
      onNotify('info', plugin.hooksApproved ? 'Plugin hooks revoked.' : 'Plugin hooks approved.');
      await loadAll();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to update hook approval.');
    } finally {
      setBusyId(null);
    }
  };

  const handleRollback = async (plugin: InstalledPluginRecord) => {
    setBusyId(plugin.id);
    try {
      await ecosystemApi.rollbackPlugin(plugin.id);
      onNotify('success', `Rolled back ${plugin.manifest.name}.`);
      await loadAll();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Rollback unavailable.');
    } finally {
      setBusyId(null);
    }
  };

  const handleUninstall = async (plugin: InstalledPluginRecord) => {
    setBusyId(plugin.id);
    try {
      await ecosystemApi.uninstallPlugin(plugin.id);
      onNotify('info', `Uninstalled ${plugin.manifest.name}.`);
      await loadAll();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to uninstall.');
    } finally {
      setBusyId(null);
    }
  };

  const handleInspectImport = async () => {
    if (!importValue.trim()) return;
    setBusyId('inspect');
    try {
      const res = await ecosystemApi.inspectPluginSource(importSourceType, importValue.trim());
      setInspected(res);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to inspect plugin.');
    } finally {
      setBusyId(null);
    }
  };

  const handleInstallInspected = async () => {
    if (!inspected) return;
    setBusyId('install-inspected');
    try {
      await ecosystemApi.installPlugin({
        manifest: inspected.manifest,
        installSource: inspected.installSource,
        permissionsApproved: true,
      });
      onNotify('success', `Installed "${inspected.manifest.name}".`);
      setInspected(null);
      setImportValue('');
      setImportOpen(false);
      await loadAll();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Install failed.');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-[16px] font-semibold tracking-tight text-[var(--sx-text-primary)]">Plugins</h2>
          <p className="mt-0.5 text-[12.5px] text-[var(--sx-text-secondary)]">
            Extend ShreyX Code with skills, commands, and adapters from ShreyX, Claude, Antigravity, and Codex manifests.
          </p>
        </div>
        <Button variant="secondary" size="sm" onClick={() => setImportOpen(true)}>
          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
          Import plugin
        </Button>
      </div>

      {/* Installed Plugins */}
      {installed.length > 0 && (
        <section className="space-y-2.5">
          <h3 className="text-[12px] font-medium text-[var(--sx-text-secondary)]">
            Installed ({installed.length})
          </h3>
          <div className="divide-y divide-[var(--sx-border-subtle)] rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)]">
            {installed.map((plugin) => (
              <div key={plugin.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span
                      className={`h-2 w-2 shrink-0 rounded-full ${
                        plugin.enabled ? 'bg-[var(--sx-success)]' : 'bg-[var(--sx-text-muted)]'
                      }`}
                    />
                    <span className="truncate text-[13px] font-medium text-[var(--sx-text-primary)]">
                      {plugin.manifest.name}
                    </span>
                    <span className="font-mono text-[11px] text-[var(--sx-text-muted)]">
                      v{plugin.manifest.version} · {plugin.manifest.sourceEcosystem}
                    </span>
                  </div>
                  <p className="mt-0.5 truncate text-[12px] text-[var(--sx-text-secondary)]">
                    {plugin.manifest.description}
                  </p>
                </div>

                <div className="flex shrink-0 items-center gap-2">
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={busyId === plugin.id}
                    onClick={() => void handleToggleEnabled(plugin)}
                  >
                    {plugin.enabled ? 'Disable' : 'Enable'}
                  </Button>
                  <ActionMenu
                    align="right"
                    triggerLabel={`Actions for ${plugin.manifest.name}`}
                    triggerClassName="inline-flex h-7 w-7 items-center justify-center rounded-[var(--sx-radius-sm)] text-[var(--sx-text-muted)] hover:bg-[var(--sx-hover)] hover:text-[var(--sx-text-primary)]"
                    trigger={<MoreHorizontal className="h-3.5 w-3.5" aria-hidden="true" />}
                    sections={[
                      {
                        id: 'plugin-ops',
                        items: [
                          ...(plugin.manifest.hooks.length > 0
                            ? [
                                {
                                  id: 'hooks',
                                  label: plugin.hooksApproved ? 'Revoke hook permission' : 'Approve hooks',
                                  icon: ShieldCheck,
                                  onSelect: () => void handleApproveHooks(plugin),
                                },
                              ]
                            : []),
                          {
                            id: 'rollback',
                            label: 'Rollback version',
                            icon: RotateCcw,
                            onSelect: () => void handleRollback(plugin),
                          },
                          {
                            id: 'uninstall',
                            label: 'Uninstall plugin',
                            icon: Trash2,
                            danger: true,
                            onSelect: () => void handleUninstall(plugin),
                          },
                        ],
                      },
                    ]}
                  />
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Discover Plugins */}
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-[12px] font-medium text-[var(--sx-text-secondary)]">Available</h3>
          <div className="relative w-full sm:w-64">
            <Search
              className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--sx-text-muted)]"
              aria-hidden="true"
            />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter plugins..."
              className="h-8 w-full rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] pl-8 pr-3 text-[12px] text-[var(--sx-text-primary)] placeholder:text-[var(--sx-text-muted)] focus:border-[var(--sx-border-strong)] focus:outline-none"
            />
          </div>
        </div>

        {loading && catalog.length === 0 ? (
          <div className="rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] px-4 py-8 text-center text-[12.5px] text-[var(--sx-text-muted)]">
            Loading plugin directory...
          </div>
        ) : catalog.length === 0 ? (
          <div className="rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] px-4 py-8 text-center text-[12.5px] text-[var(--sx-text-muted)]">
            <Package className="mx-auto mb-2 h-5 w-5 opacity-60" aria-hidden="true" />
            No plugins match your search.
          </div>
        ) : (
          <div className="divide-y divide-[var(--sx-border-subtle)] rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)]">
            {catalog.map((item) => {
              const isInstalled = installedSlugs.has(item.manifest.slug);
              return (
                <div
                  key={item.id}
                  className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[13px] font-medium text-[var(--sx-text-primary)]">
                        {item.manifest.name}
                      </span>
                      <span className="text-[11.5px] text-[var(--sx-text-muted)]">
                        {item.manifest.publisher} · {item.manifest.sourceEcosystem}
                      </span>
                    </div>
                    <p className="mt-0.5 line-clamp-1 text-[12px] text-[var(--sx-text-secondary)]">
                      {item.manifest.description}
                    </p>
                    <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-[var(--sx-text-muted)]">
                      <span>{item.category}</span>
                      <span>·</span>
                      <span>{item.manifest.skills.length} skills</span>
                      <span>·</span>
                      <span>{item.manifest.commands.length} commands</span>
                    </div>
                  </div>

                  <div className="shrink-0">
                    {isInstalled ? (
                      <span className="inline-flex items-center gap-1.5 text-[12px] font-medium text-[var(--sx-success)]">
                        <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                        Installed
                      </span>
                    ) : (
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={busyId === item.id}
                        onClick={() => void handleInstallCatalog(item)}
                      >
                        <Download className="h-3.5 w-3.5" aria-hidden="true" />
                        {busyId === item.id ? 'Installing...' : 'Install'}
                      </Button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Collapsible Activity Log */}
      {logs.length > 0 && (
        <div className="border-t border-[var(--sx-border-subtle)] pt-4">
          <button
            type="button"
            onClick={() => setShowLogs((v) => !v)}
            className="inline-flex items-center gap-1.5 text-[12px] text-[var(--sx-text-muted)] hover:text-[var(--sx-text-primary)]"
          >
            {showLogs ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
            <span>Plugin activity log ({logs.length})</span>
          </button>
          {showLogs && (
            <div className="mt-2 divide-y divide-[var(--sx-border-subtle)] rounded-[var(--sx-radius-md)] border border-[var(--sx-border-subtle)] bg-[var(--sx-panel)] text-[11.5px]">
              {logs.slice(0, 15).map((entry) => (
                <div key={entry.id} className="flex items-center justify-between gap-3 px-3 py-2">
                  <div className="min-w-0 truncate text-[var(--sx-text-secondary)]">
                    <span className="font-mono text-[var(--sx-text-primary)]">{entry.action}</span> — {entry.details}
                  </div>
                  <span className="shrink-0 font-mono text-[10.5px] text-[var(--sx-text-muted)]">
                    {new Date(entry.createdAt).toLocaleTimeString()}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Import Plugin Modal */}
      {importOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs">
          <div className="w-full max-w-lg rounded-[var(--sx-radius-lg)] border border-[var(--sx-border-strong)] bg-[var(--sx-panel)] p-5 shadow-2xl">
            <div className="flex items-center justify-between gap-3">
              <h3 className="text-[14.5px] font-semibold text-[var(--sx-text-primary)]">Import Plugin</h3>
              <Button
                variant="icon"
                size="sm"
                aria-label="Close"
                onClick={() => {
                  setImportOpen(false);
                  setInspected(null);
                }}
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </Button>
            </div>

            <div className="mt-4 space-y-3">
              <label className="block space-y-1 text-[11.5px]">
                <span className="text-[var(--sx-text-secondary)]">Source</span>
                <select
                  value={importSourceType}
                  onChange={(e) => {
                    setImportSourceType(e.target.value as 'local_path' | 'github_url' | 'manifest_json');
                    setInspected(null);
                  }}
                  className="h-8 w-full rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-canvas)] px-2.5 text-[12.5px] text-[var(--sx-text-primary)]"
                >
                  <option value="github_url">GitHub repository URL</option>
                  <option value="local_path">Local directory path</option>
                  <option value="manifest_json">Manifest JSON</option>
                </select>
              </label>

              {importSourceType === 'manifest_json' ? (
                <textarea
                  rows={6}
                  value={importValue}
                  onChange={(e) => setImportValue(e.target.value)}
                  placeholder='{"name": "My Plugin", "version": "1.0.0", "skills": []}'
                  className="w-full rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-canvas)] p-2.5 font-mono text-[12px] text-[var(--sx-text-primary)]"
                />
              ) : (
                <input
                  value={importValue}
                  onChange={(e) => setImportValue(e.target.value)}
                  placeholder={
                    importSourceType === 'github_url'
                      ? 'https://github.com/owner/shreyx-plugin'
                      : '/path/to/plugin'
                  }
                  className="h-8 w-full rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-canvas)] px-2.5 font-mono text-[12px] text-[var(--sx-text-primary)]"
                />
              )}

              {inspected && (
                <div className="rounded-[var(--sx-radius-sm)] border border-[var(--sx-border-subtle)] bg-[var(--sx-canvas)] p-3 text-[12px]">
                  <div className="font-medium text-[var(--sx-text-primary)]">
                    {inspected.manifest.name}{' '}
                    <span className="font-mono text-[11px] text-[var(--sx-text-muted)]">
                      v{inspected.manifest.version}
                    </span>
                  </div>
                  <p className="mt-0.5 text-[11.5px] text-[var(--sx-text-secondary)]">
                    {inspected.manifest.description}
                  </p>
                  <p className="mt-1.5 text-[11px] text-[var(--sx-text-muted)]">
                    Compatibility: {inspected.compatibility.portable ? 'Compatible' : 'Has warnings'} ·{' '}
                    {inspected.manifest.skills.length} skills · {inspected.manifest.commands.length} commands
                  </p>
                </div>
              )}

              <div className="flex justify-end gap-2 pt-2">
                <Button variant="tertiary" size="sm" onClick={() => setImportOpen(false)}>
                  Cancel
                </Button>
                {!inspected ? (
                  <Button
                    variant="primary"
                    size="sm"
                    disabled={busyId === 'inspect' || !importValue.trim()}
                    onClick={() => void handleInspectImport()}
                  >
                    {busyId === 'inspect' ? 'Inspecting...' : 'Inspect manifest'}
                  </Button>
                ) : (
                  <Button
                    variant="primary"
                    size="sm"
                    disabled={busyId === 'install-inspected'}
                    onClick={() => void handleInstallInspected()}
                  >
                    {busyId === 'install-inspected' ? 'Installing...' : 'Install plugin'}
                  </Button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
