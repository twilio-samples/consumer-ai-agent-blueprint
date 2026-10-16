/**
 * What happens AFTER the bridge is requested.
 *
 * `participants.create` returning OK only means Twilio accepted the request.
 * The primary user's leg can still fail moments later: busy, no answer, or
 * rejected outright (e.g. 10004 account concurrency limit). By then the agent
 * has already said "I'm calling them now", so the business would be left
 * waiting for someone who never arrives.
 *
 * Two signals, because neither covers every case:
 *   - the bridged leg's own statusCallback: busy / no-answer / failed after dialling
 *     (Twilio sends no conference event for these)
 *   - the conference's participant-leave with `participant_add_failed`: the leg was
 *     rejected before it was ever dialled (e.g. 10004), when the leg's own
 *     statusCallback never fires
 * Both call `handleBridgeLegStatus`; it announces once per leg (deduped by CallSid).
 *
 *   in-progress                          -> joined; nothing to do
 *   busy | no-answer | failed | canceled -> tell the business via the live
 *                                           ConversationRelay session, and clear
 *                                           the once-per-call flag so it can be retried
 *   completed                            -> they joined, then hung up; nothing to do
 */
import type { ConversationId, VoiceChannel } from 'twilio-agent-connect';
import { callContextCache } from '../../../../cache/call-context-cache.js';
import { recordEvent } from '../../../../db/events.js';
import { createChildLogger } from '../../../../logger/index.js';

const log = createChildLogger('bridge-outcome');

/** Call statuses that mean the primary user never joined. */
const FAILED_STATUSES = new Set(['busy', 'no-answer', 'failed', 'canceled']);

/** What the agent says to the business, per failure. Edit freely. */
const FAILURE_MESSAGES: Record<string, string> = {
  busy: "I'm sorry, their line is busy right now. Can I help with anything else, or take a message for them?",
  'no-answer': "I'm sorry, they didn't pick up. Can I help with anything else, or take a message for them?",
};
const DEFAULT_FAILURE_MESSAGE =
  "I'm sorry, I wasn't able to connect them just now. Can I help with anything else, or take a message for them?";

export interface BridgeLegStatus {
  conferenceName: string;
  callSid?: string;
  callStatus?: string;
  /** Twilio error code when the leg failed (e.g. 10004), if Twilio sent one. */
  errorCode?: string;
  sipResponseCode?: string;
  /** Which signal reported it, for the logs and the event. */
  source: 'leg-status' | 'conference';
}

export async function handleBridgeLegStatus(voiceChannel: VoiceChannel, status: BridgeLegStatus): Promise<void> {
  const { conferenceName, callSid, callStatus, errorCode, sipResponseCode, source } = status;
  log.info({ conferenceName, callSid, callStatus, errorCode, sipResponseCode, source }, 'Primary user leg status');

  if (!callStatus || !FAILED_STATUSES.has(callStatus)) return;

  const context = await callContextCache.get(conferenceName);
  // Both signals can report the same failed leg; only act on the first.
  if (callSid && context?.bridgeFailureHandledFor === callSid) {
    log.info({ conferenceName, callSid, source }, 'Bridge failure already handled for this leg');
    return;
  }
  if (callSid) await callContextCache.patch(conferenceName, { bridgeFailureHandledFor: callSid });

  recordEvent({
    type: 'bridge.failed',
    callSid,
    conferenceName,
    externalCustomerId: context?.externalCustomerId,
    direction: context?.direction,
    leaseId: context?.leaseId,
    data: { callStatus, errorCode, sipResponseCode, source },
  });

  // Call already over: nobody to tell.
  if (!context?.agentRelayCallSid) {
    log.info({ conferenceName, callStatus }, 'Bridge failed after the call ended; nothing to announce');
    return;
  }

  // Let the agent offer to try again later in the same call.
  await callContextCache.patch(conferenceName, { primaryUserBridgeRequestedAt: undefined });

  const session = voiceChannel.getConversationSessionByCallSid(context.agentRelayCallSid);
  if (!session) {
    log.warn({ conferenceName, agentRelayCallSid: context.agentRelayCallSid }, 'No live AI session to announce bridge failure');
    return;
  }

  const message = FAILURE_MESSAGES[callStatus] ?? DEFAULT_FAILURE_MESSAGE;
  try {
    // The session schema types conversationId as a plain string; sendResponse wants the branded id.
    await voiceChannel.sendResponse(session.conversationId as ConversationId, message);
    log.info({ conferenceName, callStatus, errorCode }, 'Told the business the primary user could not be reached');
  } catch (err) {
    log.error({ err, conferenceName }, 'Failed to announce bridge failure');
  }
}
