/**
 * POST /onboarding/verify-otp - submit the code the user received.
 *
 *   approved -> possession_status = approved
 *   wrong code -> stays pending (user can retry; Verify enforces attempt limits)
 *   expired / too many attempts -> expired / failed (use /onboarding/resend-otp)
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { onboardingUsers } from '../../db/onboarding-users.js';
import { createChildLogger } from '../../logger/index.js';
import type { RouteContext } from '../types.js';
import { checkOtp } from './.utils/checks/possession.js';
import { ONBOARDING_PATHS } from './.utils/paths.js';
import { toResponse } from './.utils/serialize.js';
import { formatIssues, verifyOtpSchema } from './.utils/validation.js';

const log = createChildLogger('onboarding-verify-otp');

export function registerVerifyOtpRoute(app: FastifyInstance, { config, twilioClient }: RouteContext): void {
  app.post(
    ONBOARDING_PATHS.verifyOtp,
    { config: { requireApiKey: true } },
    async (request: FastifyRequest<{ Body: unknown }>, reply) => {
      const parsed = verifyOtpSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ status: 'failed', error: 'invalid_request', issues: formatIssues(parsed.error) });
      }
      const { externalCustomerId, code } = parsed.data;
      const verifyServiceSid = config.onboarding.verifyServiceSid;
      if (!verifyServiceSid) {
        return reply.code(503).send({ status: 'failed', error: 'TWILIO_VERIFY_SERVICE_SID is not configured' });
      }

      const user = onboardingUsers.get(externalCustomerId);
      if (!user) {
        return reply.code(404).send({ status: 'failed', error: 'unknown_customer' });
      }
      if (user.possessionStatus === 'approved') {
        log.info({ externalCustomerId }, 'Possession already approved');
        return reply.code(200).send({ status: 'accepted', user: toResponse(user) });
      }

      let outcome;
      try {
        outcome = await checkOtp(twilioClient, verifyServiceSid, user.phoneNumber, code, user.checkDetails.possession);
      } catch (err) {
        log.error({ err, externalCustomerId }, 'OTP check failed');
        return reply.code(502).send({ status: 'failed', error: 'otp_check_failed', message: (err as Error).message });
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
        log.error({ err, externalCustomerId }, 'Failed to store OTP result');
        return reply.code(500).send({ status: 'failed', error: 'storage_failed' });
      }

      log.info({ externalCustomerId, possession: outcome.status }, 'Possession check updated');
      return reply.code(200).send({ status: 'accepted', user: toResponse(updated) });
    },
  );
}
