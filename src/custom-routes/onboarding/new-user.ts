/**
 * POST /onboarding/new-user - accept a user, run checks, store the outcome.
 *
 *   caller-id-only:     line type + OTP sent (possession pending); everything else skipped
 *   caller-id-sim-swap: line type + SIM swap + OTP sent, plus identity match if identity
 *                       details are sent; device intel skipped
 *   (trial / full are accepted as old names for these)
 *
 * Inline: the Lookup checks (one request) and the OTP send (~1-2s total).
 * Possession completes later via /onboarding/verify-otp.
 *
 * Re-posting the same externalCustomerId updates the record:
 *   - tier change (e.g. caller-id-only -> caller-id-sim-swap) resets expires_at
 *   - an EXPIRED record is re-onboarded from scratch: expires_at resets and a
 *     new OTP is required (the old possession approval is not reused)
 *   - otherwise an approved possession is kept if the phone number is unchanged
 *
 * Response: 201 { status: "accepted", user } once stored, or an error status
 * with { status: "failed" } if the input was invalid or couldn't be stored.
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { onboardingUsers } from '../../db/onboarding-users.js';
import { createChildLogger } from '../../logger/index.js';
import { releaseAndRevoke } from '../caller-id/.utils/release-numbers.js';
import type { RouteContext } from '../types.js';
import { runDeviceIntelligenceCheck } from './.utils/checks/device-intelligence.js';
import { runLookupChecks } from './.utils/checks/lookup.js';
import { isOtpSendLimit, sendOtp } from './.utils/checks/possession.js';
import { ONBOARDING_PATHS } from './.utils/paths.js';
import { toResponse } from './.utils/serialize.js';
import type { CheckStatus, OnboardingUser } from './.utils/types.js';
import { formatIssues, newUserSchema } from './.utils/validation.js';

const log = createChildLogger('onboarding-new-user');

export function registerNewUserRoute(app: FastifyInstance, { config, twilioClient }: RouteContext): void {
  app.post(
    ONBOARDING_PATHS.newUser,
    { config: { requireApiKey: true } },
    async (request: FastifyRequest<{ Body: unknown }>, reply) => {
      const parsed = newUserSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ status: 'failed', error: 'invalid_request', issues: formatIssues(parsed.error) });
      }
      const input = parsed.data;
      const { externalCustomerId, phoneNumber, tier } = input;
      const verifyServiceSid = config.onboarding.verifyServiceSid;
      if (!verifyServiceSid) {
        return reply.code(503).send({ status: 'failed', error: 'TWILIO_VERIFY_SERVICE_SID is not configured' });
      }

      const existing = onboardingUsers.get(externalCustomerId);
      const now = new Date();
      log.info(
        { externalCustomerId, phoneNumber, tier, existing: !!existing, previousTier: existing?.tier },
        'Onboarding request received',
      );

      // --- Lookup (line type, ownership, SIM swap) ----------------------------
      let lookup;
      try {
        lookup = await runLookupChecks(twilioClient, phoneNumber, tier, input.identity);
      } catch (err) {
        log.error({ err, externalCustomerId }, 'Lookup request failed');
        return reply.code(502).send({ status: 'failed', error: 'lookup_failed', message: (err as Error).message });
      }
      if (!lookup.valid) {
        return reply.code(400).send({
          status: 'failed',
          error: 'invalid_phone_number',
          validationErrors: lookup.details.lookup?.validationErrors,
        });
      }

      // --- Possession (OTP) ---------------------------------------------------
      const expired = !!existing && new Date(existing.expiresAt) <= now;
      const keepApprovedPossession =
        !expired && existing?.possessionStatus === 'approved' && existing.phoneNumber === phoneNumber;
      let possessionStatus: CheckStatus;
      let possessionDetails;
      if (keepApprovedPossession) {
        possessionStatus = 'approved';
        possessionDetails = existing.checkDetails.possession;
        log.info({ externalCustomerId }, 'Possession already approved for this number - not resending OTP');
      } else {
        try {
          const outcome = await sendOtp(twilioClient, verifyServiceSid, phoneNumber, input.otpChannel);
          possessionStatus = outcome.status;
          possessionDetails = outcome.details;
        } catch (err) {
          log.error({ err, externalCustomerId }, 'OTP send failed');
          if (isOtpSendLimit(err)) return reply.code(429).send({ status: 'failed', error: 'otp_rate_limited', message: (err as Error).message });
          return reply.code(502).send({ status: 'failed', error: 'otp_send_failed', message: (err as Error).message });
        }
      }

      const deviceIntel = runDeviceIntelligenceCheck(tier, input.deviceIntelligenceToken);

      // --- Persist --------------------------------------------------------------
      // TTL resets on create and on any tier change (e.g. caller-id-only -> caller-id-sim-swap).
      const resetExpiry = !existing || expired || existing.tier !== tier;
      const expiresAt = resetExpiry
        ? new Date(now.getTime() + config.onboarding.ttlDays * 24 * 60 * 60 * 1000).toISOString()
        : existing.expiresAt;

      const user: OnboardingUser = {
        externalCustomerId,
        phoneNumber,
        tier,
        possessionStatus,
        ownershipStatus: lookup.ownershipStatus,
        simSwapStatus: lookup.simSwapStatus,
        deviceIntelStatus: deviceIntel.status,
        lineType: lookup.lineType,
        lineTypeCarrier: lookup.lineTypeCarrier,
        checkDetails: { ...lookup.details, possession: possessionDetails, deviceIntel: deviceIntel.details },
        termsVersion: input.termsVersion,
        termsAcceptedAt: input.termsAcceptedAt,
        createdAt: existing?.createdAt ?? now.toISOString(),
        updatedAt: now.toISOString(),
        expiresAt,
      };

      try {
        onboardingUsers.upsert(user);
      } catch (err) {
        log.error({ err, externalCustomerId }, 'Failed to store onboarding record');
        return reply.code(500).send({ status: 'failed', error: 'storage_failed' });
      }

      // A new phone number: the old one must stop being presented as this user's caller ID (scenario 1).
      // Release its verified caller ID and revoke the on-behalf-of selections made with it. Other numbers
      // (leases, a dedicated number) aren't tied to the user's phone, so they stay.
      let releasedOnPhoneChange: Awaited<ReturnType<typeof releaseAndRevoke>> | undefined;
      if (existing && existing.phoneNumber !== phoneNumber) {
        try {
          releasedOnPhoneChange = await releaseAndRevoke(twilioClient, externalCustomerId, {
            type: 'on-behalf-of',
            reason: 'phone_number_changed',
          });
        } catch (err) {
          // The record is already updated; the sweeper still removes the old caller ID when its TTL ends.
          log.error({ err, externalCustomerId }, 'Could not release the old caller ID after a phone number change');
        }
      }

      log.info(
        {
          externalCustomerId,
          tier,
          possession: user.possessionStatus,
          ownership: user.ownershipStatus,
          simSwap: user.simSwapStatus,
          deviceIntel: user.deviceIntelStatus,
          lineType: user.lineType,
          expiryReset: resetExpiry,
        },
        existing ? 'Onboarding record updated' : 'Onboarding record created',
      );
      return reply.code(existing ? 200 : 201).send({
        status: 'accepted',
        user: toResponse(user),
        ...(releasedOnPhoneChange?.released.length || releasedOnPhoneChange?.revokedSelections.length
          ? { phoneNumberChanged: { released: releasedOnPhoneChange.released, revokedSelections: releasedOnPhoneChange.revokedSelections } }
          : {}),
      });
    },
  );
}
