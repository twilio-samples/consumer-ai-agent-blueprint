/**
 * Conference route paths. Kept separate so scripts (e.g. provisioning) can
 * import them without loading the route handlers.
 *
 * `/twiml` replaces TAC's default TwiML route (TAC's is moved in `src/index.ts`).
 */
export const CONFERENCE_PATHS = {
  /** Caller leg: set as the phone number's Voice URL. Accepts arbitrary query params. */
  callerTwiml: '/twiml',
  /** AI leg: set as the TwiML App's Voice URL (done by `npm run provision`). */
  agentTwiml: '/conference/agent-twiml',
  /** Conference statusCallback. */
  status: '/conference/status',
} as const;
