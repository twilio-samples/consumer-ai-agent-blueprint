/**
 * validate-authority: may this customer's agent get a caller ID for this call?
 *
 * Called by /caller-id/selection for EVERY scenario before any number is
 * handed out. It is the single place to impose standards on top of the
 * onboarding checks (possession, ownership, SIM swap, line type, expiry).
 *
 * Default policy:
 *   - DENY if the customer has no onboarding record (`no_onboarding_record`)
 *   - DENY if the onboarding record has expired (`onboarding_expired`)
 *   - DENY on-behalf-of unless possession (OTP) is approved - the agent will
 *     present the customer's own number (`possession_not_approved`)
 *   - destination line type (CALLER_ID_DESTINATION_LINE_TYPE_CHECK):
 *       deny - DENY a mobile destination (`destination_is_mobile`), and DENY if
 *              the Lookup failed (`destination_line_type_unavailable`)
 *       warn - note the same reasons but allow
 *   - otherwise ALLOW, noting gaps (`possession_not_approved`)
 *     so the audit trail shows what a stricter policy would have seen.
 * Replace it with `setAuthorityPolicy()`:
 *
 *   setAuthorityPolicy(({ type, onboarding }) => {
 *     if (!onboarding) return deny('no_onboarding_record');
 *     if (onboarding.possessionStatus !== 'approved') return deny('possession_not_approved');
 *     if (type === 'business-with-proxy' && onboarding.tier !== 'caller-id-sim-swap') return deny('sim_swap_tier_required');
 *     return allow();
 *   });
 *
 * The result (allowed, reasons, signals) is stored on the selection record.
 */
import { onboardingUsers } from '../../../../db/onboarding-users.js';
import { createChildLogger } from '../../../../logger/index.js';
import type { OnboardingUser } from '../../../onboarding/.utils/types.js';
import type { CallerIdTarget, CallerIdType } from '../../.utils/types.js';
import type { DestinationLineType } from './destination-line-type.js';

const log = createChildLogger('validate-authority');

export interface AuthorityRequest {
  type: CallerIdType;
  target: CallerIdTarget;
  externalCustomerId: string;
  /** E.164 the agent intends to call. */
  destination: string;
  /** The stored onboarding record, if the customer was onboarded. */
  onboarding: OnboardingUser | undefined;
  /** Line type of `destination`, and the configured check mode. */
  destinationLineType: DestinationLineType;
}

export interface AuthorityResult {
  allowed: boolean;
  /** Machine-readable reasons; for a denial, why. For an allow, notable gaps. */
  reasons: string[];
  /** Snapshot of the signals the decision was based on (for the audit trail). */
  signals: Record<string, unknown>;
}

export type AuthorityPolicy = (request: AuthorityRequest) => Omit<AuthorityResult, 'signals'> | Promise<Omit<AuthorityResult, 'signals'>>;

export const allow = (...reasons: string[]) => ({ allowed: true, reasons });
export const deny = (...reasons: string[]) => ({ allowed: false, reasons });

function signalsFor(onboarding: OnboardingUser | undefined, destination: DestinationLineType): Record<string, unknown> {
  if (!onboarding) return { onboarded: false, destination };
  return {
    destination,
    onboarded: true,
    tier: onboarding.tier,
    expired: new Date(onboarding.expiresAt) <= new Date(),
    possession: onboarding.possessionStatus,
    ownership: onboarding.ownershipStatus,
    ownershipScore: onboarding.checkDetails.ownership?.summaryScore ?? null,
    simSwap: onboarding.simSwapStatus,
    swappedInPeriod: onboarding.checkDetails.simSwap?.swappedInPeriod ?? null,
    deviceIntel: onboarding.deviceIntelStatus,
    lineType: onboarding.lineType,
    // Consent evidence for tracebacks, kept here because deleting the user removes
    // their onboarding record. No raw personal data (the phone number stays out).
    consent: {
      termsVersion: onboarding.termsVersion,
      termsAcceptedAt: onboarding.termsAcceptedAt,
      onboardedAt: onboarding.createdAt,
      possessionApprovedAt: onboarding.checkDetails.possession?.approvedAt ?? null,
      possessionChannel: onboarding.checkDetails.possession?.channel ?? null,
      verificationSid: onboarding.checkDetails.possession?.verificationSid ?? null,
    },
  };
}

/**
 * Default: deny customers who were never onboarded or whose onboarding has
 * expired; otherwise allow, but flag what a stricter policy would care about.
 */
const defaultPolicy: AuthorityPolicy = ({ type, onboarding, destinationLineType }) => {
  if (!onboarding) return deny('no_onboarding_record');
  if (new Date(onboarding.expiresAt) <= new Date()) return deny('onboarding_expired');
  if (type === 'on-behalf-of' && onboarding.possessionStatus !== 'approved') return deny('possession_not_approved');
  const notes: string[] = [];
  const destinationIssue = destinationLineType.restricted
    ? 'destination_is_mobile'
    : destinationLineType.error
      ? 'destination_line_type_unavailable'
      : undefined;
  if (destinationIssue) {
    if (destinationLineType.mode === 'deny') return deny(destinationIssue);
    notes.push(destinationIssue);
  }
  if (onboarding.possessionStatus !== 'approved') notes.push('possession_not_approved');
  return allow(...notes);
};

let policy: AuthorityPolicy = defaultPolicy;

/** Replace the authority policy. Call before `server.start()`. */
export function setAuthorityPolicy(next: AuthorityPolicy): void {
  policy = next;
}

export async function validateAuthority(
  request: Omit<AuthorityRequest, 'onboarding'>,
): Promise<AuthorityResult> {
  const onboarding = onboardingUsers.get(request.externalCustomerId);
  const signals = signalsFor(onboarding, request.destinationLineType);
  try {
    const decision = await policy({ ...request, onboarding });
    log.info(
      { externalCustomerId: request.externalCustomerId, type: request.type, allowed: decision.allowed, reasons: decision.reasons },
      'Authority evaluated',
    );
    return { ...decision, signals };
  } catch (err) {
    // A broken policy must fail closed - never hand out a number on error.
    log.error({ err, externalCustomerId: request.externalCustomerId }, 'Authority policy threw; denying');
    return { allowed: false, reasons: ['policy_error'], signals };
  }
}
