/**
 * Bridge the primary user (the external customer the agent acts for) into the
 * agent's live conference: the "human escalation" step.
 *
 * Inputs are deliberately minimal: only the conference name. Everything else
 * is derived server-side so neither an HTTP caller nor an LLM tool call can
 * point the bridge at an arbitrary number:
 *   conferenceName -> call context (externalCustomerId, scenario, our number)
 *   externalCustomerId -> onboarding_users.phone_number   (who to dial)
 *   scenario -> the caller ID shown to them                (bridgeCallerId below)
 *
 * Caller ID per scenario. Never the user's own number: you can't call someone
 * from their own number.
 *   2 business-with-proxy -> the leased number (expected to carry the AI company's CNAM)
 *   3 business-one-way    -> the one-way number this call is using
 *   4 unique              -> the user's dedicated number (one they'll recognise)
 *   1 on-behalf-of        -> a one-way pool number (the call itself uses their own number)
 */
import type { Twilio } from 'twilio';
import { callContextCache, type CallContext } from '../../../../cache/call-context-cache.js';
import { dedicatedNumbers, leasedPool, oneWayPool } from '../../../../db/caller-id-inventory.js';
import { onboardingUsers } from '../../../../db/onboarding-users.js';
import { recordEvent } from '../../../../db/events.js';
import { createChildLogger } from '../../../../logger/index.js';
import { leastRecentlyUsed } from '../../../caller-id/selection/.utils/selectors.js';

const log = createChildLogger('bridge-primary-user');

export const PRIMARY_USER_LABEL = 'primary-user';

export type BridgeResult =
  | { ok: true; participantCallSid: string; dialed: string; callerId: string }
  | { ok: false; status: number; reason: string };

type CallerIdChoice = { ok: true; callerId: string; leaseId?: string } | { ok: false; status: number; reason: string };

/** Which of our numbers to show the primary user, per scenario (see the table above). */
function bridgeCallerId(context: CallContext): CallerIdChoice {
  switch (context.callerIdScenario) {
    case 'business-with-proxy': {
      const lease = context.leaseId ? leasedPool.get(context.leaseId) : undefined;
      if (!lease || lease.status !== 'active') return { ok: false, status: 409, reason: 'lease_not_active' };
      return { ok: true, callerId: lease.poolNumber, leaseId: lease.leaseId };
    }
    case 'business-one-way': {
      const ours = context.twilioPhoneNumber;
      if (!ours || !oneWayPool.isPoolNumber(ours)) return { ok: false, status: 409, reason: 'one_way_number_unknown' };
      return { ok: true, callerId: ours };
    }
    case 'unique': {
      const dedicated = context.externalCustomerId ? dedicatedNumbers.getAssigned(context.externalCustomerId) : undefined;
      if (!dedicated) return { ok: false, status: 409, reason: 'dedicated_number_not_assigned' };
      return { ok: true, callerId: dedicated.phoneNumber };
    }
    case 'on-behalf-of': {
      const choice = leastRecentlyUsed(oneWayPool.listActive(), '');
      if (!choice) return { ok: false, status: 503, reason: 'one_way_pool_empty' };
      oneWayPool.recordUse(choice.phoneNumber);
      return { ok: true, callerId: choice.phoneNumber };
    }
    default:
      return { ok: false, status: 409, reason: 'call_has_no_caller_id_scenario' };
  }
}

/**
 * Conferences with a bridge being dialled right now. Together with the
 * `primaryUserBridgeRequestedAt` flag this makes the claim atomic within the
 * process: the check and the claim happen with no await in between.
 */
const claiming = new Set<string>();

export async function bridgePrimaryUser(
  twilioClient: Twilio,
  conferenceName: string,
  statusCallbackUrl?: string,
): Promise<BridgeResult> {
  const context = await callContextCache.get(conferenceName);
  if (!context) return { ok: false, status: 404, reason: 'conference_not_found' };
  if (!context.conferenceSid) return { ok: false, status: 409, reason: 'conference_not_started' };
  if (!context.externalCustomerId) return { ok: false, status: 409, reason: 'call_not_bound_to_customer' };

  const user = onboardingUsers.get(context.externalCustomerId);
  if (!user) return { ok: false, status: 409, reason: 'customer_not_onboarded' };

  // Never dial the business back into its own call.
  if (user.phoneNumber === context.externalPhoneNumber) {
    return { ok: false, status: 409, reason: 'invalid_primary_user_number' };
  }

  const choice = bridgeCallerId(context);
  if (!choice.ok) return choice;
  const { callerId, leaseId } = choice;
  // Never show the user their own number, or dial one of our numbers.
  if (user.phoneNumber === callerId) return { ok: false, status: 409, reason: 'invalid_primary_user_number' };

  // At most once per call, whoever calls this (an LLM tool call, the HTTP route, a retry). Claim the flag
  // BEFORE dialling so two quick calls can't both dial; it's cleared if this dial fails, or later by
  // bridge-outcome.ts when the user's leg fails, so the business can ask again.
  const latest = await callContextCache.get(conferenceName);
  if (latest?.primaryUserBridgeRequestedAt || claiming.has(conferenceName)) {
    return { ok: false, status: 409, reason: 'bridge_already_requested' };
  }
  claiming.add(conferenceName);

  log.info(
    {
      conferenceName,
      conferenceSid: context.conferenceSid,
      externalCustomerId: context.externalCustomerId,
      scenario: context.callerIdScenario,
      callerId,
    },
    'Bridging primary user into conference',
  );

  try {
    await callContextCache.patch(conferenceName, { primaryUserBridgeRequestedAt: new Date().toISOString() });
    const participant = await twilioClient.conferences(context.conferenceSid).participants.create({
      from: callerId,
      to: user.phoneNumber,
      label: PRIMARY_USER_LABEL,
      beep: 'onEnter',
      earlyMedia: true,
      // The consumer hanging up ends the call (once the AI has left, it's just them and the business).
      endConferenceOnExit: true,
      ...(statusCallbackUrl && {
        statusCallback: `${statusCallbackUrl}?conferenceName=${encodeURIComponent(conferenceName)}`,
        statusCallbackMethod: 'POST',
        statusCallbackEvent: ['answered', 'completed'],
      }),
    });
    if (leaseId) leasedPool.touch(leaseId, { lastBridgeAt: new Date().toISOString() });
    recordEvent({
      type: 'bridge.requested',
      callSid: participant.callSid,
      conferenceName,
      externalCustomerId: context.externalCustomerId,
      fromNumber: callerId,
      toNumber: user.phoneNumber,
      leaseId,
      data: { scenario: context.callerIdScenario },
    });
    log.info({ conferenceName, participantCallSid: participant.callSid }, 'Primary user participant created');
    return { ok: true, participantCallSid: participant.callSid, dialed: user.phoneNumber, callerId };
  } catch (err) {
    log.error({ err, conferenceName }, 'Failed to bridge primary user');
    await callContextCache.patch(conferenceName, { primaryUserBridgeRequestedAt: undefined }); // let them ask again
    return { ok: false, status: 502, reason: 'participant_create_failed' };
  } finally {
    claiming.delete(conferenceName);
  }
}
