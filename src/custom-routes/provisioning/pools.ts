/**
 * GET /provisioning/pools - both caller-ID pools, every active number with
 * whether it's in use (and why). Numbers in use can't be deactivated.
 *
 *   { "leased": [ { phoneNumber, areaCode, createdAt, activeLeases, inUse: [] }, ... ],
 *     "oneWay": [ { phoneNumber, areaCode, createdAt, useCount, lastUsedAt, inUse: ["on a call"] }, ... ] }
 */
import type { FastifyInstance } from 'fastify';
import type { RouteContext } from '../types.js';
import { PROVISIONING_PATHS } from './.utils/paths.js';
import { listPool } from './.utils/pool-usage.js';

export function registerPoolsRoute(app: FastifyInstance, { config }: RouteContext): void {
  app.get(PROVISIONING_PATHS.pools, { config: { requireApiKey: true } }, async () => {
    const maxAge = config.callerId.selectionMaxAgeSeconds;
    return { leased: listPool('leased', maxAge), oneWay: listPool('one-way', maxAge) };
  });
}
