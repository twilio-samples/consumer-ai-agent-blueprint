/**
 * POST /conference/status - conference statusCallback.
 *
 *   conference-start                              -> record ConferenceSid
 *   participant-join  (customer)                  -> add the AI participant
 *   participant-join  (primary-user)              -> DEMO: AI hands over and leaves (leave_call)
 *   participant-leave (ai-agent, add failed)      -> retry, then apologise + hang up
 *   participant-leave (primary-user, add failed)  -> agent tells the business the bridge failed
 *   conference-end                                -> evict call context
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { callContextCache } from '../../cache/call-context-cache.js';
import { recordEvent, type EventType } from '../../db/events.js';
import { createChildLogger } from '../../logger/index.js';
import type { TwilioForm } from '../common/.utils/twiml.js';
import type { RouteContext } from '../types.js';
import { AGENT_LABEL, CUSTOMER_LABEL, type AgentParticipantManager } from './.utils/agent-participant.js';
import { CONFERENCE_PATHS } from './.utils/paths.js';
import { handleBridgeLegStatus, PRIMARY_USER_LABEL } from '../functions/bridge-primary-user/index.js';
import { leaveCall } from '../functions/leave-call/index.js';

const CONFERENCE_EVENTS: Record<string, EventType> = {
  'conference-start': 'conference.started',
  'participant-join': 'conference.participant_joined',
  'participant-leave': 'conference.participant_left',
  'conference-end': 'conference.ended',
};

const log = createChildLogger('conference-status');

/** DEMO: what the AI says as it hands a bridged consumer over to the business. */
const DEMO_HANDOVER_LINE = "Now connecting you with the original consumer, I'll leave you to it, goodbye.";

export function registerStatusRoute(
  app: FastifyInstance,
  { voiceChannel, twilioClient }: RouteContext,
  agentParticipant: AgentParticipantManager,
): void {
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

      // Read before conference-end evicts it, so the event carries the customer.
      const context = await callContextCache.get(conferenceName);
      const eventType = event ? CONFERENCE_EVENTS[event] : undefined;
      if (eventType) {
        recordEvent({
          type: eventType,
          callSid: body.CallSid,
          conferenceName,
          externalCustomerId: context?.externalCustomerId,
          direction: context?.direction,
          leaseId: context?.leaseId,
          selectionId: context?.selectionId,
          data: {
            conferenceSid,
            label,
            reasonParticipantLeft: body.ReasonParticipantLeft,
            reasonConferenceEnded: body.ReasonConferenceEnded,
          },
        });
      }

      switch (event) {
        case 'conference-start':
          await callContextCache.patch(conferenceName, { conferenceSid });
          break;

        case 'participant-join':
          if (label === CUSTOMER_LABEL) {
            // Ack Twilio immediately; the participant create runs in the background.
            void agentParticipant.add(conferenceName, conferenceSid);
          }
          // ==================================================================
          // DEMO ONLY: STAND-IN FOR AN LLM CALLING leave_call
          // ------------------------------------------------------------------
          // The consumer we bridged in has answered. With a real LLM, the model
          // would see that and decide to hand over and call leave_call. With no
          // model connected, we do it ourselves: the AI says the line below and
          // drops off, and the business and consumer carry on without it.
          // Delete this block once an LLM decides when to leave.
          // ==================================================================
          if (label === PRIMARY_USER_LABEL) {
            void leaveCall(twilioClient, voiceChannel, conferenceName, DEMO_HANDOVER_LINE).then((result) =>
              result.ok
                ? log.info({ conferenceName }, 'DEMO: consumer joined; AI handed over and left the call')
                : log.warn({ conferenceName, reason: result.reason }, 'DEMO: consumer joined but the AI could not leave'),
            );
          }
          // ================== END DEMO: leave_call stand-in ==================
          break;

        case 'participant-leave':
          // The AI leg never connected (e.g. TwiML App webhook errored). Without
          // this the customer would sit alone in a silent conference.
          if (label === AGENT_LABEL && body.ReasonParticipantLeft === 'participant_add_failed') {
            void agentParticipant.handleAddFailure(conferenceName, conferenceSid, 'participant_add_failed', body.CallSid);
          }
          // The bridged customer's leg was rejected before dialling (e.g. 10004
          // concurrency limit). Its own statusCallback never fires in that case.
          if (label === PRIMARY_USER_LABEL && body.ReasonParticipantLeft === 'participant_add_failed') {
            void handleBridgeLegStatus(voiceChannel, {
              conferenceName,
              callSid: body.CallSid,
              callStatus: 'failed',
              source: 'conference',
            });
          }
          break;

        case 'conference-end': {
          agentParticipant.forget(conferenceName);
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
}
