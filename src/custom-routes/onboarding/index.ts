/**
 * User onboarding: run identity / possession / fraud checks on a phone number
 * and store what happened. Access decisions are NOT made here - consumers read
 * the stored outcome and decide later.
 *
 *   POST /onboarding/new-user                 new-user.ts
 *   POST /onboarding/verify-otp               verify-otp.ts
 *   POST /onboarding/resend-otp               resend-otp.ts
 *   GET  /onboarding/users/:externalCustomerId get-user.ts
 *   DELETE /onboarding/users/:externalCustomerId delete-user.ts (releases their numbers first)
 *
 * All routes are called by the external AI (not Twilio), so they use
 * `requireApiKey`. See docs/onboarding/ for the API and data model.
 */
import { getDb } from '../../db/index.js';
import type { CustomRouteModule } from '../types.js';
import { registerDeleteUserRoute } from './delete-user.js';
import { registerGetUserRoute } from './get-user.js';
import { registerNewUserRoute } from './new-user.js';
import { registerResendOtpRoute } from './resend-otp.js';
import { registerVerifyOtpRoute } from './verify-otp.js';

export { ONBOARDING_PATHS } from './.utils/paths.js';

export const onboardingRoutes: CustomRouteModule = {
  name: 'onboarding',

  register(app, ctx) {
    // Open + migrate at startup so schema problems fail fast, not on first request.
    getDb();

    registerNewUserRoute(app, ctx);
    registerVerifyOtpRoute(app, ctx);
    registerResendOtpRoute(app, ctx);
    registerGetUserRoute(app, ctx);
    registerDeleteUserRoute(app, ctx);
  },
};
