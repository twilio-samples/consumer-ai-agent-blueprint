/**
 * Serves the dashboard SPA:
 *   GET /dashboard              index.html
 *   GET /dashboard/app/<file>   the app's ES modules / CSS
 *   GET /dashboard/architecture docs/diagrams/architecture-interactive.html (Guide > Architecture)
 *
 * No build step: the app is plain ES modules using React + htm from a CDN.
 * Files are served from an explicit allow-list only (no path traversal), read
 * from disk on each request so edits show up on refresh during development.
 *
 * The app lives next to this file in `app/`. `npm run build` copies it into
 * `dist/custom-routes/dashboard/app/`, so it resolves the same way under
 * `tsx` (src) and `node` (dist).
 */
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { createChildLogger } from '../../logger/index.js';
import type { RouteContext } from '../types.js';
import { DASHBOARD_PATHS } from './.utils/paths.js';

const log = createChildLogger('dashboard-page');

const APP_DIR = join(dirname(fileURLToPath(import.meta.url)), 'app');

/**
 * The architecture page stays in docs/diagrams (its one source; also linked
 * from the README). Three levels up is the repo root from both
 * src/custom-routes/dashboard and dist/custom-routes/dashboard.
 */
const ARCHITECTURE_PAGE = join(dirname(fileURLToPath(import.meta.url)), '../../../docs/diagrams/architecture-interactive.html');

const CONTENT_TYPES: Record<string, string> = {
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
};

/** Only these may be served. Add new app files here. */
const ALLOWED = new Set([
  'index.html',
  'styles.css',
  'main.js',
  'lib/api.js',
  'lib/format.js',
  'lib/hooks.js',
  'lib/twilio-errors.js',
  'lib/ui.js',
  'components/AuthGate.js',
  'components/Tiles.js',
  'components/Modal.js',
  'tabs/GuideTab.js',
  'tabs/ManagementTab.js',
  'tabs/AuditTab.js',
  'management/UserRow.js',
  'management/AddUserModal.js',
  'management/CallAgainModal.js',
  'management/CallParamsFields.js',
  'management/DestinationWarning.js',
  'tabs/TracebackView.js',
  'management/VerifyOtpModal.js',
  'management/MakeCallModal.js',
  'management/UsersView.js',
  'management/PoolsView.js',
  'management/PoolList.js',
  'management/AddPoolNumbersModal.js',
]);

async function sendFile(reply: FastifyReply, relative: string): Promise<FastifyReply> {
  if (!ALLOWED.has(relative)) return reply.code(404).send({ error: 'not_found' });
  const ext = relative.slice(relative.lastIndexOf('.'));
  try {
    const body = await readFile(join(APP_DIR, relative), 'utf8');
    return reply.header('cache-control', 'no-store').type(CONTENT_TYPES[ext] ?? 'text/plain').send(body);
  } catch (err) {
    log.error({ err, file: relative }, 'Dashboard asset missing');
    return reply.code(404).send({ error: 'not_found' });
  }
}

export function registerPageRoutes(app: FastifyInstance, _ctx: RouteContext): void {
  app.get(DASHBOARD_PATHS.page, (_req, reply) => sendFile(reply, 'index.html'));
  // Public like the page itself: a static diagram with no data in it.
  app.get(DASHBOARD_PATHS.architecture, async (_req, reply) => {
    try {
      const body = await readFile(ARCHITECTURE_PAGE, 'utf8');
      return reply.header('cache-control', 'no-store').type('text/html; charset=utf-8').send(body);
    } catch (err) {
      log.error({ err, file: ARCHITECTURE_PAGE }, 'Architecture page missing');
      return reply.code(404).send({ error: 'not_found' });
    }
  });
  app.get(DASHBOARD_PATHS.asset, (req: FastifyRequest<{ Params: { '*': string } }>, reply) =>
    sendFile(reply, req.params['*']),
  );
}
