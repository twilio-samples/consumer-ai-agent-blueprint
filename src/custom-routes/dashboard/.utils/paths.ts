/**
 * Dashboard paths.
 *   page + app assets: public (no data in them; the app asks for the API key)
 *   api/*:             API-key protected, read-only
 * Writes from the dashboard go through the real product endpoints
 * (/onboarding/*, /caller-id/*, /functions/*), never through here.
 */
export const DASHBOARD_PATHS = {
  page: '/dashboard',
  asset: '/dashboard/app/*',
  /** The interactive architecture page (docs/diagrams), embedded in Guide > Architecture. */
  architecture: '/dashboard/architecture',
  stats: '/dashboard/api/stats',
  users: '/dashboard/api/users',
  auditSelections: '/dashboard/api/audit/selections',
  auditCalls: '/dashboard/api/audit/calls',
  auditLeases: '/dashboard/api/audit/leases',
  auditEvents: '/dashboard/api/audit/events',
  activeCalls: '/dashboard/api/calls/active',
  traceback: '/dashboard/api/traceback',
} as const;
