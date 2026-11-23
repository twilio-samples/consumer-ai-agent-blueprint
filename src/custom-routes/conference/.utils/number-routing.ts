/**
 * Decide what a customer-leg call is FOR, based on the numbers involved and
 * (outbound) the /caller-id/selection it was placed with.
 *
 * Inbound - routed by the number dialled (`To`):
 *   leased pool number + active (To, From) lease -> callback to that customer's agent
 *   leased pool number, no matching lease        -> static message (no agent)
 *   one-way pool number                          -> static message (no agent)
 *   assigned dedicated number                    -> that customer's agent
 *   anything else (main number)                  -> default agent, no customer binding
 *
 * Outbound - bound by `params.selectionId` (from /caller-id/selection):
 *   valid granted selection whose callerId matches From -> bind customer + lease
 *   missing / unknown / mismatched                       -> default (logged)
 *
 * Static-message behaviour is deliberately minimal for now - see
 * docs/caller-id/README.md ("Extending callback handling").
 */
import { dedicatedNumbers, leasedPool, oneWayPool, selections } from '../../../db/caller-id-inventory.js';
import { createChildLogger } from '../../../logger/index.js';
import type { CallerIdType } from '../../caller-id/.utils/types.js';

const log = createChildLogger('number-routing');

/** Query/body param carrying the /caller-id/selection onto an outbound call's /twiml. */
export const SELECTION_ID_PARAM = 'selectionId';

export type RouteDecision =
  | {
      kind: 'agent';
      /** Who the agent is acting for, if known. */
      externalCustomerId?: string;
      scenario?: CallerIdType;
      leaseId?: string;
      selectionId?: string;
      /** What the call is for: the selection's purpose (outbound), or the lease's (scenario 2 callbacks). */
      purpose?: string | null;
      /** True when an inbound call is a business returning a leased-number call. */
      isLeaseCallback?: boolean;
      /**
       * Stored greeting for this call: the selection's outbound greeting, or the
       * lease's / dedicated number's inbound greeting. undefined = none stored
       * (TAC default); '' = deliberately silent. A `welcomeGreeting` param wins.
       */
      storedGreeting?: string;
      /**
       * Outbound: the destination check recorded on the selection (line type,
       * and flags such as destination_is_mobile), copied onto the call's
       * events so a traceback starting from the CallSid sees it.
       */
      destinationCheck?: { lineType: string | null; flags: string[] };
    }
  | { kind: 'static-message'; reason: 'lease_not_found' | 'one_way_number'; message: string };

/**
 * Spoken when a call to a pool number can't be routed to an agent:
 *   lease_not_found - leased number, no active lease for this caller (expired,
 *                     released, or the business called from a different number)
 *   one_way_number  - any call to a one-way pool number
 * Both say the same thing: it's a shared number. Extend later (voicemail, concierge).
 */
const SHARED_NUMBER_MESSAGE =
  "You've reached an AI Agent, this is a shared number, please call back the consumer's direct number if you have it.";

export const STATIC_MESSAGES = {
  lease_not_found: SHARED_NUMBER_MESSAGE,
  one_way_number: SHARED_NUMBER_MESSAGE,
} as const;

export function resolveInboundRoute(to: string | undefined, from: string | undefined): RouteDecision {
  if (!to) return { kind: 'agent' };

  if (leasedPool.isPoolNumber(to)) {
    const lease = from ? leasedPool.findActiveRoute(to, from) : undefined;
    if (!lease) {
      log.info({ to, from }, 'Inbound to leased number with no active lease for this caller');
      return { kind: 'static-message', reason: 'lease_not_found', message: STATIC_MESSAGES.lease_not_found };
    }
    leasedPool.touch(lease.leaseId, { lastInboundAt: new Date().toISOString() });
    log.info(
      { to, from, leaseId: lease.leaseId, externalCustomerId: lease.externalCustomerId },
      'Inbound lease callback routed to agent',
    );
    return {
      kind: 'agent',
      externalCustomerId: lease.externalCustomerId,
      scenario: 'business-with-proxy',
      leaseId: lease.leaseId,
      purpose: lease.purpose,
      isLeaseCallback: true,
      storedGreeting: lease.inboundGreeting ?? undefined,
    };
  }

  if (oneWayPool.isPoolNumber(to)) {
    log.info({ to, from }, 'Inbound to one-way pool number');
    return { kind: 'static-message', reason: 'one_way_number', message: STATIC_MESSAGES.one_way_number };
  }

  const owner = dedicatedNumbers.findOwnerWithGreeting(to);
  if (owner) {
    log.info({ to, externalCustomerId: owner.externalCustomerId }, 'Inbound to dedicated number routed to owner agent');
    return {
      kind: 'agent',
      externalCustomerId: owner.externalCustomerId,
      scenario: 'unique',
      storedGreeting: owner.inboundGreeting ?? undefined,
    };
  }

  return { kind: 'agent' };
}

const DESTINATION_FLAGS = new Set(['destination_is_mobile', 'destination_line_type_unavailable']);

/** The selection's destination line-type result and flags (absent if never checked). */
function destinationCheckOf(authority: Record<string, unknown>): { lineType: string | null; flags: string[] } | undefined {
  const destination = (authority.signals as { destination?: { source?: string; lineType?: string | null } } | undefined)?.destination;
  if (!destination || destination.source === 'skipped') return undefined;
  const flags = ((authority.reasons as string[] | undefined) ?? []).filter((r) => DESTINATION_FLAGS.has(r));
  return { lineType: destination.lineType ?? null, flags };
}

export function resolveOutboundRoute(selectionId: string | undefined, from: string | undefined): RouteDecision {
  if (!selectionId) return { kind: 'agent' };

  const selection = selections.get(selectionId);
  if (!selection || selection.outcome !== 'granted' || selection.revokedAt) {
    log.warn({ selectionId }, 'Outbound call carries unknown, non-granted or revoked selectionId; ignoring');
    return { kind: 'agent' };
  }
  // Defence in depth: the selection must have been for the number actually used.
  if (selection.callerId !== from) {
    log.warn({ selectionId, selectionCallerId: selection.callerId, from }, 'selectionId caller ID mismatch; ignoring');
    return { kind: 'agent' };
  }

  if (selection.leaseId) leasedPool.touch(selection.leaseId, { lastOutboundAt: new Date().toISOString() });
  const lease = selection.leaseId ? leasedPool.get(selection.leaseId) : undefined;
  log.info(
    { selectionId, externalCustomerId: selection.externalCustomerId, scenario: selection.type, leaseId: selection.leaseId },
    'Outbound call bound to caller-ID selection',
  );
  return {
    kind: 'agent',
    externalCustomerId: selection.externalCustomerId,
    scenario: selection.type as CallerIdType,
    leaseId: selection.leaseId ?? undefined,
    selectionId,
    purpose: selection.purpose ?? lease?.purpose ?? null,
    storedGreeting: selection.outboundGreeting ?? undefined,
    destinationCheck: destinationCheckOf(selection.authority),
  };
}
