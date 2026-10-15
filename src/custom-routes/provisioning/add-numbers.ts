/**
 * POST /provisioning/pools/:pool/numbers - buy numbers into a pool.
 *
 *   :pool = leased | one-way
 *   { "count": 1,              // required, 1-20 (default 1)
 *     "country": "US",         // optional, ISO alpha-2 (default US)
 *     "areaCode": "312",       // optional
 *     "contains": "555",       // optional, digits/letters in the number
 *     "region": "IL",          // optional, US/CA state or province
 *     "locality": "Chicago",   // optional, US/CA city
 *     "dryRun": false }        // optional: search only, buy nothing
 *
 * 201 { bought: [...], failed: [...] }. 409 not_enough_numbers_available buys
 * nothing. COST: each number is billed monthly until released.
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { createChildLogger } from '../../logger/index.js';
import { publicUrl } from '../common/.utils/twiml.js';
import { CONFERENCE_PATHS } from '../conference/.utils/paths.js';
import type { RouteContext } from '../types.js';
import { buyPoolNumbers, POOL_NAMES, searchNumbers } from './.utils/numbers.js';
import { PROVISIONING_PATHS } from './.utils/paths.js';

const log = createChildLogger('provisioning-add');

const paramsSchema = z.object({ pool: z.enum(POOL_NAMES) });

const blankToUndefined = (v: unknown) => (typeof v === 'string' && v.trim() === '' ? undefined : v);

const bodySchema = z
  .object({
    count: z.coerce.number().int().min(1).max(20).default(1),
    country: z.preprocess(blankToUndefined, z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/, 'country must be ISO alpha-2').default('US')),
    areaCode: z.preprocess(blankToUndefined, z.string().trim().regex(/^\d{3}$/, 'areaCode must be 3 digits').optional()),
    contains: z.preprocess(blankToUndefined, z.string().trim().regex(/^[0-9A-Za-z*]{2,16}$/, 'contains: 2-16 digits/letters').optional()),
    region: z.preprocess(blankToUndefined, z.string().trim().max(32).optional()),
    locality: z.preprocess(blankToUndefined, z.string().trim().max(64).optional()),
    dryRun: z.boolean().default(false),
  })
  .strict();

export function registerAddNumbersRoute(app: FastifyInstance, { config, twilioClient }: RouteContext): void {
  app.post(
    PROVISIONING_PATHS.addNumbers,
    { config: { requireApiKey: true } },
    async (request: FastifyRequest<{ Params: unknown; Body: unknown }>, reply) => {
      const params = paramsSchema.safeParse(request.params);
      if (!params.success) return reply.code(404).send({ status: 'failed', error: 'unknown_pool', pools: POOL_NAMES });
      const parsed = bodySchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return reply.code(400).send({
          status: 'failed',
          error: 'invalid_request',
          issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
        });
      }
      const { pool } = params.data;
      const { dryRun, ...criteria } = parsed.data;
      log.info({ pool, ...criteria, dryRun }, 'Add pool numbers requested');

      if (dryRun) {
        const found = await searchNumbers(twilioClient, criteria).catch((err: unknown) => {
          log.error({ err, pool }, 'Dry-run search failed');
          return undefined;
        });
        if (!found) return reply.code(502).send({ status: 'failed', error: 'number_search_failed' });
        return reply.send({
          status: 'dry_run',
          pool,
          available: found.map((n) => ({ phoneNumber: n.phoneNumber, locality: n.locality, region: n.region })),
        });
      }

      const result = await buyPoolNumbers(twilioClient, pool, criteria, publicUrl(config, CONFERENCE_PATHS.callerTwiml));
      if (!result.ok) {
        return reply.code(result.status).send({ status: 'failed', error: result.reason, available: result.available });
      }
      log.info({ pool, bought: result.bought.length, failed: result.failed.length }, 'Pool numbers added');
      const { bought, failed } = result;
      return reply.code(bought.length ? 201 : 502).send({ status: bought.length ? 'added' : 'failed', pool, bought, failed });
    },
  );
}
