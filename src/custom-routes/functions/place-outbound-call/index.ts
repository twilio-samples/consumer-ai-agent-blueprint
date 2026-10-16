/**
 * POST /functions/place-outbound-call - place an outbound call that, once
 * answered, follows exactly the same path as an inbound call.
 *
 * Every call must be tethered to a caller-ID selection:
 *
 *   curl -X POST https://<domain>/functions/place-outbound-call \
 *     -H "Authorization: Bearer $FUNCTIONS_API_KEY" \
 *     -H 'content-type: application/json' \
 *     -d '{"selectionId":"CS...","to":"+15551234567","params":{"welcomeGreeting":"Hi Sam"}}'
 *
 * Flow:
 *   1. validate the selection (granted, same destination, fresh, lease active)
 *      -> rejected attempts are audited too
 *   2. calls.create(from = selection.callerId, url = /twiml?selectionId=...&<params>)
 *   3. audit the attempt (outbound_call_attempts) with the CallSid
 *   customer answers -> POST /twiml (Direction=outbound-api, AnsweredBy=...)
 *     machine -> answering-machine handler (no-op hangup by default)
 *     human / unknown / AMD off -> conference + AI participant, bound to the customer
 *   call progress -> POST /functions/place-outbound-call/status -> attempt.call_status
 *
 * `from` is NOT accepted: the caller ID always comes from the selection.
 * This route is called by YOU (requireApiKey); the status callback is a
 * Twilio webhook (twilioWebhook).
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { callAttempts, leasedPool, selections, verifiedCallerIds } from '../../../db/caller-id-inventory.js';
import { recordEvent } from '../../../db/events.js';
import { onboardingUsers } from '../../../db/onboarding-users.js';
import { createChildLogger } from '../../../logger/index.js';
import { publicUrl, type TwilioForm } from '../../common/.utils/twiml.js';
import { extractCallParams } from '../../conference/.utils/call-params.js';
import { SELECTION_ID_PARAM } from '../../conference/.utils/number-routing.js';
import { CONFERENCE_PATHS } from '../../conference/.utils/paths.js';
import type { CustomRouteModule, RouteContext } from '../../types.js';

const log = createChildLogger('place-outbound-call');

export const PLACE_OUTBOUND_CALL_PATHS = {
  placeCall: '/functions/place-outbound-call',
  status: '/functions/place-outbound-call/status',
} as const;

const E164 = /^\+[1-9]\d{6,14}$/;

const bodySchema = z
  .object({
    /** From POST /caller-id/selection. Required. */
    selectionId: z.string().trim().regex(/^CS[0-9a-f]{32}$/i, 'selectionId must be CS...'),
    /** Must equal the selection's destination. */
    to: z.string().trim().regex(E164, 'to must be E.164, e.g. +15551234567'),
    /** Passed to /twiml as query params, same as inbound (e.g. welcomeGreeting). */
    params: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).default({}),
  })
  .strict();

/** Terminal call statuses that mean the customer never reached the conference. */
const NOT_CONNECTED_STATUSES = new Set(['busy', 'no-answer', 'failed', 'canceled']);

type SelectionCheck =
  | { ok: true; callerId: string; externalCustomerId: string }
  | { ok: false; status: number; reason: string; externalCustomerId?: string; callerId?: string };

/** May this selection be used to call `to` right now? */
function checkSelection(
  selectionId: string,
  to: string,
  maxAgeSeconds: number,
  onBehalfOfVerification: 'required' | 'skip',
): SelectionCheck {
  const selection = selections.get(selectionId);
  if (!selection) return { ok: false, status: 404, reason: 'selection_not_found' };

  const base = { externalCustomerId: selection.externalCustomerId, callerId: selection.callerId ?? undefined };
  // `released` rows live in the same table; only grants can place calls.
  if (selection.outcome !== 'granted' || !selection.callerId) {
    return { ok: false, status: 409, reason: `selection_not_granted:${selection.outcome}`, ...base };
  }
  // Revoked when the customer's numbers were released or the customer was deleted.
  if (selection.revokedAt) {
    return { ok: false, status: 409, reason: `selection_revoked:${selection.revokedReason ?? 'released'}`, ...base };
  }
  // Belt and braces: never call for a customer who no longer exists.
  if (!onboardingUsers.get(selection.externalCustomerId)) {
    return { ok: false, status: 409, reason: 'customer_not_onboarded', ...base };
  }
  if (selection.destination !== to) {
    return { ok: false, status: 409, reason: 'destination_mismatch', ...base };
  }
  const ageSeconds = (Date.now() - new Date(selection.createdAt).getTime()) / 1000;
  if (ageSeconds > maxAgeSeconds) {
    return { ok: false, status: 409, reason: 'selection_expired', ...base };
  }
  if (selection.leaseId) {
    const lease = leasedPool.get(selection.leaseId);
    if (!lease || lease.status !== 'active' || new Date(lease.expiresAt) <= new Date()) {
      return { ok: false, status: 409, reason: 'lease_not_active', ...base };
    }
  }
  // On-behalf-of presents the customer's own number: it must STILL be a
  // verified caller ID (not released, expired or failed since the selection).
  if (selection.type === 'on-behalf-of' && onBehalfOfVerification === 'required') {
    const verified = verifiedCallerIds.get(selection.externalCustomerId);
    const stillVerified =
      verified?.status === 'verified' &&
      verified.phoneNumber === selection.callerId &&
      !!verified.expiresAt &&
      new Date(verified.expiresAt) > new Date();
    if (!stillVerified) return { ok: false, status: 409, reason: 'caller_id_not_verified', ...base };
  }
  return { ok: true, callerId: selection.callerId, externalCustomerId: selection.externalCustomerId };
}

function registerPlaceCallRoute(app: FastifyInstance, { config, twilioClient }: RouteContext): void {
  app.post(
    PLACE_OUTBOUND_CALL_PATHS.placeCall,
    { config: { requireApiKey: true } },
    async (request: FastifyRequest<{ Body: unknown }>, reply) => {
      const parsed = bodySchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({
          status: 'failed',
          error: 'invalid_request',
          issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
        });
      }
      const { selectionId, to } = parsed.data;

      // --- 1. Selection must authorise this call -------------------------------
      const check = checkSelection(
        selectionId,
        to,
        config.callerId.selectionMaxAgeSeconds,
        config.callerId.onBehalfOfVerification,
      );
      if (!check.ok) {
        const attempt = callAttempts.record({
          selectionId,
          externalCustomerId: check.externalCustomerId ?? null,
          callerId: check.callerId ?? null,
          destination: to,
          outcome: 'rejected',
          reason: check.reason,
          callSid: null,
        });
        log.warn({ selectionId, to, reason: check.reason, attemptId: attempt.attemptId }, 'Outbound call rejected');
        return reply
          .code(check.status)
          .send({ status: 'rejected', attemptId: attempt.attemptId, selectionId, error: check.reason });
      }

      // --- 2. Place the call -----------------------------------------------------
      // Same normalisation as inbound query params. selectionId is set by us so
      // /twiml binds the call to the customer; any caller-supplied value is overridden.
      const params = { ...extractCallParams(parsed.data.params), [SELECTION_ID_PARAM]: selectionId };
      const answerUrl = publicUrl(config, `${CONFERENCE_PATHS.callerTwiml}?${new URLSearchParams(params)}`);
      const { outboundAmd } = config;
      const audit = { selectionId, externalCustomerId: check.externalCustomerId, callerId: check.callerId, destination: to };

      log.info(
        { selectionId, to, from: check.callerId, paramKeys: Object.keys(params), amd: outboundAmd.enabled ? outboundAmd.mode : 'off' },
        'Placing outbound call',
      );

      let call;
      try {
        call = await twilioClient.calls.create({
          to,
          from: check.callerId,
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

      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        const attempt = callAttempts.record({ ...audit, outcome: 'error', reason: message.slice(0, 500), callSid: null });
        log.error({ err, selectionId, to, attemptId: attempt.attemptId }, 'Failed to create outbound call');
        const status = (err as { status?: number }).status;
        return reply.code(status && status >= 400 && status < 500 ? 400 : 502).send({
          status: 'failed',
          attemptId: attempt.attemptId,
          selectionId,
          error: 'Failed to place call',
          message,
        });
      }

      // --- 3. Audit ----------------------------------------------------------------
      // The call is already live. An audit failure must NOT be reported as a
      // failed call, or the caller may retry and dial the business twice.
      let attemptId: string | null = null;
      try {
        attemptId = callAttempts.record({ ...audit, outcome: 'placed', reason: null, callSid: call.sid }).attemptId;
      } catch (err) {
        log.error({ err, callSid: call.sid, selectionId }, 'Call placed but audit record failed - investigate');
      }
      log.info({ callSid: call.sid, selectionId, attemptId, status: call.status }, 'Outbound call created');
      return reply
        .code(201)
        .send({ status: 'placed', attemptId, selectionId, callSid: call.sid, from: check.callerId, callStatus: call.status });
    },
  );
}

/**
 * Call progress for outbound calls. Updates the attempt's `call_status`.
 * `busy` / `no-answer` / `failed` / `canceled` mean the customer never
 * answered, so /twiml was never called and there's no call context to clean up.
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

      const tracked = body.CallSid && body.CallStatus ? callAttempts.updateStatus(body.CallSid, body.CallStatus) : false;
      // call_status only keeps the latest; the event log keeps every transition.
      recordEvent({
        type: 'call.status',
        callSid: body.CallSid,
        conferenceName: body.CallSid,
        direction: 'outbound',
        fromNumber: body.From,
        toNumber: body.To,
        data: { status: body.CallStatus, answeredBy: body.AnsweredBy, duration: body.CallDuration, sipResponseCode: body.SipResponseCode },
      });
      if (body.CallStatus && NOT_CONNECTED_STATUSES.has(body.CallStatus)) {
        log.warn({ ...fields, tracked }, 'Outbound call did not connect');
      } else {
        log.info({ ...fields, tracked }, 'Outbound call status');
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
