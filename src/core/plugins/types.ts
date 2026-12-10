export type PluginSourceEcosystem = 'shreyx' | 'claude-code' | 'antigravity' | 'codex' | 'github' | 'local';

export type PluginPermission =
  | 'read_files'
  | 'write_files'
  | 'run_commands'
  | 'network_access'
  | 'mcp_servers'
  | 'lifecycle_hooks'
  | 'git_operations';

export interface PluginSkillEntry {
  name: string;
  description: string;
  instructions: string;
  sourceFile?: string;
}

export interface PluginAgentEntry {
  name: string;
  role: string;
  description: string;
  systemPrompt?: string;
}

export interface PluginCommandEntry {
  name: string;
  description: string;
  promptTemplate: string;
}

export interface PluginHookEntry {
  event: string;
  command: string;
  description?: string;
}

export interface PluginMcpBundleEntry {
  name: string;
  transport: 'stdio' | 'streamable-http' | 'sse';
  command?: string;
  args?: string[];
  url?: string;
}

export interface PluginCompatibilityReport {
  detectedFormat: PluginSourceEcosystem;
  portable: boolean;
  supportedFeatures: string[];
  unsupportedFeatures: string[];
  warnings: string[];
}

export interface ShreyXPluginManifest {
  slug: string;
  name: string;
  version: string;
  description: string;
  publisher: string;
  category: string;
  homepage?: string;
  repositoryUrl?: string;
  sourceEcosystem: PluginSourceEcosystem;
  permissions: PluginPermission[];
  skills: PluginSkillEntry[];
  agents: PluginAgentEntry[];
  commands: PluginCommandEntry[];
  hooks: PluginHookEntry[];
  mcpServers: PluginMcpBundleEntry[];
  compatibility: PluginCompatibilityReport;
}

export interface PluginCatalogItem {
  id: string;
  slug: string;
  name: string;
  version: string;
  latestVersion: string;
  description: string;
  publisher: string;
  verifiedPublisher: boolean;
  category: string;
  sourceEcosystem: PluginSourceEcosystem;
  homepage?: string;
  repositoryUrl?: string;
  manifest: ShreyXPluginManifest;
}

export interface InstalledPluginRecord {
  id: string;
  slug: string;
  name: string;
  version: string;
  availableUpdateVersion: string | null;
  description: string;
  publisher: string;
  category: string;
  sourceEcosystem: PluginSourceEcosystem;
  installSource: string;
  installPath: string | null;
  enabled: boolean;
  hooksApproved: boolean;
  integritySha256: string;
  manifest: ShreyXPluginManifest;
  hasRollbackSnapshot: boolean;
  installedAt: string;
  updatedAt: string;
}

export interface PluginActivityLog {
  id: string;
  pluginId: string;
  pluginName: string;
  action: string;
  outcome: 'success' | 'error' | 'blocked';
  details: string;
  createdAt: string;
}
