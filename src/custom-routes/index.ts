/**
 * Registry of custom route modules loaded by `src/index.ts`.
 *
 *   conference/                     Twilio webhooks for conference-mode calls
 *   functions/place-outbound-call/  API to start an outbound call (+ its status callback)
 *   onboarding/                     user onboarding checks (OTP, identity match, SIM swap)
 *   caller-id/selection/            pick a caller ID per scenario (leased / one-way / dedicated)
 *   caller-id/release/              release the number(s) held for an external customer
 *   caller-id/selection-greetings/  change a selection's stored welcome greetings
 *   caller-id/verification-status/  Twilio callback for on-behalf-of caller ID verification
 *   functions/bridge-primary-user/  add the end user to a live call (+ TAC tool)
 *   functions/end-call/             AI hangs up, ending the call (+ TAC tool)
 *   functions/leave-call/           AI drops off, the call carries on (+ TAC tool)
 *   provisioning/                   grow / shrink the leased and one-way number pools
 *   dashboard/                      operator UI at /dashboard + read-only reporting APIs
 *   common/.utils/                  shared helpers (signature + API key auth, TwiML)
 *
 * To add a feature: create `src/custom-routes/<feature>/index.ts` exporting a
 * `CustomRouteModule` and append it here. Route auth is declarative:
 *   - `config: { twilioWebhook: true }`  -> X-Twilio-Signature validation
 *   - `config: { requireApiKey: true }`  -> Authorization: Bearer <DASHBOARD_API_KEY>
 */
import { conferenceRoutes } from './conference/index.js';
import { dashboardRoutes } from './dashboard/index.js';
import { bridgePrimaryUserRoutes } from './functions/bridge-primary-user/index.js';
import { endCallRoutes } from './functions/end-call/index.js';
import { leaveCallRoutes } from './functions/leave-call/index.js';
import { callerIdReleaseRoutes } from './caller-id/release/index.js';
import { callerIdSelectionRoutes } from './caller-id/selection/index.js';
import { callerIdSelectionGreetingsRoutes } from './caller-id/selection-greetings/index.js';
import { callerIdVerificationStatusRoutes } from './caller-id/verification-status/index.js';
import { placeOutboundCallRoutes } from './functions/place-outbound-call/index.js';
import { onboardingRoutes } from './onboarding/index.js';
import { provisioningRoutes } from './provisioning/index.js';
import type { CustomRouteModule } from './types.js';

export const customRoutes: CustomRouteModule[] = [
  conferenceRoutes,
  placeOutboundCallRoutes,
  onboardingRoutes,
  callerIdSelectionRoutes,
  callerIdSelectionGreetingsRoutes,
  callerIdReleaseRoutes,
  callerIdVerificationStatusRoutes,
  bridgePrimaryUserRoutes,
  endCallRoutes,
  leaveCallRoutes,
  provisioningRoutes,
  dashboardRoutes,
];

export type { CustomRouteModule, RouteContext } from './types.js';
