/**
 * Small helpers shared by routes that talk TwiML / Twilio webhooks.
 */
import type { FastifyReply } from 'fastify';
import twilio from 'twilio';
import type { AppConfig } from '../../../config.js';

/** Form-encoded Twilio webhook body. */
export type TwilioForm = Record<string, string | undefined>;

/** Send a TwiML document. */
export function sendTwiml(reply: FastifyReply, body: string): FastifyReply {
  return reply.type('text/xml').send(body);
}

/** TwiML that optionally says something, then hangs up. */
export function hangupTwiml(message?: string): string {
  const response = new twilio.twiml.VoiceResponse();
  if (message) response.say(message);
  response.hangup();
  return response.toString();
}

/** Absolute public URL for a route path, as Twilio will call (and sign) it. */
export function publicUrl(config: Pick<AppConfig, 'publicDomain'>, path: string): string {
  return `https://${config.publicDomain}${path}`;
}
