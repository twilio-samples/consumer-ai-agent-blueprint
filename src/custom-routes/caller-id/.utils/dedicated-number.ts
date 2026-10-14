/**
 * Scenario 4 (unique): one dedicated number per external customer, bought on
 * demand the first time it's requested and kept until released.
 *
 *   getOrProvision() - already assigned -> return it
 *                      otherwise -> buy a US local voice number, point its
 *                      Voice URL at /twiml, record it as assigned
 *   releaseDedicated() - release the number from the Twilio account and
 *                        retire our record (it costs money every month)
 *
 * There is no reserve pool: the pool starts at 0 and grows with customers.
 */
import type { Twilio } from 'twilio';
import { dedicatedNumbers } from '../../../db/caller-id-inventory.js';
import { createChildLogger } from '../../../logger/index.js';

const log = createChildLogger('dedicated-number');

export interface DedicatedNumberDeps {
  twilioClient: Twilio;
  /** Voice URL for the new number (our /twiml), so inbound calls reach the owner's agent. */
  voiceUrl: string;
  /** Optional area code preference for new numbers. */
  areaCode?: string;
}

export type DedicatedResult =
  | { ok: true; phoneNumber: string; assignedAt: string; how: 'existing' | 'provisioned' }
  | { ok: false; reason: string };

/** US NANP area code = digits 2-4 of +1NXXNXXXXXX. */
const areaCodeOf = (e164: string) => (e164.startsWith('+1') ? e164.slice(2, 5) : null);

/**
 * Purchases in flight, per customer. Two simultaneous requests for the same
 * customer share one purchase instead of buying two numbers.
 */
const inFlight = new Map<string, Promise<DedicatedResult>>();

async function provision(deps: DedicatedNumberDeps, externalCustomerId: string): Promise<DedicatedResult> {
  const { twilioClient, voiceUrl, areaCode } = deps;

  let candidates;
  try {
    candidates = await twilioClient.availablePhoneNumbers('US').local.list({
      voiceEnabled: true,
      excludeAllAddressRequired: true,
      ...(areaCode && { areaCode: Number(areaCode) }),
      limit: 1,
    });
  } catch (err) {
    log.error({ err, externalCustomerId }, 'Number search failed');
    return { ok: false, reason: 'number_search_failed' };
  }
  const candidate = candidates[0];
  if (!candidate) return { ok: false, reason: areaCode ? `no_numbers_available_in_${areaCode}` : 'no_numbers_available' };

  let purchased;
  try {
    purchased = await twilioClient.incomingPhoneNumbers.create({
      phoneNumber: candidate.phoneNumber,
      voiceUrl,
      voiceMethod: 'POST',
      friendlyName: `caller-id-dedicated:${externalCustomerId}`.slice(0, 64),
    });
  } catch (err) {
    log.error({ err, externalCustomerId, phoneNumber: candidate.phoneNumber }, 'Number purchase failed');
    return { ok: false, reason: 'number_purchase_failed' };
  }

  try {
    const assignedAt = dedicatedNumbers.addAssigned({
      phoneNumber: purchased.phoneNumber,
      phoneSid: purchased.sid,
      areaCode: areaCodeOf(purchased.phoneNumber),
      externalCustomerId,
    });
    log.info({ externalCustomerId, phoneNumber: purchased.phoneNumber, phoneSid: purchased.sid }, 'Dedicated number provisioned');
    return { ok: true, phoneNumber: purchased.phoneNumber, assignedAt, how: 'provisioned' };
  } catch (err) {
    // Bought but couldn't record it: give it back rather than leave an orphan we pay for.
    log.error({ err, externalCustomerId, phoneSid: purchased.sid }, 'Could not record dedicated number; releasing it');
    await twilioClient
      .incomingPhoneNumbers(purchased.sid)
      .remove()
      .catch((removeErr: unknown) =>
        log.error({ err: removeErr, phoneSid: purchased.sid }, 'Failed to release orphaned number - remove it manually'),
      );
    // Another request may have assigned one in the meantime (unique constraint).
    const existing = dedicatedNumbers.getAssigned(externalCustomerId);
    return existing
      ? { ok: true, phoneNumber: existing.phoneNumber, assignedAt: existing.assignedAt, how: 'existing' }
      : { ok: false, reason: 'number_record_failed' };
  }
}

export async function getOrProvision(deps: DedicatedNumberDeps, externalCustomerId: string): Promise<DedicatedResult> {
  const existing = dedicatedNumbers.getAssigned(externalCustomerId);
  if (existing) return { ok: true, phoneNumber: existing.phoneNumber, assignedAt: existing.assignedAt, how: 'existing' };

  const pending = inFlight.get(externalCustomerId);
  if (pending) {
    log.info({ externalCustomerId }, 'Dedicated number purchase already in flight; waiting for it');
    return pending;
  }

  const purchase = provision(deps, externalCustomerId).finally(() => inFlight.delete(externalCustomerId));
  inFlight.set(externalCustomerId, purchase);
  return purchase;
}

export type DedicatedReleaseOutcome = 'released' | 'already_absent' | 'failed';

/**
 * Release a customer's dedicated number from the Twilio account and retire
 * our record. Returns the number and what happened, or undefined if they had none.
 */
export async function releaseDedicated(
  twilioClient: Twilio,
  externalCustomerId: string,
): Promise<{ phoneNumber: string; outcome: DedicatedReleaseOutcome } | undefined> {
  const assigned = dedicatedNumbers.getAssigned(externalCustomerId);
  if (!assigned) return undefined;

  try {
    await twilioClient.incomingPhoneNumbers(assigned.phoneSid).remove();
    dedicatedNumbers.retire(assigned.phoneNumber);
    log.info({ externalCustomerId, phoneNumber: assigned.phoneNumber }, 'Dedicated number released from account');
    return { phoneNumber: assigned.phoneNumber, outcome: 'released' };
  } catch (err) {
    // 20404: already gone from the account - still retire our record.
    if ((err as { code?: number }).code === 20404) {
      dedicatedNumbers.retire(assigned.phoneNumber);
      return { phoneNumber: assigned.phoneNumber, outcome: 'already_absent' };
    }
    // Keep it assigned so routing still works; the caller can retry the release.
    log.error({ err, externalCustomerId, phoneNumber: assigned.phoneNumber }, 'Failed to release dedicated number');
    return { phoneNumber: assigned.phoneNumber, outcome: 'failed' };
  }
}
