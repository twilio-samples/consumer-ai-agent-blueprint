/**
 * Twilio webhook signature validation for custom (non-TAC) routes.
 *
 * TAC's `TACServer` validates signatures only on the routes TAC registers
 * itself. Every route under `src/custom-routes` that Twilio calls must opt in by
 * setting `config: { twilioWebhook: true }` - `index.ts` attaches
 * `validateTwilioSignature` as a `preHandler` to any such route.
 *
 * How Twilio signs a request (and why query params matter)
 * --------------------------------------------------------
 *   signature = Base64(HMAC-SHA1(authToken, fullUrl + sortedConcat(POST params)))
 *
 * `fullUrl` is the exact URL Twilio requested, INCLUDING the query string, e.g.
 *   https://example.ngrok.app/twiml?welcomeGreeting=Hi%20there
 *
 * So for query params to keep validating we must:
 *   1. rebuild the URL exactly as Twilio saw it: public scheme + host + the raw
 *      `request.url` (path + untouched query string). Fastify's `request.url`
 *      is the raw request-target, so encoding is preserved byte-for-byte.
 *   2. pass ONLY the form-encoded POST body as `params` - never merge the parsed
 *      query string into the params object, or the HMAC input changes.
 *
 * `twilio.validateRequest` also retries with/without the port and with legacy
 * query-string encoding, which covers Twilio's own encoding inconsistencies.
 *
 * Public URL resolution
 * ---------------------
 * Behind ngrok / a load balancer the Host header and scheme may not be what
 * Twilio used. We prefer `TWILIO_VOICE_PUBLIC_DOMAIN` (always https, the same
 * value TAC uses to build its callback URLs), then fall back to
 * X-Forwarded-Proto / X-Forwarded-Host, then Host.
 */
import type { FastifyReply, FastifyRequest } from 'fastify';
import twilio from 'twilio';
import { createChildLogger } from '../../../logger/index.js';

const log = createChildLogger('twilio-signature');

declare module 'fastify' {
  interface FastifyContextConfig {
    /** Set to `true` on a route to require a valid X-Twilio-Signature. */
    twilioWebhook?: boolean;
  }
}

export interface TwilioSignatureOptions {
  authToken: string;
  /** Public domain Twilio calls (e.g. `abc.ngrok.app`). Scheme/trailing slash optional. */
  publicDomain?: string;
  /** Skip validation entirely (local testing with curl only - never in production). */
  disabled?: boolean;
}

function normaliseDomain(domain: string | undefined): string | undefined {
  if (!domain) return undefined;
  const stripped = domain.trim().replace(/^[a-z]+:\/\//i, '').replace(/\/+$/, '');
  return stripped.length > 0 ? stripped : undefined;
}

function firstHeader(value: string | string[] | undefined): string | undefined {
  const raw = Array.isArray(value) ? value[0] : value;
  return raw?.split(',')[0]?.trim() || undefined;
}

/** Rebuild the full URL Twilio signed, preserving the raw query string. */
export function resolveTwilioUrl(request: FastifyRequest, publicDomain?: string): string {
  const domain = normaliseDomain(publicDomain);
  if (domain) {
    return `https://${domain}${request.url}`;
  }
  const proto = firstHeader(request.headers['x-forwarded-proto']) ?? 'https';
  const host = firstHeader(request.headers['x-forwarded-host']) ?? request.headers.host ?? '';
  return `${proto}://${host}${request.url}`;
}

/**
 * Build a Fastify `preHandler` that rejects requests without a valid Twilio
 * signature with 403. Must run after the form body parser (preHandler does).
 */
export function createTwilioSignatureValidator(options: TwilioSignatureOptions) {
  if (options.disabled) {
    log.warn('Twilio signature validation is DISABLED for custom routes - do not use in production');
  }

  return async function validateTwilioSignature(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    if (options.disabled) return;

    const signature = firstHeader(request.headers['x-twilio-signature']);
    const url = resolveTwilioUrl(request, options.publicDomain);
    // Only the POST body participates in the HMAC; query params are already part of `url`.
    const params = (request.method === 'POST' && request.body && typeof request.body === 'object'
      ? request.body
      : {}) as Record<string, string>;

    const valid = !!signature && twilio.validateRequest(options.authToken, signature, url, params);

    if (!valid) {
      log.warn(
        { url, route: request.routeOptions.url, hasSignature: !!signature },
        'Rejected request: invalid Twilio signature',
      );
      await reply.code(403).send({ error: 'Invalid webhook signature' });
      return;
    }

    log.debug({ route: request.routeOptions.url }, 'Twilio signature valid');
  };
}
