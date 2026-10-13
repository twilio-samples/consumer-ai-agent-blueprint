/**
 * POST /conference/status - conference statusCallback.
 *
 *   conference-start                              -> record ConferenceSid
 *   participant-join  (customer)                  -> add the AI participant
 *   participant-leave (ai-agent, add failed)      -> retry, then apologise + hang up
 *   conference-end                                -> evict call context
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { callContextCache } from '../../cache/call-context-cache.js';
import { createChildLogger } from '../../logger/index.js';
import type { TwilioForm } from '../common/.utils/twiml.js';
import type { RouteContext } from '../types.js';
import { AGENT_LABEL, CUSTOMER_LABEL, type AgentParticipantManager } from './.utils/agent-participant.js';
import { CONFERENCE_PATHS } from './.utils/paths.js';

const log = createChildLogger('conference-status');

export function registerStatusRoute(
  app: FastifyInstance,
  _ctx: RouteContext,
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

      switch (event) {
        case 'conference-start':
          await callContextCache.patch(conferenceName, { conferenceSid });
          break;

        case 'participant-join':
          if (label === CUSTOMER_LABEL) {
            // Ack Twilio immediately; the participant create runs in the background.
            void agentParticipant.add(conferenceName, conferenceSid);
          }
          break;

        case 'participant-leave':
          // The AI leg never connected (e.g. TwiML App webhook errored). Without
          // this the customer would sit alone in a silent conference.
          if (label === AGENT_LABEL && body.ReasonParticipantLeft === 'participant_add_failed') {
            void agentParticipant.handleAddFailure(conferenceName, conferenceSid, 'participant_add_failed');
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
}
