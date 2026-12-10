import {
  STRICT_FREE_ONLY_CLASSIFICATIONS,
  type BillingVerificationEvidence,
  type FreeClassification,
  type FreeModelEntry,
  type FreeProviderEntry,
  type ProviderAccountStatus,
  type ProviderConnectionGroup,
} from './types';

export interface ClassificationInput {
  locality: 'local' | 'cloud';
  inputPricePerMillionUsd: number | null;
  outputPricePerMillionUsd: number | null;
  evidence: BillingVerificationEvidence;
  isDiscontinued?: boolean;
  isRecurringFreeTier?: boolean;
  hasRecurringQuotaAllowance?: boolean;
  isSpecificFreeModelOnly?: boolean;
  isPromotionalCredit?: boolean;
  isTrialOnly?: boolean;
}

export interface ClassificationOutcome {
  classification: FreeClassification;
  eligibleForFreeOnly: boolean;
  reason: string;
}

/**
 * Deterministic Free Classification Engine.
 *
 * Strictly enforces:
 * - Zero advertised price alone is NEVER sufficient proof of genuine free access.
 * - Missing, conflicting, or disappeared billing evidence fails closed as UNVERIFIED.
 * - Expiring trials and one-time promotional credits are strictly separated from recurring free access.
 * - Funded-account or payment-method prerequisites disqualify a provider from RECURRING_FREE.
 */
export function classifyService(input: ClassificationInput): ClassificationOutcome {
  const { evidence } = input;

  if (input.isDiscontinued) {
    return {
      classification: 'DISCONTINUED',
      eligibleForFreeOnly: false,
      reason: evidence.summary || 'Service or free tier has been officially retired.',
    };
  }

  if (input.locality === 'local') {
    return {
      classification: 'LOCAL_SELF_HOSTED',
      eligibleForFreeOnly: true,
      reason: 'Runs locally on user hardware with zero external API billing.',
    };
  }

  if (evidence.sourceDisappeared || evidence.pricingConflicting) {
    return {
      classification: 'UNVERIFIED',
      eligibleForFreeOnly: false,
      reason: evidence.sourceDisappeared
        ? 'Official pricing or documentation source disappeared; failing closed as UNVERIFIED.'
        : 'Conflicting pricing or billing terms detected across sources; failing closed as UNVERIFIED.',
    };
  }

  // If paid credit purchase or funded account is strictly required to call API endpoints -> PAID
  if (evidence.fundedAccountRequired === true || evidence.creditPurchaseRequired === true) {
    return {
      classification: 'PAID',
      eligibleForFreeOnly: false,
      reason: 'Programmatic API inference requires a funded account or paid credit purchase.',
    };
  }

  // Explicitly positive non-zero token price when not covered by a recurring free tier/quota
  const hasNonZeroPrice =
    (input.inputPricePerMillionUsd !== null && input.inputPricePerMillionUsd > 0) ||
    (input.outputPricePerMillionUsd !== null && input.outputPricePerMillionUsd > 0);

  if (
    hasNonZeroPrice &&
    !input.isRecurringFreeTier &&
    !input.hasRecurringQuotaAllowance &&
    !input.isPromotionalCredit &&
    !input.isTrialOnly
  ) {
    return {
      classification: 'PAID',
      eligibleForFreeOnly: false,
      reason: `Advertised non-zero pricing ($${input.inputPricePerMillionUsd ?? '?'}/M in, $${input.outputPricePerMillionUsd ?? '?'}/M out).`,
    };
  }

  // Promotional credit or temporary trial checks (strictly excluded from Free Only)
  if (input.isPromotionalCredit) {
    return {
      classification: 'PROMOTIONAL_CREDIT',
      eligibleForFreeOnly: false,
      reason: 'One-time promotional credit only; does not renew and requires payment once depleted.',
    };
  }

  if (input.isTrialOnly || (evidence.accessExpires === true && evidence.quotaRenews !== true)) {
    return {
      classification: 'TRIAL',
      eligibleForFreeOnly: false,
      reason: 'Restricted or expiring trial access; excluded from strict recurring Free Only policy.',
    };
  }

  // Require positive verification that no payment method is mandatory and billing terms are known
  if (evidence.creditCardRequired === null || evidence.confidence === 'low') {
    return {
      classification: 'UNVERIFIED',
      eligibleForFreeOnly: false,
      reason:
        'Zero-priced catalogue listing lacks verified card-free/billing confirmation; classified UNVERIFIED (fail-closed).',
    };
  }

  if (evidence.creditCardRequired === true) {
    return {
      classification: 'PROMOTIONAL_CREDIT',
      eligibleForFreeOnly: false,
      reason: 'Requires payment method on file; excluded from zero-payment Free Only routing.',
    };
  }

  // Genuinely verified zero-payment categories
  if (input.isRecurringFreeTier && evidence.quotaRenews === true) {
    return {
      classification: 'RECURRING_FREE',
      eligibleForFreeOnly: true,
      reason: evidence.summary || 'Verified recurring free developer tier with renewing limits and no payment method.',
    };
  }

  if (input.hasRecurringQuotaAllowance && evidence.quotaRenews === true) {
    return {
      classification: 'FREE_QUOTA',
      eligibleForFreeOnly: true,
      reason: evidence.summary || 'Verified recurring daily/monthly free quota allowance with no payment method required.',
    };
  }

  if (
    input.isSpecificFreeModelOnly &&
    input.inputPricePerMillionUsd === 0 &&
    input.outputPricePerMillionUsd === 0 &&
    evidence.creditCardRequired === false
  ) {
    return {
      classification: 'FREE_MODEL',
      eligibleForFreeOnly: true,
      reason: evidence.summary || 'Verified $0 input/output model accessible without payment method or paid credits.',
    };
  }

  // Default fail-closed
  return {
    classification: 'UNVERIFIED',
    eligibleForFreeOnly: false,
    reason: 'Insufficient verified billing proof for recurring free access; failing closed as UNVERIFIED.',
  };
}

/**
 * Checks whether a classification is allowed under strict Free Only mode.
 */
export function isFreeOnlyEligibleClassification(classification: FreeClassification | undefined | null): boolean {
  if (!classification) return false;
  return STRICT_FREE_ONLY_CLASSIFICATIONS.has(classification);
}

/**
 * Validates whether a specific model entry can be routed under strict Free Only mode.
 */
export function isModelEligibleForFreeOnly(model: FreeModelEntry): boolean {
  if (!isFreeOnlyEligibleClassification(model.freeClassification)) {
    return false;
  }
  if (model.availabilityStatus !== 'available') {
    return false;
  }
  if (model.freeClassification !== 'LOCAL_SELF_HOSTED') {
    if (model.inputPricePerMillionUsd === null || model.outputPricePerMillionUsd === null) {
      return false;
    }
    if (model.inputPricePerMillionUsd > 0 || model.outputPricePerMillionUsd > 0) {
      return false;
    }
  }
  return true;
}

/**
 * Computes the UI grouping bucket for a provider based on classification + live account status.
 */
export function computeProviderGroup(
  provider: FreeProviderEntry,
  account: ProviderAccountStatus
): ProviderConnectionGroup {
  if (provider.classification === 'DISCONTINUED' || provider.classification === 'PAID') {
    return 'unavailable';
  }

  if (provider.classification === 'UNVERIFIED') {
    return 'unverified';
  }

  if (provider.classification === 'TRIAL' || provider.classification === 'PROMOTIONAL_CREDIT') {
    return 'trial_access';
  }

  // Check temporary quota exhaustion cooldown
  if (
    account.testStatus === 'exhausted' ||
    (account.exhaustedUntil && new Date(account.exhaustedUntil).getTime() > Date.now())
  ) {
    return 'free_exhausted';
  }

  if (provider.locality === 'local') {
    if (account.connected && provider.models.length > 0 && account.testStatus !== 'error') {
      return 'connected_available';
    }
    return 'unavailable';
  }

  if (account.connected && account.testStatus !== 'error' && account.testStatus !== 'missing_credential') {
    return 'connected_available';
  }

  if (provider.authType === 'oauth_pkce' || provider.authType === 'api_key_provisioning') {
    return 'requires_login';
  }

  return 'requires_api_key';
}
