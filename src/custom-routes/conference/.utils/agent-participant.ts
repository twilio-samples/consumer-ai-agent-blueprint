/**
 * Adding the AI (ConversationRelay) participant to a customer's conference,
 * with one retry and a graceful apology + hangup if it can't join.
 *
 * Used by `status.ts` (on customer join, and on `participant_add_failed`).
 */
import type { Twilio } from 'twilio';
import { callContextCache } from '../../../cache/call-context-cache.js';
import type { AppConfig } from '../../../config.js';
import { recordEvent } from '../../../db/events.js';
import { createChildLogger } from '../../../logger/index.js';
import { hangupTwiml } from '../../common/.utils/twiml.js';
import { CONFERENCE_NAME_PARAM } from './call-params.js';

const log = createChildLogger('agent-participant');

/** Participant label for the AI leg; used to recognise its status events. */
export const AGENT_LABEL = 'ai-agent';

/** Participant label for the customer (inbound caller or outbound callee). */
export const CUSTOMER_LABEL = 'customer';

/** Total tries to add the AI participant (1 initial + retries) before giving up. */
const MAX_AGENT_ATTEMPTS = 2;

/** Spoken to the customer if the AI can't join, before hanging up. */
const AGENT_UNAVAILABLE_MESSAGE =
  "Sorry, we're unable to connect you right now. Please try your call again later.";

export interface AgentParticipantDeps {
  config: AppConfig;
  twilioClient: Twilio;
}

export function createAgentParticipantManager({ config, twilioClient }: AgentParticipantDeps) {
  /**
   * Failures already handled, per conference: keyed by the failed AI leg's
   * CallSid (or `attempt:<n>` when participants.create itself threw). Twilio can
   * deliver the same participant_add_failed twice at once; the check and the add
   * below run with no await in between, so only one copy acts (no double retry
   * or early apology). Cleared with `forget()` when the conference ends.
   */
  const handledFailures = new Map<string, Set<string>>();

  function claimFailure(conferenceName: string, key: string): boolean {
    const handled = handledFailures.get(conferenceName) ?? new Set<string>();
    if (handled.has(key)) return false;
    handled.add(key);
    handledFailures.set(conferenceName, handled);
    return true;
  }

  /**
   * Add the TwiML App to the conference as the AI participant. Never throws:
   * API failures are routed to `handleAddFailure`.
   */
  async function add(conferenceName: string, conferenceSid: string): Promise<void> {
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
      { conferenceName, conferenceSid, direction: context.direction, to, attempt: context.agentAttempts },
      'Adding AI agent participant to conference',
    );

    try {
      const participant = await twilioClient.conferences(conferenceSid).participants.create({
        from: config.phoneNumber,
        to,
        label: AGENT_LABEL,
        beep: 'false',
        earlyMedia: true,
        // The AI hanging up ends the call. The leave_call tool switches this off
        // first when it hands the business over to a bridged consumer.
        endConferenceOnExit: true,
      });

      await callContextCache.patch(conferenceName, { agentCallSid: participant.callSid });
      recordEvent({
        type: 'agent.add_attempted',
        callSid: participant.callSid,
        conferenceName,
        externalCustomerId: context.externalCustomerId,
        direction: context.direction,
        leaseId: context.leaseId,
        data: { attempt: context.agentAttempts },
      });
      log.info(
        { conferenceName, conferenceSid, agentCallSid: participant.callSid, attempt: context.agentAttempts },
        'AI agent participant created',
      );
    } catch (err) {
      log.error({ err, conferenceName, conferenceSid, attempt: context.agentAttempts }, 'Participant create failed');
      recordEvent({
        type: 'agent.add_failed',
        conferenceName,
        externalCustomerId: context.externalCustomerId,
        data: { attempt: context.agentAttempts, reason: 'participant_create_error' },
      });
      await handleAddFailure(conferenceName, conferenceSid, 'participant_create_error');
    }
  }

  /**
   * The AI participant couldn't be added: retry up to `MAX_AGENT_ATTEMPTS`,
   * then apologise to the customer and hang up. Redirecting the customer's leg
   * out of the conference ends it (`endConferenceOnExit`), which evicts the cache.
   */
  async function handleAddFailure(
    conferenceName: string,
    conferenceSid: string,
    reason: string,
    /** The failed AI leg, when Twilio says which (participant-leave). */
    failedCallSid?: string,
  ): Promise<void> {
    const context = await callContextCache.get(conferenceName);
    if (!context) {
      log.debug({ conferenceName, reason }, 'AI add failure after call context evicted; ignoring');
      return;
    }

    const attempts = context.agentAttempts ?? 1;
    // A failure for an older leg than the latest attempt is stale: that attempt was already retried.
    if (failedCallSid && context.agentCallSid && failedCallSid !== context.agentCallSid) {
      log.info({ conferenceName, failedCallSid, latest: context.agentCallSid }, 'Stale AI add failure; ignoring');
      return;
    }
    if (!claimFailure(conferenceName, failedCallSid ?? `attempt:${attempts}`)) {
      log.info({ conferenceName, attempts, reason, failedCallSid }, 'AI add failure already handled; ignoring duplicate');
      return;
    }
    if (reason === 'participant_add_failed') {
      recordEvent({ type: 'agent.add_failed', conferenceName, externalCustomerId: context.externalCustomerId, data: { attempt: attempts, reason } });
    }
    if (attempts < MAX_AGENT_ATTEMPTS) {
      log.warn({ conferenceName, conferenceSid, reason, attempts }, 'AI agent failed to join; retrying');
      await add(conferenceName, conferenceSid);
      return;
    }

    log.error(
      { conferenceName, conferenceSid, reason, attempts },
      'AI agent failed to join after max attempts; ending customer leg',
    );
    try {
      // conferenceName is the customer leg's CallSid.
      await twilioClient.calls(conferenceName).update({ twiml: hangupTwiml(AGENT_UNAVAILABLE_MESSAGE, config.say) });
      recordEvent({ type: 'agent.gave_up', callSid: conferenceName, conferenceName, externalCustomerId: context.externalCustomerId, data: { attempts, reason } });
      log.info({ conferenceName }, 'Customer redirected to apology and hangup');
    } catch (err) {
      log.error({ err, conferenceName }, 'Failed to redirect customer after AI join failure');
    }
  }

  /** Drop the per-call failure bookkeeping (on conference-end). */
  function forget(conferenceName: string): void {
    handledFailures.delete(conferenceName);
  }

  return { add, handleAddFailure, forget };
}

export type AgentParticipantManager = ReturnType<typeof createAgentParticipantManager>;
