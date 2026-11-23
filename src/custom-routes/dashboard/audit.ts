/**
 * Audit views:
 *   GET /dashboard/api/audit/selections  every caller-ID decision (incl. denials, releases)
 *   GET /dashboard/api/audit/calls       every place-outbound-call attempt
 *   GET /dashboard/api/audit/leases      active leases (who holds what)
 *   GET /dashboard/api/audit/events      lifecycle events (?type=&customer=&conference=)
 *   GET /dashboard/api/calls/active      calls in progress right now
 *   GET /dashboard/api/traceback         who originated a call, for whom, on what authority
 *                                        (?callSid=  or  ?from=&to=&at=&window=minutes)
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { EVENT_TYPES, events } from '../../db/events.js';
import type { RouteContext } from '../types.js';
import { DASHBOARD_PATHS } from './.utils/paths.js';
import { activeLeases, recentCallAttempts, recentSelections } from './.utils/queries.js';
import { traceback } from './.utils/traceback.js';

type ListQuery = { limit?: string; type?: string; customer?: string; conference?: string };

const limitOf = (q: ListQuery) => Math.min(Math.max(Number(q.limit) || 200, 1), 1000);

export function registerAuditRoutes(app: FastifyInstance, _ctx: RouteContext): void {
  const opts = { config: { requireApiKey: true } };

  app.get(DASHBOARD_PATHS.auditSelections, opts, async (req: FastifyRequest<{ Querystring: ListQuery }>) => ({
    selections: recentSelections(limitOf(req.query)),
  }));

  app.get(DASHBOARD_PATHS.auditCalls, opts, async (req: FastifyRequest<{ Querystring: ListQuery }>) => ({
    calls: recentCallAttempts(limitOf(req.query)),
  }));

  app.get(DASHBOARD_PATHS.auditLeases, opts, async () => ({ leases: activeLeases() }));

  app.get(DASHBOARD_PATHS.auditEvents, opts, async (req: FastifyRequest<{ Querystring: ListQuery }>) => ({
    eventTypes: EVENT_TYPES,
    events: events.list({
      type: req.query.type || undefined,
      externalCustomerId: req.query.customer || undefined,
      conferenceName: req.query.conference || undefined,
      limit: limitOf(req.query),
    }),
  }));

  app.get(DASHBOARD_PATHS.activeCalls, opts, async () => ({ calls: events.activeCalls() }));

  app.get(
    DASHBOARD_PATHS.traceback,
    opts,
    async (req: FastifyRequest<{ Querystring: { callSid?: string; from?: string; to?: string; at?: string; window?: string } }>, reply) => {
      const { callSid, from, to, at, window } = req.query;
      try {
        return traceback({
          callSid: callSid || undefined,
          from: from || undefined,
          to: to || undefined,
          at: at || undefined,
          windowMinutes: window ? Number(window) : undefined,
        });
      } catch (err) {
        return reply.code(400).send({ error: (err as Error).message });
      }
    },
  );
}
