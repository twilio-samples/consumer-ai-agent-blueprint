/**
 * leave_call: the AI drops off and the call carries on without it, e.g. after
 * bridging the consumer in to talk to the business directly.
 *
 *   1. update the AI's own participant: endConferenceOnExit -> false
 *      (it joins with true, so leaving would otherwise end the call)
 *   2. end its ConversationRelay session gracefully (../../.utils/end-session.ts)
 *
 * Refused unless someone besides the business is on the call: leaving the
 * business alone in a silent conference is never what you want - use end_call.
 */
import type { Twilio } from 'twilio';
import type { VoiceChannel } from 'twilio-agent-connect';
import { callContextCache } from '../../../../cache/call-context-cache.js';
import { recordEvent } from '../../../../db/events.js';
import { createChildLogger } from '../../../../logger/index.js';
import { endAgentSession, type EndSessionResult } from '../../.utils/end-session.js';
import { AGENT_LABEL, CUSTOMER_LABEL } from '../../../conference/.utils/agent-participant.js';

const log = createChildLogger('leave-call');

export const DEFAULT_LEAVE_CALL_FAREWELL = "I'll leave you to it. Goodbye.";

export async function leaveCall(
  twilioClient: Twilio,
  voiceChannel: VoiceChannel,
  conferenceName: string,
  farewell: string = DEFAULT_LEAVE_CALL_FAREWELL,
): Promise<EndSessionResult> {
  const context = await callContextCache.get(conferenceName);
  if (!context) return { ok: false, status: 404, reason: 'conference_not_found' };
  if (!context.conferenceSid) return { ok: false, status: 409, reason: 'conference_not_started' };
  // The session lives on agentRelayCallSid (end-session.ts); the participant we
  // update is the AI's conference leg, read from Twilio below.
  if (!context.agentRelayCallSid) return { ok: false, status: 409, reason: 'agent_not_connected' };

  // Who's on the call right now (Twilio is the source of truth).
  let others: string[];
  let agentParticipantSid: string | undefined;
  try {
    const participants = await twilioClient.conferences(context.conferenceSid).participants.list({ limit: 20 });
    others = participants.filter((p) => p.label !== AGENT_LABEL && p.label !== CUSTOMER_LABEL).map((p) => p.label ?? p.callSid);
    // The AI's conference participant leg, NOT its ConversationRelay (TwiML App) leg.
    agentParticipantSid = participants.find((p) => p.label === AGENT_LABEL)?.callSid ?? context.agentCallSid;
  } catch (err) {
    log.error({ err, conferenceName }, 'Could not list conference participants');
    return { ok: false, status: 502, reason: 'participant_list_failed' };
  }
  if (!agentParticipantSid) return { ok: false, status: 409, reason: 'agent_not_in_conference' };
  if (!others.length) return { ok: false, status: 409, reason: 'no_one_else_on_the_call' };

  log.info({ conferenceName, others }, 'leave_call requested');
  try {
    await twilioClient.conferences(context.conferenceSid).participants(agentParticipantSid).update({ endConferenceOnExit: false });
  } catch (err) {
    // Don't leave: with the flag still true, the AI leaving would hang up everyone.
    log.error({ err, conferenceName }, 'Could not clear endConferenceOnExit on the AI leg; staying on the call');
    return { ok: false, status: 502, reason: 'participant_update_failed' };
  }

  const result = await endAgentSession(voiceChannel, conferenceName, { reason: 'leave_call', farewell });
  if (result.ok) {
    recordEvent({
      type: 'agent.left_call',
      callSid: result.agentCallSid,
      conferenceName,
      externalCustomerId: context.externalCustomerId,
      direction: context.direction,
      data: { remaining: others.join(',') },
    });
  } else {
    // The AI is staying after all; put its flag back so hanging up still ends the call.
    await twilioClient
      .conferences(context.conferenceSid)
      .participants(agentParticipantSid)
      .update({ endConferenceOnExit: true })
      .catch((err: unknown) => log.error({ err, conferenceName }, 'Could not restore endConferenceOnExit on the AI leg'));
  }
  return result;
}
