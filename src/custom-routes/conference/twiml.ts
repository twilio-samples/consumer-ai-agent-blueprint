/**
 * POST /twiml - customer leg answer webhook (inbound AND outbound).
 *
 *   inbound:  phone number's Voice URL         https://<domain>/twiml?welcomeGreeting=...
 *   outbound: `url` on calls.create (see functions/place-outbound-call)
 *
 * Steps:
 *   1. outbound + AMD says machine -> `answering-machine.ts` handler, no conference
 *   2. resolve what the call is for (`number-routing.ts`):
 *        inbound  - by the number dialled (leased / one-way / dedicated / main)
 *        outbound - by `params.selectionId` from /caller-id/selection
 *      pool numbers with nothing to route to get a static message, no conference
 *   3. cache params + direction + externalPhoneNumber + customer binding under the CallSid
 *   4. return <Dial><Conference>CallSid</Conference></Dial>
 *   The AI is added when the customer joins (see `status.ts`).
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import twilio from 'twilio';
import { callContextCache, type CallDirection } from '../../cache/call-context-cache.js';
import { recordEvent } from '../../db/events.js';
import { createChildLogger } from '../../logger/index.js';
import { hangupTwiml, publicUrl, sendTwiml, type TwilioForm } from '../common/.utils/twiml.js';
import type { RouteContext } from '../types.js';
import { CUSTOMER_LABEL } from './.utils/agent-participant.js';
import { handleAnsweringMachine, isMachineAnswer } from './.utils/answering-machine.js';
import { extractCallParams } from './.utils/call-params.js';
import { resolveInboundRoute, resolveOutboundRoute, SELECTION_ID_PARAM } from './.utils/number-routing.js';
import { CONFERENCE_PATHS } from './.utils/paths.js';

const log = createChildLogger('conference-twiml');

/** Twilio sends `inbound`; REST-API calls are `outbound-api` (`outbound-dial` for <Dial> children). */
function toDirection(twilioDirection: string | undefined): CallDirection {
  return twilioDirection?.startsWith('outbound') ? 'outbound' : 'inbound';
}

export function registerTwimlRoute(app: FastifyInstance, { config }: RouteContext): void {
  const statusCallbackUrl = publicUrl(config, CONFERENCE_PATHS.status);

  app.post(
    CONFERENCE_PATHS.callerTwiml,
    { config: { twilioWebhook: true } },
    async (request: FastifyRequest<{ Body: TwilioForm }>, reply) => {
      const body = request.body ?? {};
      const callSid = body.CallSid;
      if (!callSid) {
        log.warn('Customer TwiML request missing CallSid');
        return reply.code(400).send({ error: 'Missing CallSid' });
      }

      const direction = toDirection(body.Direction);
      // The customer is whoever isn't us: From on inbound, To on outbound.
      const externalPhoneNumber = direction === 'inbound' ? body.From : body.To;
      const twilioPhoneNumber = direction === 'inbound' ? body.To : body.From;
      const params = extractCallParams(request.query);
      const conferenceName = callSid;

      const route =
        direction === 'inbound'
          ? resolveInboundRoute(body.To, body.From)
          : resolveOutboundRoute(params[SELECTION_ID_PARAM], body.From);

      // Every customer-leg call is recorded, including ones that end here.
      const eventBase = {
        callSid,
        conferenceName,
        direction,
        fromNumber: body.From,
        toNumber: body.To,
        externalCustomerId: route.kind === 'agent' ? route.externalCustomerId : undefined,
        leaseId: route.kind === 'agent' ? route.leaseId : undefined,
        selectionId: route.kind === 'agent' ? route.selectionId : undefined,
      };
      recordEvent({
        ...eventBase,
        type: 'call.received',
        data: {
          route: route.kind,
          scenario: route.kind === 'agent' ? route.scenario : undefined,
          isLeaseCallback: route.kind === 'agent' ? route.isLeaseCallback : undefined,
          answeredBy: body.AnsweredBy,
          // Outbound: what the selection's destination check found (e.g. destination_is_mobile).
          destinationLineType: route.kind === 'agent' ? route.destinationCheck?.lineType : undefined,
          destinationFlags: route.kind === 'agent' && route.destinationCheck?.flags.length ? route.destinationCheck.flags : undefined,
        },
      });

      if (route.kind === 'static-message') {
        // TODO: voicemail / transcription / concierge instead (docs/caller-id/README.md).
        log.info({ callSid, to: body.To, reason: route.reason }, 'Playing static message - no agent for this number');
        recordEvent({ ...eventBase, type: 'call.static_message', data: { reason: route.reason } });
        return sendTwiml(reply, hangupTwiml(route.message, config.say));
      }

      // A stored greeting (selection / lease / dedicated number) applies unless the
      // call passed its own welcomeGreeting. '' is kept: it means "stay silent".
      const callParams =
        route.kind === 'agent' && route.storedGreeting !== undefined && params.welcomeGreeting === undefined
          ? { ...params, welcomeGreeting: route.storedGreeting }
          : params;

      await callContextCache.create(conferenceName, {
        params: callParams,
        direction,
        externalPhoneNumber,
        twilioPhoneNumber,
        externalCustomerId: route.externalCustomerId,
        callerIdScenario: route.scenario,
        leaseId: route.leaseId,
        leasePurpose: route.leasePurpose,
        isLeaseCallback: route.isLeaseCallback,
        selectionId: route.selectionId,
      });
      log.info(
        {
          callSid,
          direction,
          externalPhoneNumber,
          externalCustomerId: route.externalCustomerId,
          scenario: route.scenario,
          leaseId: route.leaseId,
          answeredBy: body.AnsweredBy,
          paramKeys: Object.keys(params),
        },
        'Customer leg answered: call context cached',
      );

      if (direction === 'outbound' && isMachineAnswer(body.AnsweredBy)) {
        const context = await callContextCache.get(conferenceName);
        const twiml = await handleAnsweringMachine({ callSid, answeredBy: body.AnsweredBy!, context: context! });
        recordEvent({ ...eventBase, type: 'call.answering_machine', data: { answeredBy: body.AnsweredBy } });
        // No conference will be created, so nothing else will evict the entry.
        await callContextCache.delete(conferenceName);
        return sendTwiml(reply, twiml);
      }

      const response = new twilio.twiml.VoiceResponse();
      response.dial().conference(
        {
          // Customer leaving tears down the conference (and the AI leg with it).
          endConferenceOnExit: true,
          startConferenceOnEnter: true,
          beep: 'false',
          // Nothing to play - the AI joins within a second or two.
          waitUrl: '',
          statusCallback: statusCallbackUrl,
          statusCallbackMethod: 'POST',
          statusCallbackEvent: ['start', 'end', 'join', 'leave'],
          participantLabel: CUSTOMER_LABEL,
        },
        conferenceName,
      );

      log.info({ callSid, conferenceName, direction }, 'Returning conference TwiML to customer leg');
      return sendTwiml(reply, response.toString());
    },
  );
}
