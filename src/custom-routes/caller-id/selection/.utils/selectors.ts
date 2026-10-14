/**
 * One selector per scenario. Each returns the caller ID to use (or why not).
 * They run only AFTER validate-authority allowed the request.
 */
import { leasedPool, oneWayPool, type OneWayPoolNumber } from '../../../../db/caller-id-inventory.js';
import { createChildLogger } from '../../../../logger/index.js';
import { onboardingUsers } from '../../../../db/onboarding-users.js';
import { getOrProvision, type DedicatedNumberDeps } from '../../.utils/dedicated-number.js';
import { ensureVerified, type VerifiedCallerIdDeps } from '../../.utils/verified-caller-id.js';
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
  | { ok: false; status: number; reason: string }
  /** Scenario 1 only: the customer must finish Twilio's verification call first. */
  | { ok: 'pending'; callerId: string; validationCode: string; details?: Record<string, unknown> };

// --- Scenario 1 -----------------------------------------------------------------

/**
 * The customer's OWN number (from onboarding - never from the request).
 *   verification 'required': the number must be a verified caller ID on the
 *                            account; otherwise verification starts (pending)
 *   verification 'skip':     return the onboarded number as-is
 */
export async function selectOnBehalfOf(params: {
  externalCustomerId: string;
  target: CallerIdTarget;
  verification: 'required' | 'skip';
  deps: VerifiedCallerIdDeps;
}): Promise<SelectorResult> {
  // You can't call someone from their own number.
  if (params.target !== 'business') {
    return { ok: false, status: 400, reason: 'on_behalf_of_requires_target_business' };
  }
  const user = onboardingUsers.get(params.externalCustomerId);
  if (!user) return { ok: false, status: 409, reason: 'customer_not_onboarded' };
  const phoneNumber = user.phoneNumber;

  if (params.verification === 'skip') {
    log.info({ externalCustomerId: params.externalCustomerId }, 'On-behalf-of without account verification');
    return { ok: true, callerId: phoneNumber, callbackNumber: phoneNumber, details: { verification: 'skipped' } };
  }

  const result = await ensureVerified(params.deps, params.externalCustomerId, phoneNumber);
  switch (result.state) {
    case 'ready':
      return {
        ok: true,
        callerId: phoneNumber,
        callbackNumber: phoneNumber,
        expiresAt: result.expiresAt,
        details: { verification: result.how },
      };
    case 'pending':
      return { ok: 'pending', callerId: phoneNumber, validationCode: result.validationCode, details: { verification: result.how } };
    case 'error':
      return { ok: false, status: 502, reason: result.reason };
  }
}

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

/** The customer's dedicated number; bought on demand the first time. */
export async function selectDedicated(params: { externalCustomerId: string; deps: DedicatedNumberDeps }): Promise<SelectorResult> {
  const result = await getOrProvision(params.deps, params.externalCustomerId);
  if (!result.ok) {
    log.warn({ externalCustomerId: params.externalCustomerId, reason: result.reason }, 'Dedicated number unavailable');
    return { ok: false, status: 502, reason: result.reason };
  }
  log.info({ externalCustomerId: params.externalCustomerId, how: result.how }, 'Dedicated number resolved');
  return {
    ok: true,
    callerId: result.phoneNumber,
    callbackNumber: result.phoneNumber,
    details: { assignment: result.how, assignedAt: result.assignedAt },
  };
}
