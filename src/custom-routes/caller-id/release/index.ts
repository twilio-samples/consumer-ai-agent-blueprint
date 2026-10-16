/**
 * POST /caller-id/release - release number(s) held for an external customer.
 *
 *   { "externalCustomerId": "cust_123" }                                  everything they hold
 *   { "externalCustomerId": "cust_123", "type": "business-with-proxy" }   only their leases
 *   { "externalCustomerId": "cust_123", "businessNumber": "+1312..." }    one business's lease
 *   { "externalCustomerId": "cust_123", "leaseId": "LS..." }              one lease
 *   { "externalCustomerId": "cust_123", "type": "unique" }                only their dedicated number
 *   { "externalCustomerId": "cust_123", "type": "on-behalf-of" }          only their verified caller ID
 *
 * The release logic (and what it means per scenario) lives in
 * `../.utils/release-numbers.ts`, shared with user deletion. Still-usable
 * selections in the same scope are revoked too (`revokedSelections`). Releasing nothing
 * is not an error: the response just has an empty `released` list.
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { createChildLogger } from '../../../logger/index.js';
import type { CustomRouteModule, RouteContext } from '../../types.js';
import { CALLER_ID_PATHS } from '../.utils/paths.js';
import { RELEASABLE_TYPES, releaseAndRevoke } from '../.utils/release-numbers.js';

const log = createChildLogger('caller-id-release');

export const CALLER_ID_RELEASE_PATH = CALLER_ID_PATHS.release;

const E164 = /^\+[1-9]\d{6,14}$/;

const requestSchema = z
  .object({
    externalCustomerId: z.string().trim().min(1).max(128),
    type: z.enum(RELEASABLE_TYPES).optional(),
    businessNumber: z.string().trim().regex(E164, 'businessNumber must be E.164').optional(),
    leaseId: z.string().trim().regex(/^LS[0-9a-f]{32}$/i, 'leaseId must be LS...').optional(),
    reason: z.string().trim().max(200).optional(),
  })
  .strict()
  // Lease filters only make sense for leases.
  .refine((b) => !(b.type && b.type !== 'business-with-proxy' && (b.businessNumber || b.leaseId)), {
    message: 'businessNumber / leaseId only apply to business-with-proxy',
  });

function registerRoute(app: FastifyInstance, { twilioClient }: RouteContext): void {
  app.post(
    CALLER_ID_RELEASE_PATH,
    { config: { requireApiKey: true } },
    async (request: FastifyRequest<{ Body: unknown }>, reply) => {
      const parsed = requestSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({
          status: 'failed',
          error: 'invalid_request',
          issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
        });
      }
      const { externalCustomerId, ...filter } = parsed.data;
      log.info({ externalCustomerId, ...filter }, 'Caller ID release requested');

      try {
        const { released, revokedSelections } = await releaseAndRevoke(twilioClient, externalCustomerId, filter);
        log.info(
          {
            externalCustomerId,
            count: released.length,
            numbers: released.map((r) => r.phoneNumber),
            revokedSelections: revokedSelections.length,
          },
          released.length || revokedSelections.length ? 'Caller IDs released' : 'Nothing to release',
        );
        return reply.code(200).send({ status: 'released', externalCustomerId, released, revokedSelections });
      } catch (err) {
        log.error({ err, externalCustomerId }, 'Caller ID release failed');
        return reply.code(500).send({ status: 'failed', error: 'release_failed' });
      }
    },
  );
}

export const callerIdReleaseRoutes: CustomRouteModule = {
  name: 'caller-id-release',
  register(app, ctx) {
    registerRoute(app, ctx);
  },
};
