/**
 * Onboarding domain types.
 *
 * Checks record WHAT HAPPENED, never an access decision. Deciding whether a
 * user has "suitably passed" belongs to whoever consumes the record later.
 */

/**
 * Onboarding tiers: which checks run.
 *   caller-id-only      OTP (possession) + line type. Enough to place calls.
 *   caller-id-sim-swap  adds SIM swap, plus identity match if identity details are sent.
 * Renamed from trial / full, which are still accepted on input (LEGACY_TIERS).
 */
export const ONBOARDING_TIERS = ['caller-id-only', 'caller-id-sim-swap'] as const;
export type OnboardingTier = (typeof ONBOARDING_TIERS)[number];

/** Old tier names, still accepted by the API and mapped on the way in. */
export const LEGACY_TIERS: Record<string, OnboardingTier> = { trial: 'caller-id-only', full: 'caller-id-sim-swap' };

/** The tier that runs SIM swap (and identity match, if identity details are given). */
export const runsFraudChecks = (tier: OnboardingTier) => tier === 'caller-id-sim-swap';

/** OTP channels supported by the possession check. */
export type OtpChannel = 'sms' | 'call';

/**
 * Possession is the one binary check, so it has its own vocabulary:
 *   pending  - code sent, waiting for the user
 *   approved - user returned the right code
 *   failed   - Verify rejected the check (too many attempts, ...)
 *   expired  - the code timed out (10 min) before a correct submission
 *   unavailable - Verify couldn't send (e.g. unsupported destination)
 */
export type PossessionStatus = 'pending' | 'approved' | 'failed' | 'expired' | 'unavailable';

/**
 * Lookup-based checks:
 *   completed   - Twilio returned data; see check_details for the result
 *   unavailable - Twilio couldn't answer (package not enabled/approved,
 *                 out of coverage, carrier gap). Error code is recorded.
 */
export type LookupCheckStatus = 'completed' | 'unavailable';

/** Any check may be skipped; the reason is recorded in check_details. */
export type CheckStatus = PossessionStatus | LookupCheckStatus | 'skipped';

export type SkipReason =
  | 'not_required_for_tier'
  | 'no_identity_supplied'
  | 'not_mobile'
  | 'not_implemented';

/** Optional Identity Match inputs. Sent to Twilio, never stored. */
export interface IdentityInput {
  firstName?: string;
  lastName?: string;
  addressLine1?: string;
  addressLine2?: string;
  city?: string;
  state?: string;
  postalCode?: string;
  /** ISO 3166-1 alpha-2, e.g. `US`. */
  countryCode?: string;
  /** Results need Twilio KYC (Trust Hub); otherwise Twilio returns null. */
  nationalId?: string;
  /** `YYYYMMDD` or `YYYY-MM-DD`. */
  dateOfBirth?: string;
}

/** Non-PII outcome of each check, stored as JSON in `check_details`. */
export interface CheckDetails {
  possession?: {
    verificationSid?: string;
    channel?: OtpChannel;
    sendCount?: number;
    lastSentAt?: string;
    approvedAt?: string;
    errorCode?: number;
    errorMessage?: string;
  };
  ownership?: {
    summaryScore?: number | null;
    /** Per-field match levels as returned by Twilio (e.g. `exact_match`). */
    matches?: Record<string, string | null>;
    /** Which input fields were supplied (names only, no values). */
    fieldsSupplied?: string[];
    errorCode?: number | null;
    errorMessage?: string | null;
    skipReason?: SkipReason;
  };
  simSwap?: {
    lastSimSwapDate?: string | null;
    swappedPeriod?: string | null;
    swappedInPeriod?: boolean | null;
    carrierName?: string | null;
    errorCode?: number | null;
    skipReason?: SkipReason;
  };
  deviceIntel?: { skipReason?: SkipReason };
  lineType?: {
    errorCode?: number | null;
    mobileCountryCode?: string | null;
    mobileNetworkCode?: string | null;
  };
  lookup?: { countryCode?: string; valid?: boolean; validationErrors?: string[] };
}

export interface OnboardingUser {
  externalCustomerId: string;
  phoneNumber: string;
  tier: OnboardingTier;
  possessionStatus: CheckStatus;
  ownershipStatus: CheckStatus;
  simSwapStatus: CheckStatus;
  deviceIntelStatus: CheckStatus;
  lineType: string | null;
  lineTypeCarrier: string | null;
  checkDetails: CheckDetails;
  termsVersion: string | null;
  termsAcceptedAt: string | null;
  createdAt: string;
  updatedAt: string;
  expiresAt: string;
}
