/**
 * App-level configuration (on top of what `TACConfig.fromEnv()` reads).
 *
 * TAC itself requires: TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_API_KEY,
 * TWILIO_API_SECRET, TWILIO_PHONE_NUMBER, TWILIO_VOICE_PUBLIC_DOMAIN.
 * This app additionally requires TWILIO_TWIML_APP_SID (created by
 * `npm run provision`).
 */
export interface AppConfig {
  accountSid: string;
  authToken: string;
  apiKey: string;
  apiSecret: string;
  phoneNumber: string;
  /** Bare host, e.g. `abc.ngrok.app` (scheme and trailing slash stripped). */
  publicDomain: string;
  /** TwiML App the AI leg dials (`app:AP...`). */
  twimlAppSid: string;
  port: number;
  host: string;
  /** Local testing only: skip signature checks on custom routes. */
  disableSignatureValidation: boolean;
  /** Bearer token for routes we call ourselves (e.g. place-outbound-call). */
  dashboardApiKey?: string;
  /** Outbound answering machine detection. */
  outboundAmd: OutboundAmdConfig;
  onboarding: OnboardingConfig;
  callerId: CallerIdConfig;
  say: SayConfig;
}

/**
 * Voice for fixed <Say> messages (shared-number message, AI-unavailable apology),
 * so they sound like the ConversationRelay agent. ElevenLabs voices use the
 * `ElevenLabs.<voiceId>` form (public beta); the model is picked by Twilio from
 * `language`. Default: ConversationRelay's default en-US ElevenLabs voice.
 */
export interface SayConfig {
  voice: string;
  language: string;
}

/** ConversationRelay's default en-US voice (twilio.com/docs/voice/conversationrelay/voice-configuration). */
const DEFAULT_SAY_VOICE = 'ElevenLabs.UgBBYS2sOqTuMpoF3BR0';

export interface CallerIdConfig {
  /** Upper bound on business-with-proxy lease length (default 90 days). */
  maxLeaseTtlSeconds: number;
  /** How often expired leases are swept (default 60s). */
  leaseSweepIntervalMs: number;
  /** How long a business-one-way selection may place calls (default 24h). Others last as long as their number: see selection-expiry.ts. */
  selectionMaxAgeSeconds: number;
  /**
   * Scenario 1 (on-behalf-of):
   *   required - verify the customer's number as a Twilio caller ID (default)
   *   skip     - return the onboarded number without account verification
   *              (only for accounts configured for it - talk to Twilio sales)
   */
  onBehalfOfVerification: 'required' | 'skip';
  /** How long a verified caller ID stays on the account before removal (default 30 days). */
  verifiedCallerIdTtlDays: number;
  /**
   * Lookup the destination's line type before handing out a caller ID for a
   * call to a business (TCPA: AI voices are "artificial voice"; mobile numbers
   * need prior consent):
   *   off  - don't look it up
   *   warn - look it up; a mobile destination is allowed but flagged (default)
   *   deny - refuse a mobile destination (and fail closed if Lookup errors)
   */
  destinationLineTypeCheck: DestinationLineTypeCheck;
  /** Preferred area code for on-demand dedicated numbers (scenario 4). Any US number if unset. */
  dedicatedAreaCode?: string;
}

export interface OnboardingConfig {
  /** Verify Service used for OTPs (created by `npm run provision`). Routes return 503 if unset. */
  verifyServiceSid?: string;
  /** Record lifetime in days; reset on create and on tier change. */
  ttlDays: number;
}

/**
 * Outbound AMD settings. Uses synchronous AMD: Twilio holds the answer webhook
 * (`/twiml`) until it has classified the answerer and sends `AnsweredBy`.
 */
export interface OutboundAmdConfig {
  enabled: boolean;
  /**
   * `Enable` returns as soon as a human/machine is detected.
   * `DetectMessageEnd` waits for the voicemail beep - use it if a machine should
   * get a message left on it.
   */
  mode: 'Enable' | 'DetectMessageEnd';
  /** Seconds Twilio may spend detecting (2-60). */
  timeoutSeconds: number;
}

export function requireEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

export function normalisePublicDomain(value: string): string {
  return value.trim().replace(/^[a-z]+:\/\//i, '').replace(/\/+$/, '');
}

export function loadAppConfig(): AppConfig {
  return {
    accountSid: requireEnv('TWILIO_ACCOUNT_SID'),
    authToken: requireEnv('TWILIO_AUTH_TOKEN'),
    apiKey: requireEnv('TWILIO_API_KEY'),
    apiSecret: requireEnv('TWILIO_API_SECRET'),
    phoneNumber: requireEnv('TWILIO_PHONE_NUMBER'),
    publicDomain: normalisePublicDomain(requireEnv('TWILIO_VOICE_PUBLIC_DOMAIN')),
    twimlAppSid: requireEnv('TWILIO_TWIML_APP_SID'),
    port: Number(process.env.PORT ?? 8000),
    host: process.env.HOST ?? '0.0.0.0',
    disableSignatureValidation: process.env.DISABLE_TWILIO_SIGNATURE_VALIDATION === 'true',
    dashboardApiKey: loadDashboardApiKey(),
    outboundAmd: loadOutboundAmdConfig(),
    onboarding: loadOnboardingConfig(),
    callerId: {
      maxLeaseTtlSeconds: Number(process.env.CALLER_ID_MAX_LEASE_TTL_SECONDS ?? 90 * 24 * 60 * 60),
      leaseSweepIntervalMs: Number(process.env.CALLER_ID_LEASE_SWEEP_INTERVAL_MS ?? 60_000),
      selectionMaxAgeSeconds: Number(process.env.CALLER_ID_SELECTION_MAX_AGE_SECONDS ?? 24 * 60 * 60),
      onBehalfOfVerification: loadOnBehalfOfVerification(),
      destinationLineTypeCheck: loadDestinationLineTypeCheck(),
      verifiedCallerIdTtlDays: Number(process.env.VERIFIED_CALLER_ID_TTL_DAYS ?? 30),
      dedicatedAreaCode: process.env.CALLER_ID_DEDICATED_AREA_CODE?.trim() || undefined,
    },
    say: {
      voice: process.env.SAY_VOICE?.trim() || DEFAULT_SAY_VOICE,
      language: process.env.SAY_LANGUAGE?.trim() || 'en-US',
    },
  };
}

/**
 * DASHBOARD_API_KEY: bearer token for the dashboard and every API-key route.
 * Renamed from FUNCTIONS_API_KEY, which is still read (with a warning) so
 * existing .env files keep working.
 */
function loadDashboardApiKey(): string | undefined {
  const key = process.env.DASHBOARD_API_KEY?.trim();
  if (key) return key;
  const legacy = process.env.FUNCTIONS_API_KEY?.trim();
  if (legacy) {
    console.warn('FUNCTIONS_API_KEY is deprecated; rename it to DASHBOARD_API_KEY in your .env (or re-run npm run setup).');
    return legacy;
  }
  return undefined;
}

export const DESTINATION_LINE_TYPE_CHECKS = ['off', 'warn', 'deny'] as const;
export type DestinationLineTypeCheck = (typeof DESTINATION_LINE_TYPE_CHECKS)[number];

function loadDestinationLineTypeCheck(): DestinationLineTypeCheck {
  const value = process.env.CALLER_ID_DESTINATION_LINE_TYPE_CHECK?.trim() || 'warn';
  if (!(DESTINATION_LINE_TYPE_CHECKS as readonly string[]).includes(value)) {
    throw new Error(`Invalid CALLER_ID_DESTINATION_LINE_TYPE_CHECK: expected off, warn or deny, got "${value}"`);
  }
  return value as DestinationLineTypeCheck;
}

function loadOnBehalfOfVerification(): 'required' | 'skip' {
  const value = process.env.CALLER_ID_ON_BEHALF_OF_VERIFICATION?.trim() || 'required';
  if (value !== 'required' && value !== 'skip') {
    throw new Error(`Invalid CALLER_ID_ON_BEHALF_OF_VERIFICATION: expected required or skip, got "${value}"`);
  }
  return value;
}

function loadOnboardingConfig(): OnboardingConfig {
  const ttlDays = Number(process.env.ONBOARDING_TTL_DAYS ?? 90);
  if (!Number.isInteger(ttlDays) || ttlDays < 1) {
    throw new Error('Invalid ONBOARDING_TTL_DAYS: expected a positive integer');
  }
  return {
    verifyServiceSid: process.env.TWILIO_VERIFY_SERVICE_SID?.trim() || undefined,
    ttlDays,
  };
}

function loadOutboundAmdConfig(): OutboundAmdConfig {
  const mode = process.env.OUTBOUND_AMD_MODE?.trim() || 'Enable';
  if (mode !== 'Enable' && mode !== 'DetectMessageEnd') {
    throw new Error(`Invalid OUTBOUND_AMD_MODE: expected Enable or DetectMessageEnd, got "${mode}"`);
  }
  const timeoutSeconds = Number(process.env.OUTBOUND_AMD_TIMEOUT_SECONDS ?? 30);
  if (!Number.isInteger(timeoutSeconds) || timeoutSeconds < 2 || timeoutSeconds > 60) {
    throw new Error(`Invalid OUTBOUND_AMD_TIMEOUT_SECONDS: expected an integer 2-60`);
  }
  return {
    enabled: process.env.OUTBOUND_AMD_ENABLED === 'true',
    mode,
    timeoutSeconds,
  };
}
