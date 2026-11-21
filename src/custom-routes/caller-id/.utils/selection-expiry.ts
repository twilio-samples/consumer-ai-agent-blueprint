/**
 * How long a granted caller-ID selection can place calls.
 *
 * A selection lives as long as the number it reserved, capped at the user's
 * onboarding expiry:
 *
 *   business-one-way      created_at + CALLER_ID_SELECTION_MAX_AGE_SECONDS (nothing is reserved)
 *   business-with-proxy   the lease's expires_at (while the lease is active)
 *   on-behalf-of          the verified caller ID's expires_at
 *                         (verification 'skip': falls back to the max age)
 *   unique                while the dedicated number is still assigned to the user
 *
 * Expiries are read live, so a lease extended or a verification renewed by a
 * later selection also extends earlier selections on the same number.
 *
 * Shared by place-outbound-call (enforcement) and the dashboard (display).
 * Grant/revocation/destination checks are the caller's job.
 */
import { dedicatedNumbers, leasedPool, verifiedCallerIds, type SelectionRecord } from '../../../db/caller-id-inventory.js';
import { onboardingUsers } from '../../../db/onboarding-users.js';

export interface SelectionExpiryOptions {
  maxAgeSeconds: number;
  onBehalfOfVerification: 'required' | 'skip';
}

export type SelectionUsability =
  | { usable: true; expiresAt: string }
  | { usable: false; reason: string };

const earlier = (a: string, b: string) => (new Date(a) <= new Date(b) ? a : b);

/** The number's own expiry for this selection, or a reason it no longer holds. */
function numberExpiry(
  selection: SelectionRecord,
  { maxAgeSeconds, onBehalfOfVerification }: SelectionExpiryOptions,
): { expiresAt: string | null } | { reason: string } {
  const maxAge = new Date(new Date(selection.createdAt).getTime() + maxAgeSeconds * 1000).toISOString();
  const maxAgeExpiry = new Date(maxAge) > new Date() ? { expiresAt: maxAge } : { reason: 'selection_expired' };

  switch (selection.type) {
    case 'business-with-proxy': {
      const lease = selection.leaseId ? leasedPool.get(selection.leaseId) : undefined;
      if (!lease || lease.status !== 'active' || new Date(lease.expiresAt) <= new Date()) return { reason: 'lease_not_active' };
      return { expiresAt: lease.expiresAt };
    }
    case 'on-behalf-of': {
      if (onBehalfOfVerification === 'skip') return maxAgeExpiry;
      // It presents the user's own number: it must STILL be a verified caller ID
      // (not released, expired or failed since the selection).
      const verified = verifiedCallerIds.get(selection.externalCustomerId);
      const stillVerified =
        verified?.status === 'verified' &&
        verified.phoneNumber === selection.callerId &&
        !!verified.expiresAt &&
        new Date(verified.expiresAt) > new Date();
      return stillVerified ? { expiresAt: verified.expiresAt } : { reason: 'caller_id_not_verified' };
    }
    case 'unique': {
      const dedicated = dedicatedNumbers.getAssigned(selection.externalCustomerId);
      if (dedicated?.phoneNumber !== selection.callerId) return { reason: 'dedicated_number_not_assigned' };
      return { expiresAt: null }; // held until released
    }
    default:
      return maxAgeExpiry; // business-one-way: nothing reserved
  }
}

/** Can this (granted, unrevoked) selection place a call right now, and until when? */
export function selectionUsability(selection: SelectionRecord, options: SelectionExpiryOptions): SelectionUsability {
  // Belt and braces: never call for a user who no longer exists or whose onboarding lapsed.
  const user = onboardingUsers.get(selection.externalCustomerId);
  if (!user) return { usable: false, reason: 'customer_not_onboarded' };
  if (new Date(user.expiresAt) <= new Date()) return { usable: false, reason: 'onboarding_expired' };

  const number = numberExpiry(selection, options);
  if ('reason' in number) return { usable: false, reason: number.reason };
  return { usable: true, expiresAt: number.expiresAt ? earlier(number.expiresAt, user.expiresAt) : user.expiresAt };
}
