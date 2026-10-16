/**
 * PATCH /caller-id/selection/:selectionId/greetings - change the greetings
 * stored on a granted selection.
 *
 *   { "outboundGreeting": "Hi, it's me again", "inboundGreeting": "" }
 *
 *   - Omit a field to leave it unchanged; "" = silent (the AI waits for the
 *     other side); null = clear it (TAC's default greeting).
 *   - outboundGreeting: used by later calls on this selection that don't pass
 *     their own `params.welcomeGreeting`.
 *   - inboundGreeting (scenarios 2 and 4): also written to the selection's lease
 *     or the customer's dedicated number, where callbacks read it.
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { dedicatedNumbers, leasedPool, selections } from '../../../db/caller-id-inventory.js';
import { createChildLogger } from '../../../logger/index.js';
import type { CustomRouteModule } from '../../types.js';
import { CALLER_ID_PATHS } from '../.utils/paths.js';

const log = createChildLogger('caller-id-selection-greetings');

const greeting = z.string().trim().max(1000).nullable().optional();
const bodySchema = z.object({ outboundGreeting: greeting, inboundGreeting: greeting }).strict();
const paramsSchema = z.object({ selectionId: z.string().regex(/^CS[0-9a-f]{32}$/i) });

function registerRoute(app: FastifyInstance): void {
  app.patch(
    CALLER_ID_PATHS.selectionGreetings,
    { config: { requireApiKey: true } },
    async (request: FastifyRequest<{ Params: unknown; Body: unknown }>, reply) => {
      const params = paramsSchema.safeParse(request.params);
      if (!params.success) return reply.code(400).send({ status: 'failed', error: 'selectionId must be CS...' });
      const parsed = bodySchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return reply.code(400).send({
          status: 'failed',
          error: 'invalid_request',
          issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
        });
      }
      const { selectionId } = params.data;
      const { outboundGreeting, inboundGreeting } = parsed.data;

      const selection = selections.get(selectionId);
      if (!selection) return reply.code(404).send({ status: 'failed', error: 'selection_not_found' });
      if (selection.outcome !== 'granted') {
        return reply.code(409).send({ status: 'failed', error: `selection_not_granted:${selection.outcome}` });
      }
      if (selection.revokedAt) return reply.code(409).send({ status: 'failed', error: 'selection_revoked' });
      if (inboundGreeting !== undefined && selection.type !== 'business-with-proxy' && selection.type !== 'unique') {
        return reply.code(400).send({ status: 'failed', error: 'inboundGreeting only applies to business-with-proxy and unique' });
      }

      selections.setGreetings(selectionId, { outboundGreeting, inboundGreeting });
      if (inboundGreeting !== undefined) {
        if (selection.type === 'business-with-proxy' && selection.leaseId) leasedPool.setInboundGreeting(selection.leaseId, inboundGreeting);
        if (selection.type === 'unique') dedicatedNumbers.setInboundGreeting(selection.externalCustomerId, inboundGreeting);
      }
      log.info(
        { selectionId, outbound: outboundGreeting === undefined ? 'unchanged' : 'set', inbound: inboundGreeting === undefined ? 'unchanged' : 'set' },
        'Selection greetings updated',
      );
      const updated = selections.get(selectionId)!;
      return reply.send({
        status: 'updated',
        selectionId,
        outboundGreeting: updated.outboundGreeting ?? null,
        inboundGreeting: updated.inboundGreeting ?? null,
      });
    },
  );
}

export const callerIdSelectionGreetingsRoutes: CustomRouteModule = {
  name: 'caller-id-selection-greetings',
  register(app) {
    registerRoute(app);
  },
};
