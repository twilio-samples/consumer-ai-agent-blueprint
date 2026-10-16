/**
 * end_call: the AI hangs up, which ends the whole call.
 *
 * The AI leg joins with endConferenceOnExit: true, so when its ConversationRelay
 * session ends (see ../../.utils/end-session.ts) the conference ends and every
 * leg hangs up: the business, and any bridged consumer.
 */
import type { VoiceChannel } from 'twilio-agent-connect';
import { callContextCache } from '../../../../cache/call-context-cache.js';
import { recordEvent } from '../../../../db/events.js';
import { createChildLogger } from '../../../../logger/index.js';
import { endAgentSession, type EndSessionResult } from '../../.utils/end-session.js';

const log = createChildLogger('end-call');

export const DEFAULT_END_CALL_FAREWELL = 'Thank you for your time. Goodbye.';

export async function endCall(
  voiceChannel: VoiceChannel,
  conferenceName: string,
  farewell: string = DEFAULT_END_CALL_FAREWELL,
): Promise<EndSessionResult> {
  log.info({ conferenceName }, 'end_call requested');
  const result = await endAgentSession(voiceChannel, conferenceName, { reason: 'end_call', farewell });
  if (result.ok) {
    const context = await callContextCache.get(conferenceName);
    recordEvent({
      type: 'agent.ended_call',
      callSid: result.agentCallSid,
      conferenceName,
      externalCustomerId: context?.externalCustomerId,
      direction: context?.direction,
    });
  }
  return result;
}
