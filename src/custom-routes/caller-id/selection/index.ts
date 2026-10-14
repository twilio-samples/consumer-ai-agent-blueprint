/**
 * POST /caller-id/selection - give the AI agent a caller ID to use
 * for a call it's about to place on behalf of an external customer.
 *
 *   {
 *     "type": "business-with-proxy",          // on-behalf-of | business-with-proxy | business-one-way | unique
 *     "externalCustomerId": "cust_123",
 *     "destination": "+13125550123",          // number the agent will call
 *     "target": "business",                   // business (default) | primary-user
 *     "leaseTtlSeconds": 7200,                // REQUIRED for business-with-proxy
 *     "purpose": "christmas light quote"      // optional, stored on the lease for callbacks
 *   }
 *
 * Every request (granted or denied) is written to `caller_id_selections` and
 * gets a `selectionId` for the audit trail. Flow:
 *   validate-authority -> scenario selector -> audit record -> response
 *
 * The caller then places the call with /functions/place-outbound-call using
 * `from: callerId` (unchanged for now - see docs/todo.md).
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { selections } from '../../../db/caller-id-inventory.js';
import { createChildLogger } from '../../../logger/index.js';
import type { CustomRouteModule, RouteContext } from '../../types.js';
import { selectDedicated, selectLeased, selectOneWay, type SelectorResult } from './.utils/selectors.js';
import { CALLER_ID_TARGETS, CALLER_ID_TYPES } from '../.utils/types.js';
import { validateAuthority } from './.utils/validate-authority.js';

const log = createChildLogger('caller-id-selection');

export const CALLER_ID_SELECTION_PATH = '/caller-id/selection';

const E164 = /^\+[1-9]\d{6,14}$/;

const requestSchema = z
  .object({
    type: z.enum(CALLER_ID_TYPES),
    externalCustomerId: z.string().trim().min(1).max(128),
    destination: z.string().trim().regex(E164, 'destination must be E.164'),
    target: z.enum(CALLER_ID_TARGETS).default('business'),
    leaseTtlSeconds: z.number().int().positive().optional(),
    purpose: z.string().trim().max(500).optional(),
  })
  .strict();

function registerRoute(app: FastifyInstance, { config }: RouteContext): void {
  const { maxLeaseTtlSeconds } = config.callerId;

  app.post(
    CALLER_ID_SELECTION_PATH,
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
      const input = parsed.data;
      const { type, externalCustomerId, destination, target } = input;

      // Scenario-specific input rules (before touching inventory).
      if (type === 'business-with-proxy') {
        if (!input.leaseTtlSeconds) {
          return reply.code(400).send({ status: 'failed', error: 'leaseTtlSeconds is required for business-with-proxy' });
        }
        if (input.leaseTtlSeconds > maxLeaseTtlSeconds) {
          return reply
            .code(400)
            .send({ status: 'failed', error: `leaseTtlSeconds exceeds maximum of ${maxLeaseTtlSeconds}` });
        }
      }

      log.info({ type, externalCustomerId, destination, target }, 'Caller ID selection requested');
      const audit = { externalCustomerId, type, target, destination };

      // 1. Authority - runs for every scenario.
      const authority = await validateAuthority({ type, target, externalCustomerId, destination });
      if (!authority.allowed) {
        const record = selections.record({
          ...audit,
          outcome: 'denied',
          callerId: null,
          leaseId: null,
          authority: { ...authority },
          reason: authority.reasons.join(',') || 'denied',
        });
        return reply.code(403).send({ status: 'denied', selectionId: record.selectionId, reasons: authority.reasons });
      }

      // 2. Scenario selector.
      let result: SelectorResult;
      try {
        switch (type) {
          case 'on-behalf-of':
            // Scenario 1 (Verified Caller ID) is out of scope for this build.
            result = { ok: false, status: 501, reason: 'on_behalf_of_not_implemented' };
            break;
          case 'business-with-proxy':
            result = selectLeased({
              externalCustomerId,
              destination,
              target,
              leaseTtlSeconds: input.leaseTtlSeconds!,
              purpose: input.purpose,
            });
            break;
          case 'business-one-way':
            result = selectOneWay({ destination });
            break;
          case 'unique':
            result = selectDedicated({ externalCustomerId });
            break;
        }
      } catch (err) {
        log.error({ err, type, externalCustomerId }, 'Caller ID selector failed');
        const record = selections.record({
          ...audit,
          outcome: 'error',
          callerId: null,
          leaseId: null,
          authority: { ...authority },
          reason: 'selector_error',
        });
        return reply.code(500).send({ status: 'failed', selectionId: record.selectionId, error: 'selector_error' });
      }

      // 3. Audit + respond.
      if (!result.ok) {
        const record = selections.record({
          ...audit,
          outcome: 'error',
          callerId: null,
          leaseId: null,
          authority: { ...authority },
          reason: result.reason,
        });
        return reply.code(result.status).send({ status: 'failed', selectionId: record.selectionId, error: result.reason });
      }

      const record = selections.record({
        ...audit,
        outcome: 'granted',
        callerId: result.callerId,
        leaseId: result.leaseId ?? null,
        authority: { ...authority },
        reason: null,
      });
      log.info(
        { selectionId: record.selectionId, type, callerId: result.callerId, leaseId: result.leaseId },
        'Caller ID granted',
      );
      return reply.code(201).send({
        status: 'granted',
        selectionId: record.selectionId,
        type,
        callerId: result.callerId,
        callbackNumber: result.callbackNumber,
        ...(result.leaseId && { leaseId: result.leaseId, expiresAt: result.expiresAt }),
        authority: { reasons: authority.reasons },
        ...(result.details && { details: result.details }),
      });
    },
  );
}

export const callerIdSelectionRoutes: CustomRouteModule = {
  name: 'caller-id-selection',
  register(app, ctx) {
    registerRoute(app, ctx);
  },
};

export { setAuthorityPolicy, allow, deny, type AuthorityPolicy } from './.utils/validate-authority.js';
export { setOneWayStrategy, type OneWayStrategy } from './.utils/selectors.js';
