/**
 * GET /dashboard/api/stats - numbers for the summary tiles.
 */
import type { FastifyInstance } from 'fastify';
import { events } from '../../db/events.js';
import type { RouteContext } from '../types.js';
import { DASHBOARD_PATHS } from './.utils/paths.js';
import { peakConcurrentLeases } from './.utils/peak-leases.js';
import {
  callCounts24h,
  dedicatedCounts,
  leasedPoolCounts,
  oneWayPoolCounts,
  userCounts,
  verifiedCallerIdCounts,
} from './.utils/queries.js';

export function registerStatsRoute(app: FastifyInstance, _ctx: RouteContext): void {
  app.get(DASHBOARD_PATHS.stats, { config: { requireApiKey: true } }, async () => ({
    generatedAt: new Date().toISOString(),
    users: userCounts(),
    leasedPool: leasedPoolCounts(),
    oneWayPool: oneWayPoolCounts(),
    dedicated: dedicatedCounts(),
    verifiedCallerIds: verifiedCallerIdCounts(),
    calls24h: callCounts24h(),
    activeCalls: events.activeCalls().length,
    peakLeases24h: peakConcurrentLeases(24),
  }));
}
