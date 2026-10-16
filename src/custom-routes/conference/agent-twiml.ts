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
import { hangupTwiml, publicUrl, sendTwiml, type TwilioForm } from '../common/.utils/twiml.js';
import type { RouteContext } from '../types.js';
import { buildRelayOptions, CONFERENCE_NAME_PARAM } from './.utils/call-params.js';
import { CONFERENCE_PATHS } from './.utils/paths.js';

const log = createChildLogger('conference-agent-twiml');

export function registerAgentTwimlRoute(app: FastifyInstance, { voiceChannel, config }: RouteContext): void {
  const relayEndedUrl = publicUrl(config, CONFERENCE_PATHS.agentRelayEnded);

  /**
   * POST /conference/agent-relay-ended - the AI leg's <Connect action>, called when
   * its ConversationRelay session ends (e.g. end_call / leave_call sent `end`).
   *
   * TAC's own action route replies with plain-text "OK", which Twilio SPEAKS on the
   * call ("ok") before hanging up. We still hand the payload to TAC (it tidies up
   * the session), but reply with silent TwiML so the leg just hangs up.
   */
  app.post(
    CONFERENCE_PATHS.agentRelayEnded,
    { config: { twilioWebhook: true } },
    async (request: FastifyRequest<{ Body: TwilioForm }>, reply) => {
      const body = request.body ?? {};
      log.info({ agentRelayCallSid: body.CallSid, callStatus: body.CallStatus, handoffData: body.HandoffData }, 'AI ConversationRelay session ended');
      try {
        await voiceChannel.handleTwilioProviderCallback(body as Record<string, string>);
      } catch (err) {
        log.error({ err, agentRelayCallSid: body.CallSid }, 'TAC ConversationRelay callback failed');
      }
      return sendTwiml(reply, hangupTwiml());
    },
  );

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

      // This is the AI's TwiML App leg (it runs ConversationRelay), not the conference
      // participant leg; that one is agentCallSid, set when the participant is created.
      await callContextCache.patch(conferenceName, { agentRelayCallSid: body.CallSid });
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
        // Our action URL, not TAC's: TAC's replies "OK" as text, which Twilio speaks.
        hostTwimlOptions: { ...buildRelayOptions(context), actionUrl: relayEndedUrl },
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
