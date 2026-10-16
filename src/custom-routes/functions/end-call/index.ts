/**
 * End the call: the AI says a parting line and hangs up, which ends the call for
 * everyone (the AI leg ends the conference when it leaves).
 *
 * Two entry points over one implementation (`.utils/end-call.ts`):
 *   - HTTP:  POST /functions/end-call  { "conferenceName": "CA...", "farewell"?: "..." }
 *            for testing / external orchestration (API-key protected)
 *   - TAC tool: `createEndCallTool(voiceChannel)` - `end_call`, for an LLM
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { defineTool, type VoiceChannel } from 'twilio-agent-connect';
import { z } from 'zod';
import type { CustomRouteModule, RouteContext } from '../../types.js';
import { DEFAULT_END_CALL_FAREWELL, endCall } from './.utils/end-call.js';

export const END_CALL_PATH = '/functions/end-call';

const bodySchema = z
  .object({ conferenceName: z.string().trim().regex(/^CA[0-9a-f]{32}$/i), farewell: z.string().trim().min(1).max(500).optional() })
  .strict();

function registerRoute(app: FastifyInstance, { voiceChannel }: RouteContext): void {
  app.post(END_CALL_PATH, { config: { requireApiKey: true } }, async (request: FastifyRequest<{ Body: unknown }>, reply) => {
    const parsed = bodySchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ status: 'failed', error: 'conferenceName must be a CallSid (CA...); farewell optional' });
    }
    const result = await endCall(voiceChannel, parsed.data.conferenceName, parsed.data.farewell);
    if (!result.ok) return reply.code(result.status).send({ status: 'failed', error: result.reason });
    return reply.code(200).send({ status: 'ending', agentCallSid: result.agentCallSid });
  });
}

/** TAC tool for an LLM. Register it alongside the others in src/agent/tools.ts. */
export function createEndCallTool(voiceChannel: VoiceChannel) {
  return defineTool<{ conferenceName: string; farewell?: string }, Record<string, unknown>>(
    'end_call',
    'End the call for everyone. Use when the conversation is finished, or the business asks to hang up. ' +
      'Pass a short farewell; it is spoken before the call ends. Do not say anything after calling this.',
    {
      type: 'object',
      properties: {
        conferenceName: { type: 'string', description: 'The conferenceName from your call context.' },
        farewell: { type: 'string', description: `What to say before hanging up. Default: "${DEFAULT_END_CALL_FAREWELL}"` },
      },
      required: ['conferenceName'],
    },
    async ({ conferenceName, farewell }) => {
      const result = await endCall(voiceChannel, conferenceName, farewell);
      return result.ok ? { success: true, status: 'call_ending' } : { success: false, error: result.reason };
    },
  );
}

export const endCallRoutes: CustomRouteModule = {
  name: 'end-call',
  register(app, ctx) {
    registerRoute(app, ctx);
  },
};
