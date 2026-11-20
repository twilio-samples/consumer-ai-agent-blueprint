/**
 * Provision the Twilio resources this app depends on. Idempotent: each
 * resource is looked up by name and updated in place if it already exists.
 * Most people should run `npm run setup` instead, which calls the same code.
 *
 *   npm run provision -- --verify-brand "Acme AI"
 *   npm run provision -- --verify-brand "Acme AI" --configure-number
 *
 * Resources:
 *   1. TwiML App      - Voice URL -> /conference/agent-twiml (AI conference leg)
 *   2. Verify Service - OTPs for onboarding. Its friendly name is the BRAND
 *                       shown to users: "Your <brand> verification code is ..."
 *   3. (optional) phone number Voice URL -> /twiml   (--configure-number)
 *
 * Required: --verify-brand "<name>" (or TWILIO_VERIFY_BRAND_NAME).
 * Reads: TWILIO_ACCOUNT_SID, TWILIO_API_KEY, TWILIO_API_SECRET,
 *        TWILIO_VOICE_PUBLIC_DOMAIN, TWILIO_PHONE_NUMBER (only with --configure-number),
 *        TWILIO_TWIML_APP_NAME (optional, default "tac-conference-agent"),
 *        TWILIO_VERIFY_SERVICE_SID (optional - update this service instead of matching by name).
 * Writes TWILIO_TWIML_APP_SID and TWILIO_VERIFY_SERVICE_SID to .env.
 */
import 'dotenv/config';
import twilio from 'twilio';
import { normalisePublicDomain, requireEnv } from '../config.js';
import { createChildLogger } from '../logger/index.js';
import { writeEnv } from './.utils/env-file.js';
import { provisionTwimlApp, provisionVerifyService, setNumberVoiceUrl } from './.utils/twilio-resources.js';

const log = createChildLogger('provision');

function argValue(flag: string): string | undefined {
  const index = process.argv.indexOf(flag);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

async function main(): Promise<void> {
  const brand = (argValue('--verify-brand') ?? process.env.TWILIO_VERIFY_BRAND_NAME)?.trim();
  if (!brand) {
    throw new Error('Verify brand name is required: --verify-brand "<name>" (or TWILIO_VERIFY_BRAND_NAME)');
  }

  const accountSid = requireEnv('TWILIO_ACCOUNT_SID');
  const client = twilio(requireEnv('TWILIO_API_KEY'), requireEnv('TWILIO_API_SECRET'), { accountSid });
  const domain = normalisePublicDomain(requireEnv('TWILIO_VOICE_PUBLIC_DOMAIN'));

  const app = await provisionTwimlApp(client, domain, process.env.TWILIO_TWIML_APP_NAME?.trim() || undefined);
  log.info({ sid: app.sid, created: app.created }, 'TwiML App ready');
  const verify = await provisionVerifyService(client, brand, process.env.TWILIO_VERIFY_SERVICE_SID?.trim() || undefined);
  log.info({ sid: verify.sid, brand, created: verify.created }, 'Verify Service ready');

  if (process.argv.includes('--configure-number')) {
    const phoneNumber = requireEnv('TWILIO_PHONE_NUMBER');
    const [number] = await client.incomingPhoneNumbers.list({ phoneNumber, limit: 1 });
    if (!number) throw new Error(`Phone number ${phoneNumber} not found on account ${accountSid}`);
    await setNumberVoiceUrl(client, number.sid, domain);
    log.info({ phoneNumber }, 'Phone number Voice URL updated');
  }

  writeEnv({ TWILIO_TWIML_APP_SID: app.sid, TWILIO_VERIFY_SERVICE_SID: verify.sid, TWILIO_VERIFY_BRAND_NAME: brand });
  console.log(`\nSaved to .env:\n  TWILIO_TWIML_APP_SID=${app.sid}\n  TWILIO_VERIFY_SERVICE_SID=${verify.sid}\n`);
}

main().catch((err: unknown) => {
  log.fatal({ err }, 'Provisioning failed');
  process.exit(1);
});
