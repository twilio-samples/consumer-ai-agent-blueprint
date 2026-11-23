/**
 * POST /onboarding/resend-otp - send a new code (optionally on another channel).
 *
 * Within Verify's 10-minute window this resends the same verification; after
 * it, Verify starts a new one. Either way possession goes back to `pending`.
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { onboardingUsers } from '../../db/onboarding-users.js';
import { createChildLogger } from '../../logger/index.js';
import type { RouteContext } from '../types.js';
import { isOtpSendLimit, sendOtp } from './.utils/checks/possession.js';
import { ONBOARDING_PATHS } from './.utils/paths.js';
import { toResponse } from './.utils/serialize.js';
import { formatIssues, resendOtpSchema } from './.utils/validation.js';

const log = createChildLogger('onboarding-resend-otp');

export function registerResendOtpRoute(app: FastifyInstance, { config, twilioClient }: RouteContext): void {
  app.post(
    ONBOARDING_PATHS.resendOtp,
    { config: { requireApiKey: true } },
    async (request: FastifyRequest<{ Body: unknown }>, reply) => {
      const parsed = resendOtpSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ status: 'failed', error: 'invalid_request', issues: formatIssues(parsed.error) });
      }
      const { externalCustomerId } = parsed.data;
      const verifyServiceSid = config.onboarding.verifyServiceSid;
      if (!verifyServiceSid) {
        return reply.code(503).send({ status: 'failed', error: 'TWILIO_VERIFY_SERVICE_SID is not configured' });
      }

      const user = onboardingUsers.get(externalCustomerId);
      if (!user) {
        return reply.code(404).send({ status: 'failed', error: 'unknown_customer' });
      }
      if (user.possessionStatus === 'approved') {
        return reply.code(409).send({ status: 'failed', error: 'possession_already_approved' });
      }

      const channel = parsed.data.otpChannel ?? user.checkDetails.possession?.channel ?? 'sms';
      let outcome;
      try {
        outcome = await sendOtp(twilioClient, verifyServiceSid, user.phoneNumber, channel, user.checkDetails.possession);
      } catch (err) {
        log.error({ err, externalCustomerId }, 'OTP resend failed');
        if (isOtpSendLimit(err)) return reply.code(429).send({ status: 'failed', error: 'otp_rate_limited', message: (err as Error).message });
        return reply.code(502).send({ status: 'failed', error: 'otp_send_failed', message: (err as Error).message });
      }

      const updated = {
        ...user,
        possessionStatus: outcome.status,
        checkDetails: { ...user.checkDetails, possession: outcome.details },
        updatedAt: new Date().toISOString(),
      };
      try {
        onboardingUsers.upsert(updated);
      } catch (err) {
        log.error({ err, externalCustomerId }, 'Failed to store resend result');
        return reply.code(500).send({ status: 'failed', error: 'storage_failed' });
      }

      log.info({ externalCustomerId, channel, sendCount: outcome.details.sendCount }, 'OTP resent');
      return reply.code(200).send({ status: 'accepted', user: toResponse(updated) });
    },
  );
}
