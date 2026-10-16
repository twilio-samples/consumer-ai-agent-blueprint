/**
 * Leave the call: the AI says a parting line and drops off, and the call carries
 * on without it (e.g. the business and a bridged consumer keep talking).
 *
 * Two entry points over one implementation (`.utils/leave-call.ts`):
 *   - HTTP:  POST /functions/leave-call  { "conferenceName": "CA...", "farewell"?: "..." }
 *            for testing / external orchestration (API-key protected)
 *   - TAC tool: `createLeaveCallTool(twilioClient, voiceChannel)` - `leave_call`, for an LLM
 *
 * The DEMO trigger in conference/status.ts calls leaveCall() when a bridged
 * consumer answers.
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Twilio } from 'twilio';
import { defineTool, type VoiceChannel } from 'twilio-agent-connect';
import { z } from 'zod';
import type { CustomRouteModule, RouteContext } from '../../types.js';
import { DEFAULT_LEAVE_CALL_FAREWELL, leaveCall } from './.utils/leave-call.js';

export const LEAVE_CALL_PATH = '/functions/leave-call';

export { leaveCall } from './.utils/leave-call.js';

const bodySchema = z
  .object({ conferenceName: z.string().trim().regex(/^CA[0-9a-f]{32}$/i), farewell: z.string().trim().min(1).max(500).optional() })
  .strict();

function registerRoute(app: FastifyInstance, { twilioClient, voiceChannel }: RouteContext): void {
  app.post(LEAVE_CALL_PATH, { config: { requireApiKey: true } }, async (request: FastifyRequest<{ Body: unknown }>, reply) => {
    const parsed = bodySchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ status: 'failed', error: 'conferenceName must be a CallSid (CA...); farewell optional' });
    }
    const result = await leaveCall(twilioClient, voiceChannel, parsed.data.conferenceName, parsed.data.farewell);
    if (!result.ok) return reply.code(result.status).send({ status: 'failed', error: result.reason });
    return reply.code(200).send({ status: 'leaving', agentCallSid: result.agentCallSid });
  });
}

/** TAC tool for an LLM. Register it alongside the others in src/agent/tools.ts. */
export function createLeaveCallTool(twilioClient: Twilio, voiceChannel: VoiceChannel) {
  return defineTool<{ conferenceName: string; farewell?: string }, Record<string, unknown>>(
    'leave_call',
    'Leave the call yourself while the others carry on talking, e.g. once the person you represent has joined ' +
      'and can speak to the business directly. Only works if someone besides the business is on the call. ' +
      'Pass a short farewell; it is spoken before you leave. Do not say anything after calling this.',
    {
      type: 'object',
      properties: {
        conferenceName: { type: 'string', description: 'The conferenceName from your call context.' },
        farewell: { type: 'string', description: `What to say before leaving. Default: "${DEFAULT_LEAVE_CALL_FAREWELL}"` },
      },
      required: ['conferenceName'],
    },
    async ({ conferenceName, farewell }) => {
      const result = await leaveCall(twilioClient, voiceChannel, conferenceName, farewell);
      return result.ok ? { success: true, status: 'leaving_call' } : { success: false, error: result.reason };
    },
  );
}

export const leaveCallRoutes: CustomRouteModule = {
  name: 'leave-call',
  register(app, ctx) {
    registerRoute(app, ctx);
  },
};
