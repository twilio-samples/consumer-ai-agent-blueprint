/**
 * Peak concurrent leases over a window: "how close to maxing out were we".
 *
 * A lease occupies [leased_at, ended_at ?? expires_at ?? now). Sweep the start
 * and end points in time order, +1 on start and -1 on end, and track the max.
 * Leases that began before the window but were still active inside it count
 * from the window start.
 */
import { getDb } from '../../../db/index.js';

export interface PeakLeases {
  peak: number;
  /** When the peak was first reached (ISO), or null if there were no leases. */
  peakAt: string | null;
  /** Leased pool size, for "peak / capacity". Capacity is per business: see docs. */
  poolSize: number;
}

export function peakConcurrentLeases(windowHours = 24): PeakLeases {
  const db = getDb();
  const now = Date.now();
  const windowStart = now - windowHours * 60 * 60 * 1000;

  const rows = db
    .prepare(
      `SELECT leased_at, COALESCE(ended_at, expires_at) AS ends_at FROM leases
       WHERE COALESCE(ended_at, expires_at) > ?`,
    )
    .all(new Date(windowStart).toISOString()) as { leased_at: string; ends_at: string }[];

  // Ends sort before starts at the same instant, so back-to-back leases don't double count.
  const points: { t: number; delta: 1 | -1 }[] = [];
  for (const r of rows) {
    const start = Math.max(new Date(r.leased_at).getTime(), windowStart);
    const end = Math.min(new Date(r.ends_at).getTime(), now);
    if (end <= start) continue;
    points.push({ t: start, delta: 1 }, { t: end, delta: -1 });
  }
  points.sort((a, b) => a.t - b.t || a.delta - b.delta);

  let current = 0;
  let peak = 0;
  let peakAt: number | null = null;
  for (const p of points) {
    current += p.delta;
    if (current > peak) {
      peak = current;
      peakAt = p.t;
    }
  }

  const poolSize = (db.prepare(`SELECT COUNT(*) AS n FROM leased_pool_numbers WHERE status = 'active'`).get() as { n: number }).n;
  return { peak, peakAt: peakAt ? new Date(peakAt).toISOString() : null, poolSize };
}
