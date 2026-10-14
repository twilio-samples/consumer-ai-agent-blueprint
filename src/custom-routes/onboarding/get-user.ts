/**
 * GET /onboarding/users/:externalCustomerId - read the stored outcome.
 * Returns the record as-is; `expired` is derived from expires_at for convenience.
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { onboardingUsers } from '../../db/onboarding-users.js';
import type { RouteContext } from '../types.js';
import { ONBOARDING_PATHS } from './.utils/paths.js';
import { toResponse } from './.utils/serialize.js';
import { externalCustomerIdSchema } from './.utils/validation.js';

export function registerGetUserRoute(app: FastifyInstance, _ctx: RouteContext): void {
  app.get(
    ONBOARDING_PATHS.getUser,
    { config: { requireApiKey: true } },
    async (request: FastifyRequest<{ Params: { externalCustomerId: string } }>, reply) => {
      const id = externalCustomerIdSchema.safeParse(request.params.externalCustomerId);
      if (!id.success) {
        return reply.code(400).send({ status: 'failed', error: 'invalid_external_customer_id' });
      }
      const user = onboardingUsers.get(id.data);
      if (!user) {
        return reply.code(404).send({ status: 'failed', error: 'unknown_customer' });
      }
      return reply.send({ user: { ...toResponse(user), expired: new Date(user.expiresAt) <= new Date() } });
    },
  );
}
