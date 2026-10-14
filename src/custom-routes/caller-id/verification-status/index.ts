/**
 * POST /caller-id/verification-status - Twilio's StatusCallback for an
 * on-behalf-of caller ID verification call (scenario 1).
 *
 * Twilio posts VerificationStatus=success|failed (+ OutgoingCallerIdSid on
 * success) once the customer has answered the verification call and entered
 * the code - or failed to. Signature validated like every Twilio webhook.
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { createChildLogger } from '../../../logger/index.js';
import type { TwilioForm } from '../../common/.utils/twiml.js';
import type { CustomRouteModule, RouteContext } from '../../types.js';
import { CALLER_ID_PATHS } from '../.utils/paths.js';
import { handleValidationCallback } from '../.utils/verified-caller-id.js';

const log = createChildLogger('caller-id-verification-status');

function registerRoute(app: FastifyInstance, { config }: RouteContext): void {
  app.post(
    CALLER_ID_PATHS.verificationStatus,
    { config: { twilioWebhook: true } },
    async (request: FastifyRequest<{ Body: TwilioForm }>, reply) => {
      const body = request.body ?? {};
      log.info({ callSid: body.CallSid, verificationStatus: body.VerificationStatus }, 'Caller ID verification callback');
      handleValidationCallback(body, config.callerId.verifiedCallerIdTtlDays);
      return reply.code(200).send('OK');
    },
  );
}

export const callerIdVerificationStatusRoutes: CustomRouteModule = {
  name: 'caller-id-verification-status',
  register(app, ctx) {
    registerRoute(app, ctx);
  },
};
