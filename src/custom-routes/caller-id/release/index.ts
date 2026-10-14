/**
 * POST /caller-id/release - release number(s) held for an external customer.
 *
 *   { "externalCustomerId": "cust_123" }                                  everything they hold
 *   { "externalCustomerId": "cust_123", "type": "business-with-proxy" }   only their leases
 *   { "externalCustomerId": "cust_123", "businessNumber": "+1312..." }    one business's lease
 *   { "externalCustomerId": "cust_123", "leaseId": "LS..." }              one lease
 *   { "externalCustomerId": "cust_123", "type": "unique" }                only their dedicated number
 *
 * What "release" means per scenario:
 *   business-with-proxy - active leases -> `released`; callbacks stop routing
 *                         immediately and the number is free for that business again
 *   unique              - dedicated number -> back to the `reserved` pool,
 *                         unassigned; inbound calls to it stop reaching this agent
 *   business-one-way    - nothing to release (numbers are never held)
 *   on-behalf-of        - not implemented (no verified caller IDs exist yet)
 *
 * Every released number is written to the audit trail (`caller_id_selections`,
 * outcome `released`) with a `releaseId` per row. Releasing nothing is not an
 * error: the response just has an empty `released` list.
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { dedicatedNumbers, leasedPool, selections } from '../../../db/caller-id-inventory.js';
import { createChildLogger } from '../../../logger/index.js';
import type { CustomRouteModule } from '../../types.js';

const log = createChildLogger('caller-id-release');

export const CALLER_ID_RELEASE_PATH = '/caller-id/release';

const E164 = /^\+[1-9]\d{6,14}$/;

/** Scenarios that can hold a number for a customer. */
const RELEASABLE_TYPES = ['business-with-proxy', 'unique'] as const;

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
  .refine((b) => !(b.type === 'unique' && (b.businessNumber || b.leaseId)), {
    message: 'businessNumber / leaseId only apply to business-with-proxy',
  });

interface ReleasedItem {
  releaseId: string;
  type: (typeof RELEASABLE_TYPES)[number];
  phoneNumber: string;
  leaseId?: string;
  businessNumber?: string;
}

function registerRoute(app: FastifyInstance): void {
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
      const { externalCustomerId, type, businessNumber, leaseId, reason } = parsed.data;
      // A lease filter implies the proxy scenario only.
      const scope = type ?? (businessNumber || leaseId ? 'business-with-proxy' : undefined);

      log.info({ externalCustomerId, scope: scope ?? 'all', businessNumber, leaseId }, 'Caller ID release requested');
      const released: ReleasedItem[] = [];

      try {
        if (!scope || scope === 'business-with-proxy') {
          for (const lease of leasedPool.releaseForCustomer(externalCustomerId, { businessNumber, leaseId })) {
            const record = selections.record({
              externalCustomerId,
              type: 'business-with-proxy',
              target: 'business',
              destination: lease.businessNumber,
              outcome: 'released',
              callerId: lease.poolNumber,
              leaseId: lease.leaseId,
              authority: {},
              reason: reason ?? 'released_by_request',
            });
            released.push({
              releaseId: record.selectionId,
              type: 'business-with-proxy',
              phoneNumber: lease.poolNumber,
              leaseId: lease.leaseId,
              businessNumber: lease.businessNumber,
            });
          }
        }

        if (!scope || scope === 'unique') {
          const phoneNumber = dedicatedNumbers.release(externalCustomerId);
          if (phoneNumber) {
            const record = selections.record({
              externalCustomerId,
              type: 'unique',
              target: 'business',
              destination: phoneNumber,
              outcome: 'released',
              callerId: phoneNumber,
              leaseId: null,
              authority: {},
              reason: reason ?? 'released_by_request',
            });
            released.push({ releaseId: record.selectionId, type: 'unique', phoneNumber });
          }
        }
      } catch (err) {
        log.error({ err, externalCustomerId }, 'Caller ID release failed');
        return reply.code(500).send({ status: 'failed', error: 'release_failed' });
      }

      log.info(
        { externalCustomerId, count: released.length, numbers: released.map((r) => r.phoneNumber) },
        released.length ? 'Caller IDs released' : 'Nothing to release',
      );
      return reply.code(200).send({ status: 'released', externalCustomerId, released });
    },
  );
}

export const callerIdReleaseRoutes: CustomRouteModule = {
  name: 'caller-id-release',
  register(app) {
    registerRoute(app);
  },
};
