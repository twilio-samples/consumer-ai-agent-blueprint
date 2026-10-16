/**
 * End the AI's ConversationRelay session gracefully: queue a ConversationRelay
 * `end` message on the session, then speak a parting line. TAC sends the `end`
 * straight after that reply (it only sends `pendingHandoffData` from
 * `sendResponse`), so ConversationRelay finishes the line, closes the session,
 * and the AI leg hangs up because its TwiML has nothing left to do.
 *
 * Shared by the end_call and leave_call tools. Never hangs up the leg by REST.
 */
import type { ConversationId, PendingHandoffData, VoiceChannel } from 'twilio-agent-connect';
import { callContextCache } from '../../../cache/call-context-cache.js';
import { createChildLogger } from '../../../logger/index.js';

const log = createChildLogger('end-session');

export type EndSessionResult =
  | { ok: true; agentCallSid: string }
  | { ok: false; status: number; reason: string };

export interface EndSessionOptions {
  /** Why: goes into handoffData (forwarded to the <Connect action> URL) and the logs. */
  reason: 'end_call' | 'leave_call';
  /** Spoken just before the session ends. Required: the `end` is sent with this reply. */
  farewell: string;
}

export async function endAgentSession(
  voiceChannel: VoiceChannel,
  conferenceName: string,
  { reason, farewell }: EndSessionOptions,
): Promise<EndSessionResult> {
  const context = await callContextCache.get(conferenceName);
  if (!context) return { ok: false, status: 404, reason: 'conference_not_found' };
  // The session belongs to the AI's TwiML App leg, not its conference participant leg.
  if (!context.agentRelayCallSid) return { ok: false, status: 409, reason: 'agent_not_connected' };

  const session = voiceChannel.getConversationSessionByCallSid(context.agentRelayCallSid);
  if (!session) return { ok: false, status: 409, reason: 'agent_session_not_found' };

  const pending: PendingHandoffData = {
    type: 'end',
    handoffData: JSON.stringify({ reason, conferenceName }),
  };
  session.pendingHandoffData = pending;

  try {
    // The session schema types conversationId as a plain string; sendResponse wants the branded id.
    await voiceChannel.sendResponse(session.conversationId as ConversationId, farewell);
  } catch (err) {
    delete session.pendingHandoffData;
    log.error({ err, conferenceName, reason }, 'Could not send the farewell; session not ended');
    return { ok: false, status: 502, reason: 'send_failed' };
  }
  log.info({ conferenceName, agentRelayCallSid: context.agentRelayCallSid, reason }, 'AI session ending (end message sent)');
  return { ok: true, agentCallSid: context.agentRelayCallSid };
}
