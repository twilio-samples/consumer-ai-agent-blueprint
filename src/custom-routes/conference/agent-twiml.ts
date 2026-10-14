/**
 * POST /conference/agent-twiml - AI leg answer webhook (the TwiML App's Voice URL).
 *
 * Twilio appends the custom params from the participant `to`
 * (`app:AP...?conferenceName=CA...`) to this URL. We load the cached call
 * context and let TAC build the <ConversationRelay> TwiML, layering per-call
 * options (welcomeGreeting etc.) and the `conferenceName` <Parameter>.
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { twiMLRequestFromForm } from 'twilio-agent-connect';
import { callContextCache } from '../../cache/call-context-cache.js';
import { recordEvent } from '../../db/events.js';
import { createChildLogger } from '../../logger/index.js';
import { hangupTwiml, sendTwiml, type TwilioForm } from '../common/.utils/twiml.js';
import type { RouteContext } from '../types.js';
import { buildRelayOptions, CONFERENCE_NAME_PARAM } from './.utils/call-params.js';
import { CONFERENCE_PATHS } from './.utils/paths.js';

const log = createChildLogger('conference-agent-twiml');

export function registerAgentTwimlRoute(app: FastifyInstance, { voiceChannel }: RouteContext): void {
  app.post(
    CONFERENCE_PATHS.agentTwiml,
    { config: { twilioWebhook: true } },
    async (request: FastifyRequest<{ Body: TwilioForm; Querystring: Record<string, string> }>, reply) => {
      const body = request.body ?? {};
      // Twilio appends participant `to` custom params to the Voice URL query
      // string; accept the body too in case they arrive as form fields.
      const conferenceName = request.query[CONFERENCE_NAME_PARAM] ?? body[CONFERENCE_NAME_PARAM];
      log.info({ agentCallSid: body.CallSid, conferenceName }, 'AI leg requesting TwiML');

      if (!conferenceName) {
        log.warn({ agentCallSid: body.CallSid }, 'AI leg TwiML request missing conferenceName');
        return sendTwiml(reply, hangupTwiml());
      }

      const context = await callContextCache.get(conferenceName);
      if (!context) {
        log.warn({ agentCallSid: body.CallSid, conferenceName }, 'No call context for AI leg; hanging up');
        return sendTwiml(reply, hangupTwiml());
      }

      await callContextCache.patch(conferenceName, { agentCallSid: body.CallSid });
      recordEvent({
        type: 'agent.connected',
        callSid: body.CallSid,
        conferenceName,
        externalCustomerId: context.externalCustomerId,
        direction: context.direction,
        leaseId: context.leaseId,
        selectionId: context.selectionId,
      });

      // TAC still generates the ConversationRelay TwiML (WS URL, action URL,
      // defaults); we only layer per-call options from the cached params.
      const twiml = await voiceChannel.handleIncomingCall(twiMLRequestFromForm(body as Record<string, string>), {
        hostTwimlOptions: buildRelayOptions(context),
      });

      log.info(
        {
          agentCallSid: body.CallSid,
          conferenceName,
          direction: context.direction,
          hasWelcomeGreeting: !!context.params.welcomeGreeting,
        },
        'Returning ConversationRelay TwiML to AI leg',
      );
      return sendTwiml(reply, twiml);
    },
  );
}
