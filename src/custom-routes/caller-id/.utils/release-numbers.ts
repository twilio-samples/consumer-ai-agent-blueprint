/**
 * Release the number(s) a customer holds. Shared by `POST /caller-id/release`
 * and `DELETE /onboarding/users/:id` (a deleted user must not keep numbers).
 *
 * What "release" means per scenario:
 *   business-with-proxy - active leases -> `released`; callbacks stop routing
 *                         immediately and the number is free for that business again
 *   unique              - dedicated number -> RELEASED FROM THE TWILIO ACCOUNT and
 *                         retired (it was bought for this customer)
 *   on-behalf-of        - verified caller ID removed from the Twilio account now
 *                         (kept only if another customer still relies on the number)
 *   business-one-way    - nothing to release (numbers are never held)
 *
 * Every released number is written to the audit trail (`caller_id_selections`,
 * outcome `released`), one row per number.
 *
 * `releaseAndRevoke()` also revokes the customer's still-usable selections in
 * the same scope (see revokeSelections), so a released number can't be called
 * from on an old selection. Use it from routes; `releaseNumbersForCustomer`
 * only releases.
 */
import type { Twilio } from 'twilio';
import { leasedPool, selections, verifiedCallerIds } from '../../../db/caller-id-inventory.js';
import { releaseDedicated } from './dedicated-number.js';
import { removeCallerId } from './verified-caller-id.js';

/** Scenarios that can hold a number for a customer. */
export const RELEASABLE_TYPES = ['business-with-proxy', 'unique', 'on-behalf-of'] as const;
export type ReleasableType = (typeof RELEASABLE_TYPES)[number];

export interface ReleaseFilter {
  /** Only this scenario; all three if omitted. */
  type?: ReleasableType;
  /** business-with-proxy only. */
  businessNumber?: string;
  /** business-with-proxy only. */
  leaseId?: string;
  /** Stored on each audit row. */
  reason?: string;
}

export interface ReleasedItem {
  releaseId: string;
  type: ReleasableType;
  phoneNumber: string;
  leaseId?: string;
  businessNumber?: string;
  /** on-behalf-of and unique: what happened on the Twilio account. */
  accountRemoval?: string;
}

/**
 * Revoke selections matching a release, so they can't place calls any more.
 *   no filter (release all / delete user) -> every usable selection, including
 *     one-way ones (one-way numbers aren't held, but the selection still is)
 *   type                                  -> that scenario's selections
 *   leaseId                               -> selections on that lease
 *   businessNumber                        -> proxy selections on the released leases
 */
export function revokeSelections(externalCustomerId: string, filter: ReleaseFilter, released: ReleasedItem[]) {
  const reason = filter.reason ?? 'released_by_request';
  if (filter.businessNumber && !filter.leaseId) {
    // Only the leases actually released for that business.
    return released
      .filter((r) => r.type === 'business-with-proxy' && r.leaseId)
      .flatMap((r) => selections.revokeForCustomer(externalCustomerId, reason, { type: 'business-with-proxy', leaseId: r.leaseId }));
  }
  const type = filter.type ?? (filter.leaseId ? 'business-with-proxy' : undefined);
  return selections.revokeForCustomer(externalCustomerId, reason, { type, leaseId: filter.leaseId });
}

/** Release numbers, then revoke the matching selections. What the routes call. */
export async function releaseAndRevoke(twilioClient: Twilio, externalCustomerId: string, filter: ReleaseFilter = {}) {
  const released = await releaseNumbersForCustomer(twilioClient, externalCustomerId, filter);
  const revokedSelections = revokeSelections(externalCustomerId, filter, released);
  return { released, revokedSelections };
}

export async function releaseNumbersForCustomer(
  twilioClient: Twilio,
  externalCustomerId: string,
  filter: ReleaseFilter = {},
): Promise<ReleasedItem[]> {
  const { businessNumber, leaseId } = filter;
  const reason = filter.reason ?? 'released_by_request';
  // A lease filter implies the proxy scenario only.
  const scope = filter.type ?? (businessNumber || leaseId ? 'business-with-proxy' : undefined);
  const released: ReleasedItem[] = [];

  const audit = (type: ReleasableType, destination: string, callerId: string, auditLeaseId: string | null, note?: string) =>
    selections.record({
      externalCustomerId,
      type,
      target: 'business',
      destination,
      outcome: 'released',
      callerId,
      leaseId: auditLeaseId,
      authority: {},
      reason: note ? `${reason}:${note}` : reason,
    });

  if (!scope || scope === 'business-with-proxy') {
    for (const lease of leasedPool.releaseForCustomer(externalCustomerId, { businessNumber, leaseId })) {
      const record = audit('business-with-proxy', lease.businessNumber, lease.poolNumber, lease.leaseId);
      released.push({
        releaseId: record.selectionId,
        type: 'business-with-proxy',
        phoneNumber: lease.poolNumber,
        leaseId: lease.leaseId,
        businessNumber: lease.businessNumber,
      });
    }
  }

  if (!scope || scope === 'unique') {
    const dedicated = await releaseDedicated(twilioClient, externalCustomerId);
    if (dedicated) {
      const record = audit('unique', dedicated.phoneNumber, dedicated.phoneNumber, null, dedicated.outcome);
      released.push({
        releaseId: record.selectionId,
        type: 'unique',
        phoneNumber: dedicated.phoneNumber,
        accountRemoval: dedicated.outcome,
      });
    }
  }

  if (!scope || scope === 'on-behalf-of') {
    const verified = verifiedCallerIds.get(externalCustomerId);
    // Pending verifications are closed too, so a late success can't re-verify.
    if (verified && (verified.status === 'verified' || verified.status === 'pending')) {
      const accountRemoval =
        verified.status === 'verified'
          ? await removeCallerId(twilioClient, verified)
          : (verifiedCallerIds.markRemoved(externalCustomerId, 'released_while_pending'), 'not_on_account');
      const record = audit('on-behalf-of', verified.phoneNumber, verified.phoneNumber, null, accountRemoval);
      released.push({
        releaseId: record.selectionId,
        type: 'on-behalf-of',
        phoneNumber: verified.phoneNumber,
        accountRemoval,
      });
    }
  }

  return released;
}
