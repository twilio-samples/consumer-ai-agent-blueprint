/**
 * POST /functions/place-outbound-call - place an outbound call that, once
 * answered, follows exactly the same path as an inbound call.
 *
 *   curl -X POST https://<domain>/functions/place-outbound-call \
 *     -H "Authorization: Bearer $FUNCTIONS_API_KEY" \
 *     -H 'content-type: application/json' \
 *     -d '{"to":"+15551234567","params":{"welcomeGreeting":"Hi Sam","campaign":"renewal"}}'
 *
 * Flow:
 *   calls.create(url = /twiml?<params>, machineDetection?)  ->  { callSid }
 *   customer answers -> POST /twiml (Direction=outbound-api, AnsweredBy=...)
 *     machine -> answering-machine handler (no-op hangup by default)
 *     human / unknown / AMD off -> conference + AI participant, same as inbound
 *   call progress -> POST /functions/place-outbound-call/status (busy, no-answer, ...)
 *
 * This route is called by YOU, not Twilio, so it's protected by
 * `requireApiKey` rather than Twilio signature validation. The status
 * callback IS a Twilio webhook and uses `twilioWebhook`.
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { createChildLogger } from '../../../logger/index.js';
import { publicUrl, type TwilioForm } from '../../common/.utils/twiml.js';
import { extractCallParams } from '../../conference/.utils/call-params.js';
import { CONFERENCE_PATHS } from '../../conference/.utils/paths.js';
import type { CustomRouteModule, RouteContext } from '../../types.js';

const log = createChildLogger('place-outbound-call');

export const PLACE_OUTBOUND_CALL_PATHS = {
  placeCall: '/functions/place-outbound-call',
  status: '/functions/place-outbound-call/status',
} as const;

const E164 = /^\+[1-9]\d{6,14}$/;

interface PlaceOutboundCallBody {
  /** Customer number, E.164. */
  to: string;
  /** Caller ID. Defaults to TWILIO_PHONE_NUMBER. */
  from?: string;
  /** Passed to /twiml as query params, same as inbound (e.g. welcomeGreeting). */
  params?: Record<string, string | number | boolean>;
}

/** Terminal call statuses that mean the customer never reached the conference. */
const NOT_CONNECTED_STATUSES = new Set(['busy', 'no-answer', 'failed', 'canceled']);

function registerPlaceCallRoute(app: FastifyInstance, { config, twilioClient }: RouteContext): void {
  app.post(
    PLACE_OUTBOUND_CALL_PATHS.placeCall,
    { config: { requireApiKey: true } },
    async (request: FastifyRequest<{ Body: Partial<PlaceOutboundCallBody> }>, reply) => {
      const { to, from = config.phoneNumber, params: rawParams = {} } = request.body ?? {};

      if (!to || !E164.test(to)) {
        return reply.code(400).send({ error: '`to` must be an E.164 phone number, e.g. +15551234567' });
      }
      if (!E164.test(from)) {
        return reply.code(400).send({ error: '`from` must be an E.164 phone number' });
      }
      if (typeof rawParams !== 'object' || Array.isArray(rawParams)) {
        return reply.code(400).send({ error: '`params` must be an object of string values' });
      }

      // Same normalisation as inbound query params (drops reserved names).
      const params = extractCallParams(rawParams);
      const query = new URLSearchParams(params).toString();
      const answerUrl = publicUrl(config, `${CONFERENCE_PATHS.callerTwiml}${query ? `?${query}` : ''}`);
      const { outboundAmd } = config;

      log.info(
        { to, from, paramKeys: Object.keys(params), amd: outboundAmd.enabled ? outboundAmd.mode : 'off' },
        'Placing outbound call',
      );

      try {
        const call = await twilioClient.calls.create({
          to,
          from,
          url: answerUrl,
          method: 'POST',
          statusCallback: publicUrl(config, PLACE_OUTBOUND_CALL_PATHS.status),
          statusCallbackMethod: 'POST',
          statusCallbackEvent: ['initiated', 'ringing', 'answered', 'completed'],
          // Synchronous AMD: Twilio waits for detection before requesting
          // `url`, and includes `AnsweredBy` in that request.
          ...(outboundAmd.enabled && {
            machineDetection: outboundAmd.mode,
            machineDetectionTimeout: outboundAmd.timeoutSeconds,
          }),
        });

        log.info({ callSid: call.sid, to, status: call.status }, 'Outbound call created');
        return reply.code(201).send({ callSid: call.sid, status: call.status });
      } catch (err) {
        log.error({ err, to }, 'Failed to create outbound call');
        const status = (err as { status?: number }).status;
        return reply.code(status && status >= 400 && status < 500 ? 400 : 502).send({
          error: 'Failed to place call',
          message: err instanceof Error ? err.message : String(err),
        });
      }
    },
  );
}

/**
 * Call progress for outbound calls. `busy` / `no-answer` / `failed` /
 * `canceled` mean the customer never answered, so /twiml was never called and
 * there's no call context to clean up - this is purely for visibility (and the
 * natural place to add retries / CRM updates later).
 */
function registerStatusRoute(app: FastifyInstance): void {
  app.post(
    PLACE_OUTBOUND_CALL_PATHS.status,
    { config: { twilioWebhook: true } },
    async (request: FastifyRequest<{ Body: TwilioForm }>, reply) => {
      const body = request.body ?? {};
      const fields = {
        callSid: body.CallSid,
        callStatus: body.CallStatus,
        answeredBy: body.AnsweredBy,
        duration: body.CallDuration,
        sipResponseCode: body.SipResponseCode,
      };

      if (body.CallStatus && NOT_CONNECTED_STATUSES.has(body.CallStatus)) {
        log.warn(fields, 'Outbound call did not connect');
      } else {
        log.info(fields, 'Outbound call status');
      }

      return reply.code(200).send('OK');
    },
  );
}

export const placeOutboundCallRoutes: CustomRouteModule = {
  name: 'place-outbound-call',
  register(app, ctx) {
    registerPlaceCallRoute(app, ctx);
    registerStatusRoute(app);
  },
};
