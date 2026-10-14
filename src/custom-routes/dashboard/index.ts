/**
 * Operator dashboard: a single-page React app at /dashboard plus read-only
 * reporting APIs under /dashboard/api/*.
 *
 *   page.ts    GET /dashboard, /dashboard/app/*   (public; no data)
 *   stats.ts   GET /dashboard/api/stats            (tiles)
 *   users.ts   GET /dashboard/api/users            (management tab)
 *   audit.ts   GET /dashboard/api/audit/*, /calls/active
 *   app/       the React app (ES modules, no build) - see docs/dashboard.md
 *
 * The app's WRITES (onboard, verify, select a caller ID, place a call,
 * release, delete) call the real product endpoints, so the dashboard
 * exercises exactly what an AI integration would.
 */
import type { CustomRouteModule } from '../types.js';
import { registerAuditRoutes } from './audit.js';
import { registerPageRoutes } from './page.js';
import { registerStatsRoute } from './stats.js';
import { registerUsersRoute } from './users.js';

export { DASHBOARD_PATHS } from './.utils/paths.js';

export const dashboardRoutes: CustomRouteModule = {
  name: 'dashboard',
  register(app, ctx) {
    registerPageRoutes(app, ctx);
    registerStatsRoute(app, ctx);
    registerUsersRoute(app, ctx);
    registerAuditRoutes(app, ctx);
  },
};
