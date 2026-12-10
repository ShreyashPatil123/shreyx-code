export type ConnectionKind = 'github' | 'mcp' | 'model_provider' | 'plugin';

export type ConnectionScope = 'device' | 'account' | 'project' | 'session';

export type ConnectionHealthStatus =
  | 'connected'
  | 'configured'
  | 'disconnected'
  | 'needs_auth'
  | 'expired'
  | 'revoked'
  | 'reapproval_required'
  | 'error';

export interface UnifiedConnectionRecord {
  id: string;
  kind: ConnectionKind;
  name: string;
  subtitle: string;
  scope: ConnectionScope;
  status: ConnectionHealthStatus;
  authMethod: string;
  lastVerifiedAt: string | null;
  lastError: string | null;
  capabilitiesCount: number;
  metadata?: Record<string, unknown>;
}

export interface UnifiedConnectionHealthReport {
  checkedAt: string;
  totalConnected: number;
  totalConfigured: number;
  issues: Array<{
    id: string;
    kind: ConnectionKind;
    name: string;
    severity: 'warning' | 'error';
    message: string;
  }>;
  connections: UnifiedConnectionRecord[];
  countsByKind: Record<ConnectionKind, { total: number; connected: number }>;
}

export interface ConnectionLifecycleResult {
  ok: boolean;
  kind: ConnectionKind;
  id?: string;
  status: ConnectionHealthStatus;
  message: string;
  nextAction?: 'oauth_popup' | 'credential_required' | 'command_approval_required' | 'none';
  authorizeUrl?: string;
  data?: unknown;
}
