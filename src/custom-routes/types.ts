/**
 * Contract for a custom route module.
 *
 * Each feature under `src/custom-routes/<feature>/` exports a `CustomRouteModule`
 * and is listed in `src/custom-routes/index.ts`. `src/index.ts` calls
 * `register()` on each one BEFORE `TACServer.start()`, so custom routes and
 * TAC's built-in routes share one Fastify instance, one logger and one port.
 *
 * Any route Twilio calls must set `config: { twilioWebhook: true }`; `index.ts`
 * then attaches Twilio signature validation to it automatically.
 */
import type { FastifyInstance } from 'fastify';
import type { TAC, VoiceChannel } from 'twilio-agent-connect';
import type { Twilio } from 'twilio';
import type { AppConfig } from '../config.js';

export interface RouteContext {
  tac: TAC;
  voiceChannel: VoiceChannel;
  /** Twilio REST client (API key auth) for orchestration calls. */
  twilioClient: Twilio;
  config: AppConfig;
}

export interface CustomRouteModule {
  /** Used in logs. */
  name: string;
  register(app: FastifyInstance, ctx: RouteContext): void | Promise<void>;
}
