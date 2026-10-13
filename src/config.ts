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
  };
}
