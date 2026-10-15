/**
 * Bridge the primary user (the external customer the agent acts for) into the
 * agent's live conference - the "human escalation" step of scenario 2.
 *
 * Inputs are deliberately minimal: only the conference name. Everything else
 * is derived server-side so neither an HTTP caller nor an LLM tool call can
 * point the bridge at an arbitrary number:
 *   conferenceName -> call context (externalCustomerId, leaseId, conferenceSid)
 *   externalCustomerId -> onboarding_users.phone_number   (who to dial)
 *   leaseId -> lease.poolNumber                           (caller ID to show)
 *
 * Caller ID is the LEASED number, never the user's own number (you can't call
 * someone from their own verified caller ID), and leased numbers are expected
 * to carry the AI company's CNAM branding.
 */
import type { Twilio } from 'twilio';
import { callContextCache } from '../../../../cache/call-context-cache.js';
import { leasedPool } from '../../../../db/caller-id-inventory.js';
import { onboardingUsers } from '../../../../db/onboarding-users.js';
import { recordEvent } from '../../../../db/events.js';
import { createChildLogger } from '../../../../logger/index.js';

const log = createChildLogger('bridge-primary-user');

export const PRIMARY_USER_LABEL = 'primary-user';

export type BridgeResult =
  | { ok: true; participantCallSid: string; dialed: string; callerId: string }
  | { ok: false; status: number; reason: string };

/**
 * @param statusCallbackUrl Where the primary user's leg reports busy / no-answer /
 *   failed, so the agent can tell the business (see ./bridge-outcome.ts).
 */
export async function bridgePrimaryUser(
  twilioClient: Twilio,
  conferenceName: string,
  statusCallbackUrl?: string,
): Promise<BridgeResult> {
  const context = await callContextCache.get(conferenceName);
  if (!context) return { ok: false, status: 404, reason: 'conference_not_found' };
  if (!context.conferenceSid) return { ok: false, status: 409, reason: 'conference_not_started' };
  if (!context.externalCustomerId) return { ok: false, status: 409, reason: 'call_not_bound_to_customer' };
  if (context.callerIdScenario !== 'business-with-proxy' || !context.leaseId) {
    return { ok: false, status: 409, reason: 'bridge_requires_business_with_proxy' };
  }

  const lease = leasedPool.get(context.leaseId);
  if (!lease || lease.status !== 'active') return { ok: false, status: 409, reason: 'lease_not_active' };

  const user = onboardingUsers.get(context.externalCustomerId);
  if (!user) return { ok: false, status: 409, reason: 'customer_not_onboarded' };

  // Never dial the business back into its own call, or the pool number itself.
  if (user.phoneNumber === context.externalPhoneNumber || user.phoneNumber === lease.poolNumber) {
    return { ok: false, status: 409, reason: 'invalid_primary_user_number' };
  }

  log.info(
    { conferenceName, conferenceSid: context.conferenceSid, externalCustomerId: context.externalCustomerId, leaseId: lease.leaseId },
    'Bridging primary user into conference',
  );

  try {
    const participant = await twilioClient.conferences(context.conferenceSid).participants.create({
      from: lease.poolNumber,
      to: user.phoneNumber,
      label: PRIMARY_USER_LABEL,
      beep: 'onEnter',
      earlyMedia: true,
      // The primary user leaving shouldn't end the business call.
      endConferenceOnExit: false,
      ...(statusCallbackUrl && {
        statusCallback: `${statusCallbackUrl}?conferenceName=${encodeURIComponent(conferenceName)}`,
        statusCallbackMethod: 'POST',
        statusCallbackEvent: ['answered', 'completed'],
      }),
    });
    leasedPool.touch(lease.leaseId, { lastBridgeAt: new Date().toISOString() });
    recordEvent({
      type: 'bridge.requested',
      callSid: participant.callSid,
      conferenceName,
      externalCustomerId: context.externalCustomerId,
      fromNumber: lease.poolNumber,
      toNumber: user.phoneNumber,
      leaseId: lease.leaseId,
    });
    log.info({ conferenceName, participantCallSid: participant.callSid }, 'Primary user participant created');
    return { ok: true, participantCallSid: participant.callSid, dialed: user.phoneNumber, callerId: lease.poolNumber };
  } catch (err) {
    log.error({ err, conferenceName }, 'Failed to bridge primary user');
    return { ok: false, status: 502, reason: 'participant_create_failed' };
  }
}
