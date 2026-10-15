/**
 * Bridge the primary user into a live call (any caller-ID scenario).
 *
 * Two entry points over one implementation (`.utils/bridge.ts`):
 *   - HTTP:  POST /functions/bridge-primary-user  { "conferenceName": "CA..." }
 *            for testing / external orchestration (API-key protected)
 *   - TAC tool: `createBridgePrimaryUserTool(twilioClient, config)` - a `defineTool`
 *            definition ready to hand to an LLM once one is wired in. The agent
 *            gets `conferenceName` from its call context (getCallContext).
 *
 * Plus the bridged leg's status callback:
 *   - POST /functions/bridge-primary-user/status?conferenceName=CA...  (Twilio webhook)
 *            if the user is busy / doesn't answer / the leg fails, the agent tells
 *            the business (`.utils/bridge-outcome.ts`)
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Twilio } from 'twilio';
import type { AppConfig } from '../../../config.js';
import { publicUrl, type TwilioForm } from '../../common/.utils/twiml.js';
import { defineTool } from 'twilio-agent-connect';
import { z } from 'zod';
import type { CustomRouteModule, RouteContext } from '../../types.js';
import { bridgePrimaryUser } from './.utils/bridge.js';
import { handleBridgeLegStatus } from './.utils/bridge-outcome.js';

export const BRIDGE_PRIMARY_USER_PATH = '/functions/bridge-primary-user';
export const BRIDGE_PRIMARY_USER_STATUS_PATH = '/functions/bridge-primary-user/status';

const statusCallbackUrl = (config: Pick<AppConfig, 'publicDomain'>) => publicUrl(config, BRIDGE_PRIMARY_USER_STATUS_PATH);

const bodySchema = z.object({ conferenceName: z.string().trim().regex(/^CA[0-9a-f]{32}$/i) }).strict();

function registerRoute(app: FastifyInstance, { twilioClient, config }: RouteContext): void {
  app.post(
    BRIDGE_PRIMARY_USER_PATH,
    { config: { requireApiKey: true } },
    async (request: FastifyRequest<{ Body: unknown }>, reply) => {
      const parsed = bodySchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ status: 'failed', error: 'conferenceName must be a CallSid (CA...)' });
      }
      const result = await bridgePrimaryUser(twilioClient, parsed.data.conferenceName, statusCallbackUrl(config));
      if (!result.ok) return reply.code(result.status).send({ status: 'failed', error: result.reason });
      return reply.code(201).send({ status: 'bridging', ...result });
    },
  );
}

function registerStatusRoute(app: FastifyInstance, { voiceChannel }: RouteContext): void {
  app.post(
    BRIDGE_PRIMARY_USER_STATUS_PATH,
    { config: { twilioWebhook: true } },
    async (request: FastifyRequest<{ Body: TwilioForm; Querystring: { conferenceName?: string } }>, reply) => {
      const body = request.body ?? {};
      const conferenceName = request.query.conferenceName;
      if (conferenceName) {
        // Ack Twilio first; speaking into the session runs in the background.
        void handleBridgeLegStatus(voiceChannel, {
          conferenceName,
          callSid: body.CallSid,
          callStatus: body.CallStatus,
          errorCode: body.ErrorCode,
          sipResponseCode: body.SipResponseCode,
          source: 'leg-status',
        });
      }
      return reply.code(200).send('OK');
    },
  );
}

/**
 * TAC tool definition. Register it with your LLM when one is added, e.g.
 *   const tools = [createBridgePrimaryUserTool(twilioClient, config)];
 *   openai.chat.completions.create({ tools: tools.map((t) => t.toOpenAIFormat()), ... })
 */
export function createBridgePrimaryUserTool(twilioClient: Twilio, config: Pick<AppConfig, 'publicDomain'>) {
  return defineTool<{ conferenceName: string }, Record<string, unknown>>(
    'bridge_primary_user',
    'Bring the person you are calling on behalf of into this call. Use only when the business needs to ' +
      'speak to them directly (to authorise something, provide missing information, or prove identity). ' +
      'Tell the business you are connecting them first.',
    {
      type: 'object',
      properties: {
        conferenceName: { type: 'string', description: 'The conferenceName from your call context.' },
      },
      required: ['conferenceName'],
    },
    async ({ conferenceName }) => {
      const result = await bridgePrimaryUser(twilioClient, conferenceName, statusCallbackUrl(config));
      return result.ok ? { success: true, status: 'dialing_primary_user' } : { success: false, error: result.reason };
    },
  );
}

export { handleBridgeLegStatus } from './.utils/bridge-outcome.js';
export { PRIMARY_USER_LABEL } from './.utils/bridge.js';

export const bridgePrimaryUserRoutes: CustomRouteModule = {
  name: 'bridge-primary-user',
  register(app, ctx) {
    registerRoute(app, ctx);
    registerStatusRoute(app, ctx);
  },
};
