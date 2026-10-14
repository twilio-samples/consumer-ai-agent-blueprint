/**
 * Possession check: OTP via Twilio Verify (sms or call).
 *
 * Two-step by nature:
 *   sendOtp()  - start a Verification -> status `pending`
 *   checkOtp() - submit the user's code -> `approved` | still `pending` (wrong code)
 *                | `failed` / `expired` (Verify gave up)
 *
 * Verify owns code generation, expiry (10 min default) and attempt limits.
 * Calling sendOtp() again within the window resends the SAME verification,
 * which is how resend works.
 */
import type { Twilio } from 'twilio';
import { createChildLogger } from '../../../../logger/index.js';
import type { CheckDetails, OtpChannel, PossessionStatus } from '../types.js';

const log = createChildLogger('onboarding-possession');

export interface PossessionOutcome {
  status: PossessionStatus;
  details: NonNullable<CheckDetails['possession']>;
}

/** Twilio error codes meaning "this destination can't receive a code". */
const UNDELIVERABLE_CODES = new Set([60200, 60205, 60410, 60600, 60605]);

function twilioError(err: unknown): { code?: number; message: string } {
  const e = err as { code?: number; message?: string };
  return { code: e.code, message: e.message ?? String(err) };
}

export async function sendOtp(
  twilioClient: Twilio,
  verifyServiceSid: string,
  phoneNumber: string,
  channel: OtpChannel,
  previous: CheckDetails['possession'] = {},
): Promise<PossessionOutcome> {
  log.info({ phoneNumber, channel }, 'Sending OTP');
  try {
    const verification = await twilioClient.verify.v2
      .services(verifyServiceSid)
      .verifications.create({ to: phoneNumber, channel });

    log.info({ phoneNumber, channel, verificationSid: verification.sid, status: verification.status }, 'OTP sent');
    return {
      status: 'pending',
      details: {
        verificationSid: verification.sid,
        channel,
        sendCount: (previous.sendCount ?? 0) + 1,
        lastSentAt: new Date().toISOString(),
      },
    };
  } catch (err) {
    const { code, message } = twilioError(err);
    log.warn({ phoneNumber, channel, code, message }, 'OTP send failed');
    // Undeliverable destinations are a data point (unavailable), anything
    // else is an infrastructure error the caller should see.
    if (code && UNDELIVERABLE_CODES.has(code)) {
      return { status: 'unavailable', details: { channel, errorCode: code, errorMessage: message } };
    }
    throw err;
  }
}

export async function checkOtp(
  twilioClient: Twilio,
  verifyServiceSid: string,
  phoneNumber: string,
  code: string,
  previous: CheckDetails['possession'] = {},
): Promise<PossessionOutcome> {
  log.info({ phoneNumber, verificationSid: previous.verificationSid }, 'Checking OTP');
  try {
    const check = await twilioClient.verify.v2
      .services(verifyServiceSid)
      .verificationChecks.create({ to: phoneNumber, code });

    // Verify statuses: pending (wrong code), approved, canceled, max_attempts_reached, deleted, failed, expired
    const status: PossessionStatus =
      check.status === 'approved'
        ? 'approved'
        : check.status === 'pending'
          ? 'pending'
          : check.status === 'expired'
            ? 'expired'
            : 'failed';

    log.info({ phoneNumber, verifyStatus: check.status, status }, 'OTP check result');
    return {
      status,
      details: {
        ...previous,
        verificationSid: check.sid,
        ...(status === 'approved' && { approvedAt: new Date().toISOString() }),
        ...(status !== 'approved' && status !== 'pending' && { errorMessage: `verify_status_${check.status}` }),
      },
    };
  } catch (err) {
    const { code: errorCode, message } = twilioError(err);
    // 20404: no pending verification (expired, already approved, or never sent).
    if (errorCode === 20404) {
      log.warn({ phoneNumber }, 'No pending verification found - treating as expired');
      return { status: 'expired', details: { ...previous, errorCode, errorMessage: message } };
    }
    // 60202: max check attempts reached.
    if (errorCode === 60202) {
      log.warn({ phoneNumber }, 'Max OTP check attempts reached');
      return { status: 'failed', details: { ...previous, errorCode, errorMessage: message } };
    }
    throw err;
  }
}
