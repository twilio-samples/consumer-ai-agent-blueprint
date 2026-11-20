/**
 * API key auth for custom routes that WE call (not Twilio), e.g.
 * `/functions/place-outbound-call`.
 *
 * Routes opt in with `config: { requireApiKey: true }`; `src/index.ts` attaches
 * this preHandler to every such route. Clients send:
 *
 *   Authorization: Bearer <DASHBOARD_API_KEY>
 *
 * Fails closed: if DASHBOARD_API_KEY is unset, protected routes return 503.
 * These routes are reachable through your public tunnel, and an open
 * "place a call" endpoint would let anyone dial out on your Twilio number.
 */
import { timingSafeEqual } from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { createChildLogger } from '../../../logger/index.js';

const log = createChildLogger('api-key-auth');

declare module 'fastify' {
  interface FastifyContextConfig {
    /** Set to `true` on a route to require `Authorization: Bearer <DASHBOARD_API_KEY>`. */
    requireApiKey?: boolean;
  }
}

function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

export function createApiKeyValidator(apiKey: string | undefined) {
  if (!apiKey) {
    log.warn('DASHBOARD_API_KEY is not set - API-key protected routes will reject every request');
  }

  return async function validateApiKey(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    if (!apiKey) {
      await reply.code(503).send({ error: 'DASHBOARD_API_KEY is not configured' });
      return;
    }

    const header = request.headers.authorization;
    const token = header?.startsWith('Bearer ') ? header.slice('Bearer '.length).trim() : undefined;

    if (!token || !safeEqual(token, apiKey)) {
      log.warn({ route: request.routeOptions.url, hasToken: !!token }, 'Rejected request: invalid API key');
      await reply.code(401).send({ error: 'Unauthorized' });
      return;
    }

    log.debug({ route: request.routeOptions.url }, 'API key valid');
  };
}
