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
 *     "purpose": "christmas light quote",     // optional, any scenario: what the call is for
 *     "outboundGreeting": "Hi, I'm calling…", // optional; "" = silent (AI waits for the business)
 *     "inboundGreeting": "Thanks for calling back…" // optional, scenarios 2 and 4 only
 *   }
 *
 * `purpose` is stored on the selection (agent context, and the "why" in a
 * traceback); scenario 2 also copies it to the lease for callbacks.
 *
 * Greetings are stored on the selection (so a later call can reuse them). The
 * inbound one is also copied to the lease / dedicated number, because a callback
 * is routed by the number dialled, not by the selection. Omitted = TAC's default
 * greeting; "" = silence.
 *
 * Every request (granted or denied) is written to `caller_id_selections` and
 * gets a `selectionId` for the audit trail. Flow:
 *   destination line type -> validate-authority -> scenario selector -> audit record -> response
 *
 * The caller then places the call with /functions/place-outbound-call using
 * `from: callerId` (unchanged for now - see docs/todo.md).
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { dedicatedNumbers, leasedPool, selections } from '../../../db/caller-id-inventory.js';
import { onboardingUsers } from '../../../db/onboarding-users.js';
import { createChildLogger } from '../../../logger/index.js';
import type { CustomRouteModule, RouteContext } from '../../types.js';
import { publicUrl } from '../../common/.utils/twiml.js';
import { CONFERENCE_PATHS } from '../../conference/.utils/paths.js';
import { CALLER_ID_PATHS } from '../.utils/paths.js';
import { selectDedicated, selectLeased, selectOnBehalfOf, selectOneWay, type SelectorResult } from './.utils/selectors.js';
import { CALLER_ID_TARGETS, CALLER_ID_TYPES } from '../.utils/types.js';
import { checkDestinationLineType } from './.utils/destination-line-type.js';
import { validateAuthority } from './.utils/validate-authority.js';

const log = createChildLogger('caller-id-selection');

export const CALLER_ID_SELECTION_PATH = CALLER_ID_PATHS.selection;

const E164 = /^\+[1-9]\d{6,14}$/;

const requestSchema = z
  .object({
    type: z.enum(CALLER_ID_TYPES),
    externalCustomerId: z.string().trim().min(1).max(128),
    destination: z.string().trim().regex(E164, 'destination must be E.164'),
    target: z.enum(CALLER_ID_TARGETS).default('business'),
    leaseTtlSeconds: z.number().int().positive().optional(),
    purpose: z.string().trim().max(500).optional(),
    // Not turned into undefined when empty: "" is a real value (silence), distinct from omitted.
    outboundGreeting: z.string().trim().max(1000).optional(),
    inboundGreeting: z.string().trim().max(1000).optional(),
  })
  .strict();

/** Scenarios where the business can call back and reach this customer's agent. */
const INBOUND_GREETING_TYPES = new Set<string>(['business-with-proxy', 'unique']);

function registerRoute(app: FastifyInstance, { config, twilioClient }: RouteContext): void {
  const { maxLeaseTtlSeconds } = config.callerId;
  const verifiedCallerIdDeps = {
    twilioClient,
    ttlDays: config.callerId.verifiedCallerIdTtlDays,
    statusCallbackUrl: publicUrl(config, CALLER_ID_PATHS.verificationStatus),
  };
  // Scenario 4 numbers are bought on demand and answer on /twiml like the pools.
  const dedicatedNumberDeps = {
    twilioClient,
    voiceUrl: publicUrl(config, CONFERENCE_PATHS.callerTwiml),
    areaCode: config.callerId.dedicatedAreaCode,
  };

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
      if (input.inboundGreeting !== undefined && !INBOUND_GREETING_TYPES.has(type)) {
        return reply
          .code(400)
          .send({ status: 'failed', error: 'inboundGreeting only applies to business-with-proxy and unique' });
      }

      log.info({ type, externalCustomerId, destination, target }, 'Caller ID selection requested');
      // Every audit row records what the call was for, denials included.
      const audit = { externalCustomerId, type, target, destination, purpose: input.purpose || null };

      // 1. Authority - runs for every scenario. Is the destination a mobile (TCPA)? Skip the paid
      // Lookup when the default policy would deny anyway (never onboarded, or onboarding expired).
      const onboarding = onboardingUsers.get(externalCustomerId);
      const deniedAnyway = !onboarding || new Date(onboarding.expiresAt) <= new Date();
      const destinationLineType = deniedAnyway
        ? { mode: config.callerId.destinationLineTypeCheck, source: 'skipped' as const, skipReason: 'not_authorised' as const }
        : await checkDestinationLineType(twilioClient, destination, target, config.callerId.destinationLineTypeCheck);
      const authority = await validateAuthority({ type, target, externalCustomerId, destination, destinationLineType });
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
            result = await selectOnBehalfOf({
              externalCustomerId,
              target,
              verification: config.callerId.onBehalfOfVerification,
              deps: verifiedCallerIdDeps,
            });
            break;
          case 'business-with-proxy':
            result = selectLeased({
              externalCustomerId,
              destination,
              target,
              leaseTtlSeconds: input.leaseTtlSeconds!,
              purpose: input.purpose || undefined,
            });
            break;
          case 'business-one-way':
            result = selectOneWay({ destination });
            break;
          case 'unique':
            result = await selectDedicated({ externalCustomerId, deps: dedicatedNumberDeps });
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
      if (result.ok === 'pending') {
        // Scenario 1: not usable until the customer completes Twilio's
        // verification call. Call /caller-id/selection again afterwards.
        const record = selections.record({
          ...audit,
          outcome: 'pending_verification',
          callerId: null,
          leaseId: null,
          authority: { ...authority },
          reason: null,
        });
        log.info({ selectionId: record.selectionId, externalCustomerId }, 'Caller ID verification pending');
        return reply.code(202).send({
          status: 'pending_verification',
          selectionId: record.selectionId,
          type,
          phoneNumber: result.callerId,
          validationCode: result.validationCode,
          instructions:
            'Twilio will call this number. The customer must answer and enter the validation code on the keypad, ' +
            'then call /caller-id/selection again to get a usable caller ID.',
          ...(result.details && { details: result.details }),
        });
      }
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
        outboundGreeting: input.outboundGreeting ?? null,
        inboundGreeting: input.inboundGreeting ?? null,
      });
      // A callback has no selection of its own: link the lease to this one (consent evidence for tracebacks).
      if (type === 'business-with-proxy' && result.leaseId) leasedPool.setSelection(result.leaseId, record.selectionId);
      // Callbacks find the customer by the number dialled, so the inbound greeting lives there too.
      if (input.inboundGreeting !== undefined) {
        if (type === 'business-with-proxy' && result.leaseId) leasedPool.setInboundGreeting(result.leaseId, input.inboundGreeting);
        if (type === 'unique') dedicatedNumbers.setInboundGreeting(externalCustomerId, input.inboundGreeting);
      }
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
        ...(result.leaseId && { leaseId: result.leaseId }),
        ...(result.expiresAt && { expiresAt: result.expiresAt }),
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
