/**
 * Read-only queries for the dashboard. Kept out of the product repositories
 * (src/db/*) because they're reporting views, not domain operations.
 */
import { selections } from '../../../db/caller-id-inventory.js';
import { getDb } from '../../../db/index.js';
import { selectionUsability, type SelectionExpiryOptions } from '../../caller-id/.utils/selection-expiry.js';

const db = () => getDb();
const count = (sql: string, ...args: (string | number | null)[]) =>
  (db().prepare(sql).get(...args) as { n: number }).n;

const hoursAgo = (h: number) => new Date(Date.now() - h * 60 * 60 * 1000).toISOString();

export function userCounts() {
  const now = new Date().toISOString();
  return {
    total: count('SELECT COUNT(*) AS n FROM onboarding_users'),
    callerIdOnly: count(`SELECT COUNT(*) AS n FROM onboarding_users WHERE tier = 'caller-id-only'`),
    callerIdSimSwap: count(`SELECT COUNT(*) AS n FROM onboarding_users WHERE tier = 'caller-id-sim-swap'`),
    expired: count('SELECT COUNT(*) AS n FROM onboarding_users WHERE expires_at <= ?', now),
    possessionApproved: count(`SELECT COUNT(*) AS n FROM onboarding_users WHERE possession_status = 'approved'`),
  };
}

export function leasedPoolCounts() {
  const now = new Date().toISOString();
  const total = count(`SELECT COUNT(*) AS n FROM leased_pool_numbers WHERE status = 'active'`);
  // A number is "leased" if it holds at least one active lease (it can hold several, one per business).
  const leasedNumbers = count(
    `SELECT COUNT(DISTINCT pool_number) AS n FROM leases WHERE status = 'active' AND expires_at > ?`,
    now,
  );
  const activeLeases = count(`SELECT COUNT(*) AS n FROM leases WHERE status = 'active' AND expires_at > ?`, now);
  return { total, leasedNumbers, freeNumbers: total - leasedNumbers, activeLeases };
}

export function oneWayPoolCounts() {
  return {
    total: count(`SELECT COUNT(*) AS n FROM one_way_pool_numbers WHERE status = 'active'`),
    usedLast24h: count(`SELECT COUNT(*) AS n FROM one_way_pool_numbers WHERE last_used_at >= ?`, hoursAgo(24)),
  };
}

export function dedicatedCounts() {
  return { assigned: count(`SELECT COUNT(*) AS n FROM dedicated_numbers WHERE status = 'assigned'`) };
}

export function verifiedCallerIdCounts() {
  const now = new Date().toISOString();
  return {
    verified: count(`SELECT COUNT(*) AS n FROM verified_caller_ids WHERE status = 'verified' AND expires_at > ?`, now),
    pending: count(`SELECT COUNT(*) AS n FROM verified_caller_ids WHERE status = 'pending'`),
  };
}

export function callCounts24h() {
  const since = hoursAgo(24);
  const by = (outcome: string) =>
    count('SELECT COUNT(*) AS n FROM outbound_call_attempts WHERE outcome = ? AND created_at >= ?', outcome, since);
  return {
    placed: by('placed'),
    rejected: by('rejected'),
    error: by('error'),
    inbound: count(`SELECT COUNT(*) AS n FROM events WHERE type = 'call.received' AND direction = 'inbound' AND occurred_at >= ?`, since),
    sharedNumberMessages: count(`SELECT COUNT(*) AS n FROM events WHERE type = 'call.static_message' AND occurred_at >= ?`, since),
  };
}

// --- Per-user detail -------------------------------------------------------------

/** Everything a customer currently holds (for the expandable row). */
export function activeHoldingsFor(externalCustomerId: string) {
  const now = new Date().toISOString();
  return {
    leases: db()
      .prepare(
        `SELECT lease_id, pool_number, business_number, purpose, leased_at, expires_at, last_call_at FROM leases
         WHERE external_customer_id = ? AND status = 'active' AND expires_at > ? ORDER BY leased_at DESC`,
      )
      .all(externalCustomerId, now),
    dedicated: db()
      .prepare(`SELECT phone_number, assigned_at FROM dedicated_numbers WHERE external_customer_id = ? AND status = 'assigned'`)
      .get(externalCustomerId) ?? null,
    verifiedCallerId: db()
      .prepare(
        `SELECT phone_number, status, verified_at, expires_at FROM verified_caller_ids
         WHERE external_customer_id = ? AND status IN ('verified', 'pending')`,
      )
      .get(externalCustomerId) ?? null,
  };
}

/**
 * Granted selections still usable for placing calls. `expires_at` is when
 * place-outbound-call stops accepting the selection (see selection-expiry.ts).
 */
export function activeSelectionsFor(externalCustomerId: string, options: SelectionExpiryOptions) {
  const rows = db()
    .prepare(
      `SELECT s.selection_id, s.type, s.destination, s.caller_id, s.lease_id, s.created_at,
              s.outbound_greeting, s.inbound_greeting, s.purpose,
              json_extract(s.authority, '$.reasons') AS authority_reasons,
              (SELECT COUNT(*) FROM outbound_call_attempts a WHERE a.selection_id = s.selection_id AND a.outcome = 'placed') AS calls_placed
       FROM caller_id_selections s
       WHERE s.external_customer_id = ? AND s.outcome = 'granted' AND s.revoked_at IS NULL AND s.caller_id IS NOT NULL
       ORDER BY s.created_at DESC`,
    )
    .all(externalCustomerId) as { selection_id: string; authority_reasons: string | null }[];
  return rows.flatMap(({ authority_reasons, ...r }) => {
    const selection = selections.get(r.selection_id);
    const usability = selection && selectionUsability(selection, options);
    // Notes from validate-authority, e.g. destination_is_mobile (warn mode).
    const reasons = JSON.parse(authority_reasons ?? '[]') as string[];
    return usability?.usable ? [{ ...r, reasons, expires_at: usability.expiresAt }] : [];
  });
}

// --- Audit -------------------------------------------------------------------------

export function recentSelections(limit: number) {
  return db()
    .prepare(
      `SELECT selection_id, external_customer_id, type, destination, outcome, caller_id, lease_id, reason, authority, created_at,
              revoked_at, revoked_reason, purpose
       FROM caller_id_selections ORDER BY created_at DESC LIMIT ?`,
    )
    .all(limit)
    .map((r) => {
      const row = r as Record<string, string | null>;
      return { ...row, authority: JSON.parse(row.authority ?? '{}') as unknown };
    });
}

export function recentCallAttempts(limit: number) {
  return db()
    .prepare(
      `SELECT attempt_id, selection_id, external_customer_id, caller_id, destination, outcome, reason, call_sid, call_status, created_at, updated_at
       FROM outbound_call_attempts ORDER BY created_at DESC LIMIT ?`,
    )
    .all(limit);
}

export function activeLeases() {
  return db()
    .prepare(
      `SELECT lease_id, pool_number, external_customer_id, business_number, purpose, leased_at, expires_at, last_call_at, context
       FROM leases WHERE status = 'active' AND expires_at > ? ORDER BY expires_at ASC`,
    )
    .all(new Date().toISOString())
    .map((r) => {
      const row = r as Record<string, string | null>;
      return { ...row, context: JSON.parse(row.context ?? '{}') as unknown };
    });
}
