/**
 * Small helpers shared by routes that talk TwiML / Twilio webhooks.
 */
import type { FastifyReply } from 'fastify';
import twilio from 'twilio';
import type { AppConfig, SayConfig } from '../../../config.js';

/** Form-encoded Twilio webhook body. */
export type TwilioForm = Record<string, string | undefined>;

/** Send a TwiML document. */
export function sendTwiml(reply: FastifyReply, body: string): FastifyReply {
  return reply.type('text/xml').send(body);
}

type SayAttributes = Parameters<twilio.twiml.VoiceResponse['say']>[0];

/**
 * TwiML that optionally says something, then hangs up.
 * `say` sets the voice (see SayConfig); without it Twilio's default voice is used.
 */
export function hangupTwiml(message?: string, say?: SayConfig): string {
  const response = new twilio.twiml.VoiceResponse();
  if (message) {
    // The SDK's voice type predates ElevenLabs voices for <Say>, hence the cast.
    if (say) response.say({ voice: say.voice, language: say.language } as SayAttributes, message);
    else response.say(message);
  }
  response.hangup();
  return response.toString();
}

/** Absolute public URL for a route path, as Twilio will call (and sign) it. */
export function publicUrl(config: Pick<AppConfig, 'publicDomain'>, path: string): string {
  return `https://${config.publicDomain}${path}`;
}
