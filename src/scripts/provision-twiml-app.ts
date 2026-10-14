/**
 * Provision the Twilio resources this app depends on. Idempotent: each
 * resource is looked up by name and updated in place if it already exists.
 *
 *   npm run provision -- --verify-brand "GTMI DEMO"
 *   npm run provision -- --verify-brand "GTMI DEMO" --configure-number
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
 * Prints the SIDs to add to your .env.
 *
 * More resources to script later: see docs/provisioning.md.
 */
import 'dotenv/config';
import twilio, { type Twilio } from 'twilio';
import { normalisePublicDomain, requireEnv } from '../config.js';
import { CONFERENCE_PATHS } from '../custom-routes/conference/.utils/paths.js';
import { createChildLogger } from '../logger/index.js';

const log = createChildLogger('provision');

function argValue(flag: string): string | undefined {
  const index = process.argv.indexOf(flag);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

async function provisionTwimlApp(client: Twilio, domain: string): Promise<string> {
  const friendlyName = process.env.TWILIO_TWIML_APP_NAME?.trim() || 'tac-conference-agent';
  const voiceUrl = `https://${domain}${CONFERENCE_PATHS.agentTwiml}`;
  const settings = { friendlyName, voiceUrl, voiceMethod: 'POST' } as const;

  log.info({ friendlyName, voiceUrl }, 'Provisioning TwiML App');
  const existing = await client.applications.list({ friendlyName, limit: 2 });
  if (existing.length > 1) {
    log.warn({ friendlyName, count: existing.length }, 'Multiple TwiML Apps share this name; updating the first');
  }
  const app = existing[0]
    ? await client.applications(existing[0].sid).update(settings)
    : await client.applications.create(settings);

  log.info({ sid: app.sid, voiceUrl: app.voiceUrl, created: !existing[0] }, 'TwiML App ready');
  return app.sid;
}

/**
 * The Verify API can't filter by name, so list and match. If
 * TWILIO_VERIFY_SERVICE_SID is already set, that service is updated instead
 * (so renaming the brand doesn't create a second service).
 */
async function provisionVerifyService(client: Twilio, brand: string): Promise<string> {
  const settings = {
    friendlyName: brand,
    codeLength: 6,
    // Don't burn SMS on numbers that can't receive them. Twilio requires
    // lookupEnabled for this: create tolerates it missing, update rejects it (60200).
    lookupEnabled: true,
    skipSmsToLandlines: true,
    // "Don't share this code" warning in the message.
    doNotShareWarningEnabled: true,
  };

  log.info({ brand }, 'Provisioning Verify Service');
  const configuredSid = process.env.TWILIO_VERIFY_SERVICE_SID?.trim();
  const existingSid =
    configuredSid || (await client.verify.v2.services.list()).find((s) => s.friendlyName === brand)?.sid;

  const service = existingSid
    ? await client.verify.v2.services(existingSid).update(settings)
    : await client.verify.v2.services.create(settings);

  log.info({ sid: service.sid, brand: service.friendlyName, created: !existingSid }, 'Verify Service ready');
  return service.sid;
}

async function configurePhoneNumber(client: Twilio, domain: string, accountSid: string): Promise<void> {
  const phoneNumber = requireEnv('TWILIO_PHONE_NUMBER');
  const [number] = await client.incomingPhoneNumbers.list({ phoneNumber, limit: 1 });
  if (!number) {
    throw new Error(`Phone number ${phoneNumber} not found on account ${accountSid}`);
  }
  const voiceUrl = `https://${domain}${CONFERENCE_PATHS.callerTwiml}`;
  await client.incomingPhoneNumbers(number.sid).update({ voiceUrl, voiceMethod: 'POST' });
  log.info({ phoneNumberSid: number.sid, voiceUrl }, 'Phone number Voice URL updated');
}

async function main(): Promise<void> {
  const brand = (argValue('--verify-brand') ?? process.env.TWILIO_VERIFY_BRAND_NAME)?.trim();
  if (!brand) {
    throw new Error('Verify brand name is required: --verify-brand "<name>" (or TWILIO_VERIFY_BRAND_NAME)');
  }

  const accountSid = requireEnv('TWILIO_ACCOUNT_SID');
  const client = twilio(requireEnv('TWILIO_API_KEY'), requireEnv('TWILIO_API_SECRET'), { accountSid });
  const domain = normalisePublicDomain(requireEnv('TWILIO_VOICE_PUBLIC_DOMAIN'));

  const twimlAppSid = await provisionTwimlApp(client, domain);
  const verifyServiceSid = await provisionVerifyService(client, brand);
  if (process.argv.includes('--configure-number')) {
    await configurePhoneNumber(client, domain, accountSid);
  }

  // Plain stdout so it's easy to copy into .env.
  console.log(`\nAdd to your .env:\nTWILIO_TWIML_APP_SID=${twimlAppSid}\nTWILIO_VERIFY_SERVICE_SID=${verifyServiceSid}\n`);
}

main().catch((err: unknown) => {
  log.fatal({ err }, 'Provisioning failed');
  process.exit(1);
});
