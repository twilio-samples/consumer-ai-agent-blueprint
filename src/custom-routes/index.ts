/**
 * Registry of custom route modules loaded by `src/index.ts`.
 *
 *   conference/                     Twilio webhooks for conference-mode calls
 *   functions/place-outbound-call/  API to start an outbound call (+ its status callback)
 *   onboarding/                     user onboarding checks (OTP, identity match, SIM swap)
 *   common/.utils/                  shared helpers (signature + API key auth, TwiML)
 *
 * To add a feature: create `src/custom-routes/<feature>/index.ts` exporting a
 * `CustomRouteModule` and append it here. Route auth is declarative:
 *   - `config: { twilioWebhook: true }`  -> X-Twilio-Signature validation
 *   - `config: { requireApiKey: true }`  -> Authorization: Bearer <FUNCTIONS_API_KEY>
 */
import { conferenceRoutes } from './conference/index.js';
import { placeOutboundCallRoutes } from './functions/place-outbound-call/index.js';
import { onboardingRoutes } from './onboarding/index.js';
import type { CustomRouteModule } from './types.js';

export const customRoutes: CustomRouteModule[] = [conferenceRoutes, placeOutboundCallRoutes, onboardingRoutes];

export type { CustomRouteModule, RouteContext } from './types.js';
