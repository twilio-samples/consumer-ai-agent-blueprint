/**
 * DELETE /onboarding/users/:externalCustomerId - remove an onboarded user.
 *
 * Releases every number they hold FIRST (leases, dedicated number, verified
 * caller ID - see caller-id/.utils/release-numbers.ts), so a deleted user can't
 * keep paying for or presenting numbers. The release is audited as usual;
 * past selections and call attempts stay in the audit trail.
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { onboardingUsers } from '../../db/onboarding-users.js';
import { createChildLogger } from '../../logger/index.js';
import { releaseAndRevoke } from '../caller-id/.utils/release-numbers.js';
import type { RouteContext } from '../types.js';
import { ONBOARDING_PATHS } from './.utils/paths.js';
import { externalCustomerIdSchema } from './.utils/validation.js';

const log = createChildLogger('onboarding-delete-user');

export function registerDeleteUserRoute(app: FastifyInstance, { twilioClient }: RouteContext): void {
  app.delete(
    ONBOARDING_PATHS.deleteUser,
    { config: { requireApiKey: true } },
    async (request: FastifyRequest<{ Params: { externalCustomerId: string } }>, reply) => {
      const id = externalCustomerIdSchema.safeParse(request.params.externalCustomerId);
      if (!id.success) return reply.code(400).send({ status: 'failed', error: 'invalid_external_customer_id' });
      const externalCustomerId = id.data;

      if (!onboardingUsers.get(externalCustomerId)) {
        return reply.code(404).send({ status: 'failed', error: 'unknown_customer' });
      }

      let released, revokedSelections;
      try {
        // Releases their numbers AND revokes every selection they could still call on.
        ({ released, revokedSelections } = await releaseAndRevoke(twilioClient, externalCustomerId, { reason: 'user_deleted' }));
      } catch (err) {
        // Don't delete the user if their numbers couldn't be released - retry instead.
        log.error({ err, externalCustomerId }, 'Release before delete failed; user kept');
        return reply.code(500).send({ status: 'failed', error: 'release_failed' });
      }

      onboardingUsers.delete(externalCustomerId);
      log.info({ externalCustomerId, released: released.length, revokedSelections: revokedSelections.length }, 'Onboarded user deleted');
      return reply.code(200).send({ status: 'deleted', externalCustomerId, released, revokedSelections });
    },
  );
}
