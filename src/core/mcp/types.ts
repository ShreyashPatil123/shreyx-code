export type McpPricingClassification =
  | 'FREE_OPEN_SOURCE'
  | 'FREE_HOSTED'
  | 'RECURRING_FREE_QUOTA'
  | 'USER_SUBSCRIPTION'
  | 'PAID_API'
  | 'TRIAL'
  | 'LOCAL_SELF_HOSTED'
  | 'UNVERIFIED_PRICING';

export type McpTransportType = 'stdio' | 'streamable-http' | 'sse';

export type McpScope = 'device' | 'account' | 'project';

export type McpAuthType = 'none' | 'api_key' | 'bearer' | 'oauth' | 'custom_headers';

export type McpToolPermission = 'allow' | 'ask' | 'deny';

export const MCP_MARKETPLACE_CATEGORIES = [
  'Development',
  'GitHub and Git',
  'Databases',
  'Browsers',
  'Cloud and infrastructure',
  'Productivity',
  'Search and research',
  'File systems',
  'Design tools',
  'Communication',
  'Monitoring and observability',
  'AI services',
] as const;

export type McpMarketplaceCategory = (typeof MCP_MARKETPLACE_CATEGORIES)[number];

export interface McpToolSchema {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface McpResourceSchema {
  uri: string;
  name: string;
  description?: string;
  mimeType?: string;
}

export interface McpSecurityWarning {
  toolName: string;
  severity: 'medium' | 'high';
  reason: string;
}

export interface McpRegistryServerItem {
  id: string;
  registryName: string;
  title: string;
  description: string;
  version: string;
  category: string;
  publisher: string;
  verifiedOfficial: boolean;
  source: 'official_mcp_registry' | 'curated_directory';
  websiteUrl?: string;
  repositoryUrl?: string;
  transport: McpTransportType;
  remoteUrl?: string;
  command?: string;
  args?: string[];
  envKeys?: string[];
  extraHeaders?: Record<string, string>;
  authType: McpAuthType;
  authPromptHint?: string;
  pricingClass: McpPricingClassification;
  pricingNote: string;
  updatedAt?: string;
}

export interface InstalledMcpServer {
  id: string;
  slug: string;
  name: string;
  registryName: string | null;
  description: string;
  version: string;
  category: string;
  publisher: string;
  scope: McpScope;
  ownerAccountId: string | null;
  projectId: string | null;
  transport: McpTransportType;
  remoteUrl: string | null;
  command: string | null;
  args: string[];
  envKeys: string[];
  extraHeaders: Record<string, string>;
  toolsets: string[];
  authType: McpAuthType;
  authHeaderName: string;
  pricingClass: McpPricingClassification;
  pricingNote: string;
  enabled: boolean;
  commandApproved: boolean;
  status: 'connected' | 'disconnected' | 'error' | 'needs_auth' | 'reapproval_required';
  lastError: string | null;
  lastConnectedAt: string | null;
  tools: McpToolSchema[];
  resources: McpResourceSchema[];
  toolPermissions: Record<string, McpToolPermission>;
  toolsIntegrityHash: string | null;
  approvedIntegrityHash: string | null;
  securityWarnings: McpSecurityWarning[];
  hasStoredCredential: boolean;
  maskedCredential: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface McpOneClickConnectResult {
  server: InstalledMcpServer | null;
  nextAction: 'none' | 'credential_required' | 'command_approval_required' | 'github_oauth';
  message: string;
}
