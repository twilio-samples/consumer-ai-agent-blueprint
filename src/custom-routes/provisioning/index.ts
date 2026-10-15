/**
 * Provisioning: grow and shrink the caller-ID number pools at runtime.
 *
 *   GET  /provisioning/pools                               pools.ts
 *   POST /provisioning/pools/:pool/numbers                 add-numbers.ts         (buys numbers)
 *   POST /provisioning/pools/:pool/numbers/deactivate      deactivate-numbers.ts  (releases them)
 *
 *   :pool = leased (scenario 2) | one-way (scenario 3)
 *
 * Scenario 4 (dedicated) numbers aren't pooled: they're bought per customer by
 * /caller-id/selection and released by /caller-id/release.
 *
 * All routes use `requireApiKey`; they spend money, so they're operator-only.
 * The `npm run provision:pool` script uses the same buy logic (.utils/numbers.ts).
 */
import type { CustomRouteModule } from '../types.js';
import { registerAddNumbersRoute } from './add-numbers.js';
import { registerDeactivateNumbersRoute } from './deactivate-numbers.js';
import { registerPoolsRoute } from './pools.js';

export { PROVISIONING_PATHS } from './.utils/paths.js';

export const provisioningRoutes: CustomRouteModule = {
  name: 'provisioning',
  register(app, ctx) {
    registerPoolsRoute(app, ctx);
    registerAddNumbersRoute(app, ctx);
    registerDeactivateNumbersRoute(app, ctx);
  },
};
