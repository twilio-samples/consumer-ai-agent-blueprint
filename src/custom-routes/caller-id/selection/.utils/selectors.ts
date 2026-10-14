/**
 * One selector per scenario. Each returns the caller ID to use (or why not).
 * They run only AFTER validate-authority allowed the request.
 */
import { dedicatedNumbers, leasedPool, oneWayPool, type OneWayPoolNumber } from '../../../../db/caller-id-inventory.js';
import { createChildLogger } from '../../../../logger/index.js';
import type { CallerIdTarget } from '../../.utils/types.js';

const log = createChildLogger('caller-id-selectors');

export type SelectorResult =
  | {
      ok: true;
      callerId: string;
      /** The number a business should call back on (spoken in the agent's opening line). */
      callbackNumber: string | null;
      leaseId?: string;
      expiresAt?: string;
      details?: Record<string, unknown>;
    }
  | { ok: false; status: number; reason: string };

// --- Scenario 2 -----------------------------------------------------------------

export function selectLeased(params: {
  externalCustomerId: string;
  destination: string;
  target: CallerIdTarget;
  leaseTtlSeconds: number;
  purpose?: string;
}): SelectorResult {
  const allocation = leasedPool.allocate(params.externalCustomerId, params.destination, params.leaseTtlSeconds, params.purpose);
  if (allocation.outcome === 'pool_exhausted') {
    // TODO: overflow (buy more / fall back to one-way pool). See docs/todo.md.
    log.warn({ destination: params.destination }, 'Leased pool exhausted for this business');
    return { ok: false, status: 503, reason: 'leased_pool_exhausted' };
  }
  const { lease } = allocation;
  log.info(
    { leaseId: lease.leaseId, poolNumber: lease.poolNumber, outcome: allocation.outcome, expiresAt: lease.expiresAt },
    'Lease allocated',
  );
  return {
    ok: true,
    callerId: lease.poolNumber,
    callbackNumber: lease.poolNumber,
    leaseId: lease.leaseId,
    expiresAt: lease.expiresAt,
    details: { leaseOutcome: allocation.outcome },
  };
}

// --- Scenario 3 -----------------------------------------------------------------

/**
 * Pick the "best" one-way number. Pluggable so reputation / area-code / tier
 * logic can be layered in later without touching the route.
 */
export type OneWayStrategy = (candidates: OneWayPoolNumber[], destination: string) => OneWayPoolNumber | undefined;

/** Default: least recently used, then least used overall. */
export const leastRecentlyUsed: OneWayStrategy = (candidates) =>
  [...candidates].sort(
    (a, b) => (a.lastUsedAt ?? '').localeCompare(b.lastUsedAt ?? '') || a.useCount - b.useCount,
  )[0];

let oneWayStrategy: OneWayStrategy = leastRecentlyUsed;

/** Replace the one-way selection strategy. Call before `server.start()`. */
export function setOneWayStrategy(next: OneWayStrategy): void {
  oneWayStrategy = next;
}

export function selectOneWay(params: { destination: string }): SelectorResult {
  const choice = oneWayStrategy(oneWayPool.listActive(), params.destination);
  if (!choice) {
    return { ok: false, status: 503, reason: 'one_way_pool_empty' };
  }
  oneWayPool.recordUse(choice.phoneNumber);
  // One-way: callbacks aren't routed to the agent, so there's no callback number to give out.
  return { ok: true, callerId: choice.phoneNumber, callbackNumber: null };
}

// --- Scenario 4 -----------------------------------------------------------------

export function selectDedicated(params: { externalCustomerId: string }): SelectorResult {
  const assignment = dedicatedNumbers.getOrAssign(params.externalCustomerId);
  if (assignment.outcome === 'reserve_exhausted') {
    // TODO: overflow (buy on demand). See docs/todo.md.
    return { ok: false, status: 503, reason: 'dedicated_reserve_exhausted' };
  }
  log.info({ externalCustomerId: params.externalCustomerId, outcome: assignment.outcome }, 'Dedicated number resolved');
  return {
    ok: true,
    callerId: assignment.phoneNumber,
    callbackNumber: assignment.phoneNumber,
    details: { assignment: assignment.outcome, assignedAt: assignment.assignedAt },
  };
}
