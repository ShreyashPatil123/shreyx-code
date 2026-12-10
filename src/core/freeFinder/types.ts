import type { ProviderLocality, ProviderProtocol } from '../types';

export type FreeClassification =
  | 'RECURRING_FREE'
  | 'FREE_QUOTA'
  | 'FREE_MODEL'
  | 'PROMOTIONAL_CREDIT'
  | 'TRIAL'
  | 'LOCAL_SELF_HOSTED'
  | 'PAID'
  | 'UNVERIFIED'
  | 'DISCONTINUED';

export const STRICT_FREE_ONLY_CLASSIFICATIONS: ReadonlySet<FreeClassification> = new Set([
  'RECURRING_FREE',
  'FREE_QUOTA',
  'FREE_MODEL',
  'LOCAL_SELF_HOSTED',
]);

export type ProviderAuthType =
  | 'oauth_pkce'
  | 'api_key_provisioning'
  | 'browser_login_key'
  | 'manual_api_key'
  | 'none_local';

export type ProviderConnectionGroup =
  | 'connected_available'
  | 'requires_login'
  | 'requires_api_key'
  | 'free_exhausted'
  | 'trial_access'
  | 'unverified'
  | 'unavailable';

export type ConfidenceLevel = 'high' | 'medium' | 'low';

export interface SourceReference {
  title: string;
  url: string;
  verifiedAt: string;
}

export interface BillingVerificationEvidence {
  creditCardRequired: boolean | null;
  fundedAccountRequired: boolean | null;
  creditPurchaseRequired: boolean | null;
  accessExpires: boolean | null;
  quotaRenews: boolean | null;
  nonCommercialOnly: boolean | null;
  dataRetentionNote: string;
  usageRestrictions: string;
  pricingConflicting?: boolean;
  sourceDisappeared?: boolean;
  endpointVerifiedOnPlan?: boolean | null;
  confidence: ConfidenceLevel;
  summary: string;
}

export interface FreeModelEntry {
  providerId: string;
  modelId: string;
  displayName: string;
  contextLength: number;
  inputPricePerMillionUsd: number | null;
  outputPricePerMillionUsd: number | null;
  freeClassification: FreeClassification;
  toolCalling: boolean;
  streaming: boolean;
  vision: boolean;
  reasoning: boolean;
  structuredOutput: boolean;
  regionRestrictions: string | null;
  availabilityStatus: 'available' | 'exhausted' | 'discontinued' | 'unverified' | 'requires_paid_plan';
  sourceCatalogue: 'openrouter_api' | 'models_dev' | 'provider_api' | 'local_probe' | 'verified_registry';
  verifiedAt: string;
}

export interface FreeProviderEntry {
  id: string;
  name: string;
  vendor: string;
  website: string;
  docsUrl: string;
  signupUrl: string;
  authUrl: string;
  apiBaseUrl: string;
  modelsEndpoint: string | null;
  protocol: ProviderProtocol;
  locality: ProviderLocality;
  authType: ProviderAuthType;
  oauthSupported: boolean;
  autoKeyProvisioning: boolean;
  requiresAccountId?: boolean;
  envVarName: string | null;
  classification: FreeClassification;
  freeQuota: string;
  rateLimits: string;
  paymentMethodRequirement: string;
  regionalAvailability: string;
  evidence: BillingVerificationEvidence;
  verifiedAt: string;
  sources: SourceReference[];
  models: FreeModelEntry[];
}

export interface ProviderAccountStatus {
  providerId: string;
  connected: boolean;
  authSource: 'vault' | 'env' | 'oauth_pkce' | 'local' | 'none';
  maskedCredential: string | null;
  storageBackend: string | null;
  expiresAt: string | null;
  lastTestedAt: string | null;
  lastLatencyMs: number | null;
  testStatus: 'untested' | 'healthy' | 'error' | 'exhausted' | 'missing_credential';
  testError: string | null;
  exhaustedUntil: string | null;
  exhaustedReason: string | null;
  registeredProviderId: string | null;
  planQuotaInfo: string | null;
  requestsCount24h: number;
}

export interface EnrichedFreeProvider extends FreeProviderEntry {
  account: ProviderAccountStatus;
  group: ProviderConnectionGroup;
}

export interface RegistryChangeLog {
  scannedAt: string;
  registryVersion: number;
  addedProviders: string[];
  addedModels: number;
  discontinuedModels: number;
  priceChanges: number;
  sourcesQueried: Array<{
    name: string;
    url: string;
    ok: boolean;
    durationMs: number;
    itemCount: number;
    error?: string;
  }>;
}

export interface FreeRegistrySnapshot {
  version: number;
  lastScannedAt: string;
  cacheTtlMinutes: number;
  providers: FreeProviderEntry[];
  lastChangeLog: RegistryChangeLog | null;
}

export interface FreeUsageRecord {
  id: string;
  providerId: string;
  modelId: string;
  sessionId: string | null;
  inputTokens: number;
  outputTokens: number;
  estimatedCostUsd: number;
  freeOnlyMode: boolean;
  status: 'ok' | 'rate_limited' | 'blocked_policy' | 'error';
  createdAt: string;
}
