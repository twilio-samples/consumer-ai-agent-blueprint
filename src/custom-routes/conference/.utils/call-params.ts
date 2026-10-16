/**
 * Interpretation of inbound `/twiml` query parameters.
 *
 * The cache stores query params opaquely. This module is the single place that
 * decides which params have special meaning, so adding a new "well-known" param
 * is a one-line change to `RELAY_OPTION_PARAMS`.
 *
 *   - RELAY_OPTION_PARAMS: params that override `<ConversationRelay>` attributes
 *     on the AI leg (e.g. `?welcomeGreeting=...&language=es-ES`). Each value is
 *     validated against TAC's own schema; invalid values are dropped with a warning.
 *   - RESERVED_PARAMS: names the framework uses internally and that callers may
 *     not override.
 *   - Everything else is passed through untouched and is available to the agent
 *     via `session.metadata.callContext.params`.
 */
import {
  VoiceTwiMLOptionsConversationRelaySchema,
  type VoiceTwiMLOptionsConversationRelay,
} from 'twilio-agent-connect';
import type { CallContext, CallParams } from '../../../cache/call-context-cache.js';
import { createChildLogger } from '../../../logger/index.js';

const log = createChildLogger('call-params');

/** `<Parameter>` name used to carry the conference name onto the AI leg's WebSocket. */
export const CONFERENCE_NAME_PARAM = 'conferenceName';

/**
 * Param names with framework meaning. `conferenceName` is internal-only and
 * dropped. `selectionId` is allowed through (place-outbound-call passes it) but
 * is validated in number-routing.ts, never trusted as-is.
 */
export const RESERVED_PARAMS = new Set<string>([CONFERENCE_NAME_PARAM]);

/** Query params that map 1:1 onto `<ConversationRelay>` TwiML options. */
export const RELAY_OPTION_PARAMS = [
  'welcomeGreeting',
  'welcomeGreetingInterruptible',
  'language',
  'ttsLanguage',
  'transcriptionLanguage',
  'voice',
  'ttsProvider',
  'transcriptionProvider',
  'speechModel',
  'interruptible',
  'hints',
] as const satisfies readonly (keyof VoiceTwiMLOptionsConversationRelay)[];

/** Relay options where an empty string is a real value, not "unset". */
const BLANK_ALLOWED = new Set<string>(['welcomeGreeting']);

/**
 * Normalise a parsed Fastify query object to `Record<string, string>`.
 * Repeated keys (`?a=1&a=2`) keep the last value; reserved names are dropped.
 */
export function extractCallParams(query: unknown): CallParams {
  const params: CallParams = {};
  if (!query || typeof query !== 'object') return params;

  for (const [key, raw] of Object.entries(query as Record<string, unknown>)) {
    if (RESERVED_PARAMS.has(key)) {
      log.warn({ key }, 'Ignoring reserved query param');
      continue;
    }
    const value = Array.isArray(raw) ? raw[raw.length - 1] : raw;
    if (value === undefined || value === null) continue;
    params[key] = String(value);
  }
  return params;
}

/**
 * Build the per-call `<ConversationRelay>` options for the AI leg from a cached
 * call context. The result is passed to TAC's `voiceChannel.handleIncomingCall`
 * so TAC still owns the TwiML (websocket URL, action URL, defaults).
 */
export function buildRelayOptions(context: CallContext): VoiceTwiMLOptionsConversationRelay {
  const options: Record<string, unknown> = {};

  for (const key of RELAY_OPTION_PARAMS) {
    const value = context.params[key];
    if (value === undefined) continue;
    // welcomeGreeting="" is meaningful: it overrides TAC's default greeting with
    // silence (the AI waits for the other side). Other options skip blanks.
    if (value === '' && !BLANK_ALLOWED.has(key)) continue;

    const candidate = { [key]: value };
    const parsed = VoiceTwiMLOptionsConversationRelaySchema.safeParse(candidate);
    if (parsed.success) {
      Object.assign(options, parsed.data);
    } else {
      log.warn(
        { conferenceName: context.conferenceName, key, issues: parsed.error.issues.map((i) => i.message) },
        'Dropping invalid ConversationRelay param',
      );
    }
  }

  // Only the routing key travels on the TwiML; the full param set is loaded from
  // the cache at WebSocket setup, so arbitrary/large/sensitive params never
  // appear in TwiML or Twilio request logs.
  options.customParameters = { [CONFERENCE_NAME_PARAM]: context.conferenceName };

  log.debug(
    { conferenceName: context.conferenceName, relayOptionKeys: Object.keys(options) },
    'Built ConversationRelay options from call params',
  );
  return options as VoiceTwiMLOptionsConversationRelay;
}
