/**
 * Scenario 1 (on-behalf-of): manage the customer's own number as a Twilio
 * Verified Caller ID (Outgoing Caller ID), with a TTL we enforce ourselves.
 *
 *   ensureVerified()  - verified & unexpired  -> extend TTL, ready
 *                       on the account already (21450) -> adopt, set TTL, ready
 *                       verification in progress -> return the same code
 *                       otherwise -> start a validation request -> pending (code)
 *   handleValidationCallback() - Twilio's StatusCallback: success -> verified
 *   removeExpired()   - sweeper: delete expired caller IDs from the account
 *
 * The validation flow: Twilio returns a 6-digit code, then CALLS the number.
 * The user answers and types the code on the keypad. Twilio then posts
 * VerificationStatus=success|failed to our callback.
 */
import type { Twilio } from 'twilio';
import { verifiedCallerIds, type VerifiedCallerId } from '../../../db/caller-id-inventory.js';
import { recordEvent } from '../../../db/events.js';
import { createChildLogger } from '../../../logger/index.js';

const log = createChildLogger('verified-caller-id');

/** Twilio: "Phone number already validated on your account". */
const ALREADY_VALIDATED = 21450;

/** How long a pending verification is reused before we start a new one (Twilio's call is short-lived). */
const PENDING_REUSE_MS = 10 * 60 * 1000;

export type EnsureVerifiedResult =
  | { state: 'ready'; phoneNumber: string; expiresAt: string; how: 'verified' | 'extended' | 'adopted' }
  | { state: 'pending'; phoneNumber: string; validationCode: string; how: 'started' | 'in_progress' }
  | { state: 'error'; reason: string };

export interface VerifiedCallerIdDeps {
  twilioClient: Twilio;
  ttlDays: number;
  statusCallbackUrl: string;
}

const expiryFrom = (ttlDays: number) => new Date(Date.now() + ttlDays * 24 * 60 * 60 * 1000).toISOString();

async function findAccountCallerIdSid(twilioClient: Twilio, phoneNumber: string): Promise<string | null> {
  const [existing] = await twilioClient.outgoingCallerIds.list({ phoneNumber, limit: 1 });
  return existing?.sid ?? null;
}

export async function ensureVerified(
  { twilioClient, ttlDays, statusCallbackUrl }: VerifiedCallerIdDeps,
  externalCustomerId: string,
  phoneNumber: string,
): Promise<EnsureVerifiedResult> {
  const record = verifiedCallerIds.get(externalCustomerId);
  const sameNumber = record?.phoneNumber === phoneNumber;

  // 1. Already verified and unexpired -> "reset" the TTL.
  if (record && sameNumber && record.status === 'verified' && record.expiresAt && new Date(record.expiresAt) > new Date()) {
    // First use after the verification call completed reports 'verified'; later uses 'extended'.
    const firstUse = !record.grantedSinceVerified;
    const expiresAt = expiryFrom(ttlDays);
    verifiedCallerIds.markVerified(externalCustomerId, phoneNumber, record.outgoingCallerIdSid, expiresAt, true);
    log.info({ externalCustomerId, expiresAt, firstUse }, 'Verified caller ID ready; TTL reset');
    return { state: 'ready', phoneNumber, expiresAt, how: firstUse ? 'verified' : 'extended' };
  }

  // 2. Verification already running -> don't start a second Twilio call.
  if (
    record &&
    sameNumber &&
    record.status === 'pending' &&
    record.validationCode &&
    Date.now() - new Date(record.requestedAt).getTime() < PENDING_REUSE_MS
  ) {
    log.info({ externalCustomerId }, 'Verification already in progress; returning existing code');
    return { state: 'pending', phoneNumber, validationCode: record.validationCode, how: 'in_progress' };
  }

  // 3. Start verification (or adopt if the account already has the number).
  try {
    const request = await twilioClient.validationRequests.create({
      phoneNumber,
      friendlyName: `on-behalf-of:${externalCustomerId}`.slice(0, 64),
      statusCallback: statusCallbackUrl,
      statusCallbackMethod: 'POST',
    });
    verifiedCallerIds.markPending(externalCustomerId, phoneNumber, request.callSid, request.validationCode);
    log.info({ externalCustomerId, validationCallSid: request.callSid }, 'Caller ID verification started');
    return { state: 'pending', phoneNumber, validationCode: request.validationCode, how: 'started' };
  } catch (err) {
    const code = (err as { code?: number }).code;
    if (code === ALREADY_VALIDATED) {
      // Verified on the account (another customer, manual, or our record was lost).
      const sid = await findAccountCallerIdSid(twilioClient, phoneNumber).catch(() => null);
      const expiresAt = expiryFrom(ttlDays);
      verifiedCallerIds.markVerified(externalCustomerId, phoneNumber, sid, expiresAt, true);
      log.info({ externalCustomerId, outgoingCallerIdSid: sid, expiresAt }, 'Number already verified on account; adopted');
      return { state: 'ready', phoneNumber, expiresAt, how: 'adopted' };
    }
    log.error({ err, externalCustomerId }, 'Caller ID validation request failed');
    return { state: 'error', reason: `validation_request_failed${code ? `:${code}` : ''}` };
  }
}

/** Twilio StatusCallback for a validation call. Returns the updated record, if any. */
export function handleValidationCallback(form: Record<string, string | undefined>, ttlDays: number): VerifiedCallerId | undefined {
  const callSid = form.CallSid;
  const record = callSid ? verifiedCallerIds.findByValidationCall(callSid) : undefined;
  if (!record) {
    log.warn({ callSid }, 'Validation callback for unknown call');
    return undefined;
  }
  if (record.status !== 'pending') {
    // Released (or superseded) while the call was in progress: ignore.
    log.warn({ callSid, status: record.status }, 'Validation callback for a record that is no longer pending; ignoring');
    return record;
  }
  recordEvent({
    type: 'verification.result',
    callSid,
    externalCustomerId: record.externalCustomerId,
    toNumber: record.phoneNumber,
    data: { status: form.VerificationStatus },
  });
  if (form.VerificationStatus === 'success') {
    verifiedCallerIds.markVerified(record.externalCustomerId, record.phoneNumber, form.OutgoingCallerIdSid ?? null, expiryFrom(ttlDays));
    log.info({ externalCustomerId: record.externalCustomerId, outgoingCallerIdSid: form.OutgoingCallerIdSid }, 'Caller ID verified');
  } else {
    verifiedCallerIds.markFailed(record.externalCustomerId, `verification_${form.VerificationStatus ?? 'unknown'}`);
    log.warn({ externalCustomerId: record.externalCustomerId, status: form.VerificationStatus }, 'Caller ID verification failed');
  }
  return verifiedCallerIds.get(record.externalCustomerId);
}

export type RemovalOutcome = 'removed' | 'kept_in_use_by_other' | 'already_absent' | 'failed';

/**
 * Remove one customer's verified caller ID from the Twilio account and close
 * our record. A number still relied on by another customer (same phone,
 * unexpired) stays on the account; only this customer's record is closed.
 */
export async function removeCallerId(twilioClient: Twilio, record: VerifiedCallerId): Promise<RemovalOutcome> {
  if (verifiedCallerIds.isInUseByOther(record.phoneNumber, record.externalCustomerId)) {
    verifiedCallerIds.markRemoved(record.externalCustomerId, 'kept_on_account_in_use_by_other_customer');
    return 'kept_in_use_by_other';
  }
  try {
    const sid = record.outgoingCallerIdSid ?? (await findAccountCallerIdSid(twilioClient, record.phoneNumber));
    if (sid) await twilioClient.outgoingCallerIds(sid).remove();
    verifiedCallerIds.markRemoved(record.externalCustomerId);
    log.info({ externalCustomerId: record.externalCustomerId, outgoingCallerIdSid: sid }, 'Caller ID removed from account');
    return 'removed';
  } catch (err) {
    // 20404: already gone from the account - still close our record.
    if ((err as { code?: number }).code === 20404) {
      verifiedCallerIds.markRemoved(record.externalCustomerId, 'already_absent_on_account');
      return 'already_absent';
    }
    log.error({ err, externalCustomerId: record.externalCustomerId }, 'Failed to remove caller ID; will retry');
    return 'failed';
  }
}

/** Sweeper: remove every caller ID whose TTL has passed. Returns how many left the account. */
export async function removeExpired(twilioClient: Twilio): Promise<number> {
  let removed = 0;
  for (const record of verifiedCallerIds.listExpired()) {
    if ((await removeCallerId(twilioClient, record)) === 'removed') removed++;
  }
  return removed;
}
