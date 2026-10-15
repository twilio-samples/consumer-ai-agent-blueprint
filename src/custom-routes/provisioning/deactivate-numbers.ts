/**
 * POST /provisioning/pools/:pool/numbers/deactivate - take numbers out of a pool
 * AND release them from the Twilio account, so they stop being billed.
 *
 *   :pool = leased | one-way
 *   { "phoneNumbers": ["+13125550100", "+13125550101"] }
 *
 * Numbers still in use are skipped, never released (see .utils/pool-usage.ts):
 *   leased  - an active lease
 *   one-way - on a call, or a granted selection that can still place calls
 *
 * 200 { results: [ { phoneNumber, outcome: released | already_absent | in_use | not_in_pool | failed, ... } ] }
 * This can't be undone: a released number may not be available to buy back.
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { createChildLogger } from '../../logger/index.js';
import type { RouteContext } from '../types.js';
import { POOL_NAMES, releasePoolNumber } from './.utils/numbers.js';
import { PROVISIONING_PATHS } from './.utils/paths.js';
import { listPool } from './.utils/pool-usage.js';

const log = createChildLogger('provisioning-deactivate');

const E164 = /^\+[1-9]\d{6,14}$/;
const paramsSchema = z.object({ pool: z.enum(POOL_NAMES) });
const bodySchema = z
  .object({ phoneNumbers: z.array(z.string().trim().regex(E164, 'phoneNumbers must be E.164')).min(1).max(50) })
  .strict();

type Result =
  | { phoneNumber: string; outcome: 'released' | 'already_absent' }
  | { phoneNumber: string; outcome: 'in_use'; inUse: string[] }
  | { phoneNumber: string; outcome: 'not_in_pool' | 'failed'; error?: string };

export function registerDeactivateNumbersRoute(app: FastifyInstance, { config, twilioClient }: RouteContext): void {
  app.post(
    PROVISIONING_PATHS.deactivateNumbers,
    { config: { requireApiKey: true } },
    async (request: FastifyRequest<{ Params: unknown; Body: unknown }>, reply) => {
      const params = paramsSchema.safeParse(request.params);
      if (!params.success) return reply.code(404).send({ status: 'failed', error: 'unknown_pool', pools: POOL_NAMES });
      const parsed = bodySchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({
          status: 'failed',
          error: 'invalid_request',
          issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
        });
      }
      const { pool } = params.data;
      const requested = [...new Set(parsed.data.phoneNumbers)];
      log.info({ pool, phoneNumbers: requested }, 'Deactivate pool numbers requested');

      const results: Result[] = [];
      for (const phoneNumber of requested) {
        // Re-check per number, right before releasing: usage can change between clicks.
        const current = listPool(pool, config.callerId.selectionMaxAgeSeconds).find((n) => n.phoneNumber === phoneNumber);
        if (!current) {
          results.push({ phoneNumber, outcome: 'not_in_pool' });
          continue;
        }
        if (current.inUse.length) {
          results.push({ phoneNumber, outcome: 'in_use', inUse: current.inUse });
          continue;
        }
        const released = await releasePoolNumber(twilioClient, pool, phoneNumber);
        results.push(
          released.outcome === 'failed'
            ? { phoneNumber, outcome: 'failed', error: released.error }
            : { phoneNumber, outcome: released.outcome },
        );
      }

      const done = results.filter((r) => r.outcome === 'released' || r.outcome === 'already_absent').length;
      log.info({ pool, deactivated: done, requested: requested.length }, 'Deactivate pool numbers finished');
      return reply.send({ status: done === requested.length ? 'deactivated' : 'partial', pool, results });
    },
  );
}
