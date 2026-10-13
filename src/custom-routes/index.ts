/**
 * Registry of custom route modules loaded by `src/index.ts`.
 *
 * To add a feature: create `src/custom-routes/<feature>/index.ts` exporting a
 * `CustomRouteModule` and append it here. Mark Twilio-facing routes with
 * `config: { twilioWebhook: true }` to get signature validation.
 */
import { conferenceRoutes } from './conference/index.js';
import type { CustomRouteModule } from './types.js';

export const customRoutes: CustomRouteModule[] = [conferenceRoutes];

export type { CustomRouteModule, RouteContext } from './types.js';
