/**
 * Conference-mode call orchestration.
 *
 * Instead of connecting the caller straight to `<ConversationRelay>`, the caller
 * is placed in a conference and the AI agent joins as a second participant via a
 * TwiML App. This keeps the caller's leg free for later orchestration (warm
 * transfer, supervisor barge, hold) without dropping the AI session.
 *
 *   Caller ──► POST /twiml?welcomeGreeting=...           (caller leg, CallSid=CA_caller)
 *                │  1. cache query params under CA_caller
 *                │  2. <Dial><Conference>CA_caller</Conference></Dial>
 *                ▼
 *   Twilio ──► POST /conference/status  (participant-join, caller)
 *                │  3. participants.create(to = app:AP...?conferenceName=CA_caller)
 *                ▼
 *   Twilio ──► POST /conference/agent-twiml?conferenceName=CA_caller   (AI leg, CallSid=CA_agent)
 *                │  4. load cached params -> TAC voiceChannel.handleIncomingCall()
 *                │     <Connect><ConversationRelay welcomeGreeting=...>
 *                │        <Parameter name="conferenceName" value="CA_caller"/>
 *                ▼
 *   Twilio ══► WS /ws  (TAC)  `setup` customParameters.conferenceName
 *                │  5. session-context.ts loads cache -> session.metadata.callContext
 *                ▼
 *   Twilio ──► POST /conference/status  (conference-end)
 *                   6. evict cache entry
 *
 * Every route here is a Twilio webhook (`config.twilioWebhook = true`), so
 * `index.ts` validates X-Twilio-Signature on each one - including the query string.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import twilio from 'twilio';
import { twiMLRequestFromForm } from 'twilio-agent-connect';
import { callContextCache } from '../../cache/call-context-cache.js';
import { createChildLogger } from '../../logger/index.js';
import type { CustomRouteModule, RouteContext } from '../types.js';
import { CONFERENCE_PATHS } from './paths.js';
import { buildRelayOptions, CONFERENCE_NAME_PARAM, extractCallParams } from './call-params.js';
import { bindCallContextToSessions } from './session-context.js';

const log = createChildLogger('conference');

export { CONFERENCE_PATHS };

type TwilioForm = Record<string, string | undefined>;

/** Participant label for the AI leg; used to recognise its status events. */
const AGENT_LABEL = 'ai-agent';

/** Total tries to add the AI participant (1 initial + retries) before giving up. */
const MAX_AGENT_ATTEMPTS = 2;

/** Spoken to the caller if the AI can't join, before hanging up. */
const AGENT_UNAVAILABLE_MESSAGE =
  "Sorry, we're unable to connect you right now. Please try your call again later.";

function xml(reply: FastifyReply, body: string): FastifyReply {
  return reply.type('text/xml').send(body);
}

function hangupTwiml(message?: string): string {
  const response = new twilio.twiml.VoiceResponse();
  if (message) response.say(message);
  response.hangup();
  return response.toString();
}

export const conferenceRoutes: CustomRouteModule = {
  name: 'conference',

  register(app: FastifyInstance, ctx: RouteContext) {
    const { config, twilioClient, voiceChannel } = ctx;
    const statusCallbackUrl = `https://${config.publicDomain}${CONFERENCE_PATHS.status}`;

    // Hand cached context to ConversationRelay sessions on the AI leg (step 5).
    bindCallContextToSessions(voiceChannel);

    /**
     * Step 1-2: caller leg. Configure this as the phone number's Voice URL,
     * optionally with query params: https://<domain>/twiml?welcomeGreeting=Hello
     */
    app.post(
      CONFERENCE_PATHS.callerTwiml,
      { config: { twilioWebhook: true } },
      async (request: FastifyRequest<{ Body: TwilioForm }>, reply) => {
        const { CallSid: callSid, From: from, To: to } = request.body ?? {};
        if (!callSid) {
          log.warn('Caller TwiML request missing CallSid');
          return reply.code(400).send({ error: 'Missing CallSid' });
        }

        const params = extractCallParams(request.query);
        const conferenceName = callSid;
        log.info(
          { callSid, conferenceName, paramKeys: Object.keys(params) },
          'Inbound call: caching params and creating conference',
        );

        await callContextCache.create(conferenceName, { params, from, to });

        const response = new twilio.twiml.VoiceResponse();
        const dial = response.dial();
        dial.conference(
          {
            // Caller leaving tears down the conference (and the AI leg with it).
            endConferenceOnExit: true,
            startConferenceOnEnter: true,
            beep: 'false',
            // Hold music is irrelevant - the AI joins within a second or two.
            waitUrl: '',
            statusCallback: statusCallbackUrl,
            statusCallbackMethod: 'POST',
            statusCallbackEvent: ['start', 'end', 'join', 'leave'],
            participantLabel: 'customer',
          },
          conferenceName,
        );

        log.debug({ callSid, conferenceName }, 'Returning conference TwiML to caller leg');
        return xml(reply, response.toString());
      },
    );

    /**
     * Step 3 + 6: conference lifecycle. When the customer joins, dial the AI in
     * via the TwiML App; when the conference ends, evict the cache.
     */
    app.post(
      CONFERENCE_PATHS.status,
      { config: { twilioWebhook: true } },
      async (request: FastifyRequest<{ Body: TwilioForm }>, reply) => {
        const body = request.body ?? {};
        const event = body.StatusCallbackEvent;
        const conferenceName = body.FriendlyName;
        const conferenceSid = body.ConferenceSid;
        const label = body.ParticipantLabel;

        log.info(
          { event, conferenceName, conferenceSid, participantCallSid: body.CallSid, label },
          'Conference status event',
        );

        if (!conferenceName || !conferenceSid) {
          return reply.code(200).send('OK');
        }

        switch (event) {
          case 'conference-start':
            await callContextCache.patch(conferenceName, { conferenceSid });
            break;

          case 'participant-join':
            if (label === 'customer') {
              // Ack Twilio immediately; the participant create runs in the background.
              void addAgentParticipant(conferenceName, conferenceSid);
            }
            break;

          case 'participant-leave':
            // The AI leg never connected (e.g. TwiML App webhook errored). Without
            // this the caller would sit alone in a silent conference.
            if (label === AGENT_LABEL && body.ReasonParticipantLeft === 'participant_add_failed') {
              void handleAgentAddFailure(conferenceName, conferenceSid, 'participant_add_failed');
            }
            break;

          case 'conference-end': {
            const deleted = await callContextCache.delete(conferenceName);
            log.info({ conferenceName, conferenceSid, deleted }, 'Conference ended, call context evicted');
            break;
          }

          default:
            break;
        }

        return reply.code(200).send('OK');
      },
    );

    /**
     * Step 4: AI leg. This is the TwiML App's Voice URL. Twilio appends the
     * custom params from the participant `to` (`?conferenceName=CA...`).
     */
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
          return xml(reply, hangupTwiml());
        }

        const context = await callContextCache.get(conferenceName);
        if (!context) {
          log.warn({ agentCallSid: body.CallSid, conferenceName }, 'No call context for AI leg; hanging up');
          return xml(reply, hangupTwiml());
        }

        await callContextCache.patch(conferenceName, { agentCallSid: body.CallSid });

        // TAC still generates the ConversationRelay TwiML (WS URL, action URL,
        // defaults); we only layer per-call options from the cached params.
        const twiml = await voiceChannel.handleIncomingCall(
          twiMLRequestFromForm(body as Record<string, string>),
          { hostTwimlOptions: buildRelayOptions(context) },
        );

        log.info(
          { agentCallSid: body.CallSid, conferenceName, hasWelcomeGreeting: !!context.params.welcomeGreeting },
          'Returning ConversationRelay TwiML to AI leg',
        );
        return xml(reply, twiml);
      },
    );

    /**
     * Add the TwiML App to the conference as the AI participant. Never throws:
     * API failures are routed to `handleAgentAddFailure`.
     */
    async function addAgentParticipant(conferenceName: string, conferenceSid: string): Promise<void> {
      const existing = await callContextCache.get(conferenceName);
      const context =
        existing &&
        (await callContextCache.patch(conferenceName, { agentAttempts: (existing.agentAttempts ?? 0) + 1 }));
      if (!context) {
        log.warn({ conferenceName, conferenceSid }, 'No call context; not adding AI agent participant');
        return;
      }

      const to = `app:${config.twimlAppSid}?${new URLSearchParams({ [CONFERENCE_NAME_PARAM]: conferenceName })}`;
      log.info(
        { conferenceName, conferenceSid, to, attempt: context.agentAttempts },
        'Adding AI agent participant to conference',
      );

      try {
        const participant = await twilioClient.conferences(conferenceSid).participants.create({
          from: config.phoneNumber,
          to,
          label: AGENT_LABEL,
          beep: 'false',
          earlyMedia: true,
          // AI leaving shouldn't drop the customer (allows a later handoff).
          endConferenceOnExit: false,
        });

        await callContextCache.patch(conferenceName, { agentCallSid: participant.callSid });
        log.info(
          { conferenceName, conferenceSid, agentCallSid: participant.callSid, attempt: context.agentAttempts },
          'AI agent participant created',
        );
      } catch (err) {
        log.error({ err, conferenceName, conferenceSid, attempt: context.agentAttempts }, 'Participant create failed');
        await handleAgentAddFailure(conferenceName, conferenceSid, 'participant_create_error');
      }
    }

    /**
     * The AI participant couldn't be added: retry up to `MAX_AGENT_ATTEMPTS`,
     * then apologise to the caller and hang up. Redirecting the caller's leg
     * out of the conference ends it (`endConferenceOnExit`), which evicts the cache.
     */
    async function handleAgentAddFailure(conferenceName: string, conferenceSid: string, reason: string): Promise<void> {
      const context = await callContextCache.get(conferenceName);
      if (!context) {
        log.debug({ conferenceName, reason }, 'AI add failure after call context evicted; ignoring');
        return;
      }

      const attempts = context.agentAttempts ?? 1;
      if (attempts < MAX_AGENT_ATTEMPTS) {
        log.warn({ conferenceName, conferenceSid, reason, attempts }, 'AI agent failed to join; retrying');
        await addAgentParticipant(conferenceName, conferenceSid);
        return;
      }

      log.error(
        { conferenceName, conferenceSid, reason, attempts },
        'AI agent failed to join after max attempts; ending caller leg',
      );
      try {
        // conferenceName is the caller's CallSid.
        await twilioClient.calls(conferenceName).update({ twiml: hangupTwiml(AGENT_UNAVAILABLE_MESSAGE) });
        log.info({ conferenceName }, 'Caller redirected to apology and hangup');
      } catch (err) {
        log.error({ err, conferenceName }, 'Failed to redirect caller after AI join failure');
      }
    }
  },
};
