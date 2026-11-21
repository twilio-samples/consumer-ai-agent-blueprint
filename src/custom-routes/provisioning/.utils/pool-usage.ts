/**
 * Which pool numbers are in use, and why. A number in use can't be deactivated.
 *
 *   leased  - it has an active lease (callbacks from that business route by it)
 *   one-way - it's on a call in progress, or a granted, unrevoked selection that
 *             can still place calls points at it (the AI would dial from a number that's gone)
 */
import { getDb } from '../../../db/index.js';
import type { PoolName } from '../../../db/caller-id-inventory.js';

export interface PoolNumberView {
  phoneNumber: string;
  areaCode: string | null;
  createdAt: string;
  /** Empty when the number is free to deactivate. */
  inUse: string[];
  /** One-way only. */
  useCount?: number;
  lastUsedAt?: string | null;
  /** Leased only: live leases on this number. */
  activeLeases?: number;
}

const db = () => getDb();

/** Numbers on a call right now: our side of every call that hasn't ended (4h window, like the dashboard). */
function numbersOnActiveCalls(): Set<string> {
  const since = new Date(Date.now() - 4 * 60 * 60 * 1000).toISOString();
  const rows = db()
    .prepare(
      `SELECT r.from_number, r.to_number FROM events r
       WHERE r.type = 'call.received' AND r.occurred_at >= ?
         AND NOT EXISTS (
           SELECT 1 FROM events e WHERE e.conference_name = r.conference_name
             AND e.type IN ('conference.ended', 'call.static_message', 'call.answering_machine')
         )`,
    )
    .all(since) as { from_number: string | null; to_number: string | null }[];
  return new Set(rows.flatMap((r) => [r.from_number, r.to_number]).filter((n): n is string => !!n));
}

export function listPool(pool: PoolName, selectionMaxAgeSeconds: number): PoolNumberView[] {
  const onCall = numbersOnActiveCalls();

  if (pool === 'leased') {
    const now = new Date().toISOString();
    const rows = db()
      .prepare(
        `SELECT n.phone_number, n.area_code, n.created_at,
                (SELECT COUNT(*) FROM leases l
                  WHERE l.pool_number = n.phone_number AND l.status = 'active' AND l.expires_at > ?) AS active_leases
         FROM leased_pool_numbers n WHERE n.status = 'active' ORDER BY n.phone_number`,
      )
      .all(now) as { phone_number: string; area_code: string | null; created_at: string; active_leases: number }[];
    return rows.map((r) => ({
      phoneNumber: r.phone_number,
      areaCode: r.area_code,
      createdAt: r.created_at,
      activeLeases: r.active_leases,
      inUse: [
        ...(r.active_leases ? [`${r.active_leases} active ${r.active_leases === 1 ? 'lease' : 'leases'}`] : []),
        ...(onCall.has(r.phone_number) ? ['on a call'] : []),
      ],
    }));
  }

  const since = new Date(Date.now() - selectionMaxAgeSeconds * 1000).toISOString();
  const rows = db()
    .prepare(
      `SELECT n.phone_number, n.area_code, n.created_at, n.use_count, n.last_used_at,
              (SELECT COUNT(*) FROM caller_id_selections s
                WHERE s.caller_id = n.phone_number AND s.type = 'business-one-way'
                  AND s.outcome = 'granted' AND s.revoked_at IS NULL AND s.created_at >= ?
                  -- place-outbound-call refuses selections for deleted or expired users too
                  AND EXISTS (SELECT 1 FROM onboarding_users u WHERE u.external_customer_id = s.external_customer_id AND u.expires_at > ?)
              ) AS live_selections
       FROM one_way_pool_numbers n WHERE n.status = 'active' ORDER BY n.phone_number`,
    )
    .all(since, new Date().toISOString()) as {
    phone_number: string;
    area_code: string | null;
    created_at: string;
    use_count: number;
    last_used_at: string | null;
    live_selections: number;
  }[];
  return rows.map((r) => ({
    phoneNumber: r.phone_number,
    areaCode: r.area_code,
    createdAt: r.created_at,
    useCount: r.use_count,
    lastUsedAt: r.last_used_at,
    inUse: [
      ...(onCall.has(r.phone_number) ? ['on a call'] : []),
      ...(r.live_selections ? [`${r.live_selections} usable ${r.live_selections === 1 ? 'selection' : 'selections'}`] : []),
    ],
  }));
}

/** Why one number is in use (empty = free). */
export function inUseReasons(pool: PoolName, phoneNumber: string, selectionMaxAgeSeconds: number): string[] | undefined {
  return listPool(pool, selectionMaxAgeSeconds).find((n) => n.phoneNumber === phoneNumber)?.inUse;
}
