export type GitHubAuthMethod = 'github_app_oauth' | 'github_device_flow' | 'fine_grained_pat';

export interface GitHubOrganizationSummary {
  login: string;
  avatarUrl: string;
  description: string | null;
}

export interface GitHubRepoSummary {
  id: number;
  name: string;
  fullName: string;
  owner: string;
  private: boolean;
  description: string | null;
  defaultBranch: string;
  htmlUrl: string;
  cloneUrl: string;
  language: string | null;
  updatedAt: string;
  permissions?: {
    admin?: boolean;
    push?: boolean;
    pull?: boolean;
  };
}

export interface DeviceGitHubConnection {
  id: string;
  osUserProfile: string;
  githubUserId: string;
  login: string;
  name: string;
  email: string | null;
  avatarUrl: string;
  profileUrl: string;
  authMethod: GitHubAuthMethod;
  scopes: string[];
  organizations: GitHubOrganizationSummary[];
  /** Device-level persistence setting: "Available across ShreyX accounts on this device" */
  sharedAcrossAccounts: boolean;
  ownerAccountId: string | null;
  isActive: boolean;
  status: 'connected' | 'expired' | 'revoked' | 'error';
  lastError: string | null;
  lastVerifiedAt: string;
  tokenExpiresAt: string | null;
  hasRefreshToken: boolean;
  maskedToken: string;
  storageBackend: string;
  createdAt: string;
  updatedAt: string;
}

export interface GitHubDeviceFlowStart {
  flowId: string;
  userCode: string;
  verificationUri: string;
  expiresIn: number;
  interval: number;
}

export interface GitHubPullRequestSummary {
  number: number;
  title: string;
  state: string;
  htmlUrl: string;
  headRef: string;
  baseRef: string;
  user: string;
  draft: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface GitHubIssueSummary {
  number: number;
  title: string;
  state: string;
  htmlUrl: string;
  user: string;
  labels: string[];
  createdAt: string;
}

export interface GitHubWorkflowRunSummary {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
  headBranch: string;
  htmlUrl: string;
  createdAt: string;
}

export interface GitHubReleaseSummary {
  id: number;
  tagName: string;
  name: string;
  draft: boolean;
  prerelease: boolean;
  htmlUrl: string;
  publishedAt: string | null;
}

export interface GitHubOAuthConfigStatus {
  oauthWebFlowConfigured: boolean;
  deviceFlowConfigured: boolean;
  githubAppSlug: string | null;
  callbackUrls: string[];
}

export interface GitHubMcpProvisioningSummary {
  serverId: string | null;
  status: 'connected' | 'needs_auth' | 'error' | 'not_configured';
  toolCount: number;
  enabledToolsets: string[];
  readOnly: boolean;
  error: string | null;
  fallbackRestGraphqlActive: boolean;
}

export interface GitHubPostConnectSummary {
  connection: DeviceGitHubConnection;
  discoveredRepoCount: number;
  mcp: GitHubMcpProvisioningSummary;
}
