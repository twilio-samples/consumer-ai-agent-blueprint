/**
 * Buy and release pool numbers. Shared by the /provisioning routes and the
 * `npm run provision:pool` script.
 *
 *   buyPoolNumbers()  search -> purchase -> Voice URL = /twiml -> add to the pool
 *   releasePoolNumber() release from the Twilio account -> retire in the pool
 *
 * COST: every number bought is billed monthly until it's released.
 */
import type { Twilio } from 'twilio';
import { leasedPool, oneWayPool, poolNumbers, type PoolName } from '../../../db/caller-id-inventory.js';
import { createChildLogger } from '../../../logger/index.js';

const log = createChildLogger('provisioning');

export const POOL_NAMES = ['leased', 'one-way'] as const satisfies readonly PoolName[];

const REGISTER: Record<PoolName, (n: { phoneNumber: string; phoneSid: string; areaCode: string | null }) => void> = {
  leased: (n) => leasedPool.addNumber(n),
  'one-way': (n) => oneWayPool.addNumber(n),
};

/** Most US/CA (NANP) area codes = digits 2-4 of +1NXXNXXXXXX. */
const areaCodeOf = (e164: string) => (e164.startsWith('+1') ? e164.slice(2, 5) : null);

export interface NumberCriteria {
  /** ISO 3166-1 alpha-2, e.g. US (default), CA, GB. */
  country: string;
  count: number;
  areaCode?: string;
  /** Twilio search: match digits/letters in the number, e.g. "555" or "CAFE". */
  contains?: string;
  /** US/CA: two-letter state or province, e.g. IL. */
  region?: string;
  /** US/CA: city name. */
  locality?: string;
}

export type BuyResult =
  | { ok: true; bought: { phoneNumber: string; phoneSid: string }[]; failed: { phoneNumber: string; error: string }[] }
  | { ok: false; status: number; reason: string; available?: number };

/** What a number search would return, without buying anything. */
export async function searchNumbers(twilioClient: Twilio, c: NumberCriteria) {
  return twilioClient.availablePhoneNumbers(c.country).local.list({
    voiceEnabled: true,
    excludeAllAddressRequired: true,
    ...(c.areaCode && { areaCode: Number(c.areaCode) }),
    ...(c.contains && { contains: c.contains }),
    ...(c.region && { inRegion: c.region }),
    ...(c.locality && { inLocality: c.locality }),
    limit: c.count,
  });
}

export async function buyPoolNumbers(
  twilioClient: Twilio,
  pool: PoolName,
  criteria: NumberCriteria,
  voiceUrl: string,
): Promise<BuyResult> {
  let available;
  try {
    available = await searchNumbers(twilioClient, criteria);
  } catch (err) {
    log.error({ err, pool, criteria }, 'Number search failed');
    const message = (err as { message?: string }).message ?? 'number_search_failed';
    return { ok: false, status: 502, reason: `number_search_failed: ${message}` };
  }
  // All or nothing at the search step: don't buy a partial batch the operator didn't ask for.
  if (available.length < criteria.count) {
    return { ok: false, status: 409, reason: 'not_enough_numbers_available', available: available.length };
  }

  const bought: { phoneNumber: string; phoneSid: string }[] = [];
  const failed: { phoneNumber: string; error: string }[] = [];
  for (const candidate of available) {
    try {
      const purchased = await twilioClient.incomingPhoneNumbers.create({
        phoneNumber: candidate.phoneNumber,
        voiceUrl,
        voiceMethod: 'POST',
        friendlyName: `caller-id-pool:${pool}`,
      });
      REGISTER[pool]({ phoneNumber: purchased.phoneNumber, phoneSid: purchased.sid, areaCode: areaCodeOf(purchased.phoneNumber) });
      bought.push({ phoneNumber: purchased.phoneNumber, phoneSid: purchased.sid });
      log.info({ pool, phoneNumber: purchased.phoneNumber, phoneSid: purchased.sid }, 'Pool number purchased');
    } catch (err) {
      // Someone else may have bought it between search and purchase; carry on with the rest.
      const message = (err as { message?: string }).message ?? 'purchase_failed';
      log.error({ err, pool, phoneNumber: candidate.phoneNumber }, 'Pool number purchase failed');
      failed.push({ phoneNumber: candidate.phoneNumber, error: message });
    }
  }
  return { ok: true, bought, failed };
}

export type ReleaseOutcome = 'released' | 'already_absent' | 'failed';

/**
 * Release a pool number from the Twilio account, then retire it in the pool.
 * The caller must have checked it isn't in use. If Twilio refuses, the number
 * stays in the pool (so nothing references a number we no longer own).
 */
export async function releasePoolNumber(
  twilioClient: Twilio,
  pool: PoolName,
  phoneNumber: string,
): Promise<{ outcome: ReleaseOutcome; error?: string }> {
  const record = poolNumbers.get(pool, phoneNumber);
  if (!record || record.status !== 'active') return { outcome: 'failed', error: 'not_in_pool' };

  try {
    await twilioClient.incomingPhoneNumbers(record.phoneSid).remove();
  } catch (err) {
    // 20404: already gone from the account; still retire our record.
    if ((err as { code?: number }).code !== 20404) {
      log.error({ err, pool, phoneNumber }, 'Failed to release pool number');
      return { outcome: 'failed', error: (err as { message?: string }).message ?? 'release_failed' };
    }
    poolNumbers.retire(pool, phoneNumber);
    log.warn({ pool, phoneNumber }, 'Pool number was already gone from the account; retired');
    return { outcome: 'already_absent' };
  }
  poolNumbers.retire(pool, phoneNumber);
  log.info({ pool, phoneNumber }, 'Pool number released from account and retired');
  return { outcome: 'released' };
}
