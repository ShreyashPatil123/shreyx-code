export interface AccountWorkspacePreferences {
  roleFocus: 'software_engineering' | 'fullstack_systems' | 'devops_automation' | 'research_prototyping';
  defaultRunMode: 'autonomous' | 'plan_only';
  preferredTheme?: 'graphite' | 'midnight' | 'charcoal' | 'porcelain';
}

export interface ShreyXAccount {
  id: string;
  email: string;
  displayName: string;
  avatarColor: string;
  bio: string;
  emailVerified: boolean;
  onboardingCompleted: boolean;
  workspacePreferences: AccountWorkspacePreferences;
  authProvider: 'password' | 'google' | 'otp';
  createdAt: string;
  updatedAt: string;
  lastLoginAt: string | null;
}

export interface AuthSessionRecord {
  id: string;
  accountId: string;
  deviceId: string;
  deviceLabel: string;
  userAgent: string;
  rememberMe: boolean;
  createdAt: string;
  lastUsedAt: string;
  expiresAt: string;
  revokedAt: string | null;
  isCurrent?: boolean;
}

export interface AuthTokenBundle {
  accessToken: string;
  refreshToken: string;
  expiresAt: string;
  refreshExpiresAt: string;
  session: AuthSessionRecord;
  account: ShreyXAccount;
}

export interface VerificationChallengeResult {
  sent: boolean;
  deliveryChannel: 'smtp' | 'local_outbox';
  expiresAt: string;
  /** Only populated when SMTP is not configured (local/dev mode) so the user can genuinely complete verification. */
  devCodePreview?: string;
  devTokenPreview?: string;
  message: string;
}

export interface AuthStateResponse {
  authenticated: boolean;
  offlineLocalMode: boolean;
  account: ShreyXAccount | null;
  sessionId: string | null;
  onboardingCompleted: boolean;
  deviceAccounts: Array<{
    id: string;
    email: string;
    displayName: string;
    avatarColor: string;
    emailVerified: boolean;
    lastLoginAt: string | null;
  }>;
  googleOAuthConfigured: boolean;
  firebaseAuthConfigured?: boolean;
}
