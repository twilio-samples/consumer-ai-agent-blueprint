/**
 * GET /dashboard/api/users - onboarded users, each with what they currently
 * hold (leases, dedicated number, verified caller ID) and their still-usable
 * caller-ID selections, for the expandable rows.
 */
import type { FastifyInstance } from 'fastify';
import { onboardingUsers } from '../../db/onboarding-users.js';
import { toResponse } from '../onboarding/.utils/serialize.js';
import type { RouteContext } from '../types.js';
import { DASHBOARD_PATHS } from './.utils/paths.js';
import { activeHoldingsFor, activeSelectionsFor } from './.utils/queries.js';

export function registerUsersRoute(app: FastifyInstance, { config }: RouteContext): void {
  app.get(DASHBOARD_PATHS.users, { config: { requireApiKey: true } }, async () => {
    const now = new Date();
    return {
      users: onboardingUsers.list().map((user) => ({
        ...toResponse(user),
        expired: new Date(user.expiresAt) <= now,
        holdings: activeHoldingsFor(user.externalCustomerId),
        activeSelections: activeSelectionsFor(user.externalCustomerId, {
          maxAgeSeconds: config.callerId.selectionMaxAgeSeconds,
          onBehalfOfVerification: config.callerId.onBehalfOfVerification,
        }),
      })),
    };
  });
}
