/**
 * Provision the TwiML App used for the AI conference participant.
 *
 *   npm run provision                    # create/update the TwiML App
 *   npm run provision -- --configure-number   # also point TWILIO_PHONE_NUMBER's Voice URL at /twiml
 *
 * Idempotent: looks the app up by friendly name and updates it in place if it
 * already exists, so re-running after your ngrok domain changes is safe.
 *
 * Reads: TWILIO_ACCOUNT_SID, TWILIO_API_KEY, TWILIO_API_SECRET,
 *        TWILIO_VOICE_PUBLIC_DOMAIN, TWILIO_PHONE_NUMBER (only with --configure-number),
 *        TWILIO_TWIML_APP_NAME (optional, default "tac-conference-agent").
 * Prints the TWILIO_TWIML_APP_SID to add to your .env.
 */
import 'dotenv/config';
import twilio from 'twilio';
import { normalisePublicDomain, requireEnv } from '../config.js';
import { CONFERENCE_PATHS } from '../custom-routes/conference/.utils/paths.js';
import { createChildLogger } from '../logger/index.js';

const log = createChildLogger('provision');

async function main(): Promise<void> {
  const accountSid = requireEnv('TWILIO_ACCOUNT_SID');
  const client = twilio(requireEnv('TWILIO_API_KEY'), requireEnv('TWILIO_API_SECRET'), { accountSid });
  const domain = normalisePublicDomain(requireEnv('TWILIO_VOICE_PUBLIC_DOMAIN'));
  const friendlyName = process.env.TWILIO_TWIML_APP_NAME?.trim() || 'tac-conference-agent';
  const configureNumber = process.argv.includes('--configure-number');

  const voiceUrl = `https://${domain}${CONFERENCE_PATHS.agentTwiml}`;
  const appSettings = { friendlyName, voiceUrl, voiceMethod: 'POST' } as const;

  log.info({ friendlyName, voiceUrl }, 'Provisioning TwiML App');

  const existing = await client.applications.list({ friendlyName, limit: 2 });
  if (existing.length > 1) {
    log.warn({ friendlyName, count: existing.length }, 'Multiple TwiML Apps share this name; updating the first');
  }

  const app = existing[0]
    ? await client.applications(existing[0].sid).update(appSettings)
    : await client.applications.create(appSettings);

  log.info({ sid: app.sid, voiceUrl: app.voiceUrl, created: !existing[0] }, 'TwiML App ready');

  if (configureNumber) {
    const phoneNumber = requireEnv('TWILIO_PHONE_NUMBER');
    const [number] = await client.incomingPhoneNumbers.list({ phoneNumber, limit: 1 });
    if (!number) {
      throw new Error(`Phone number ${phoneNumber} not found on account ${accountSid}`);
    }
    const callerVoiceUrl = `https://${domain}${CONFERENCE_PATHS.callerTwiml}`;
    await client.incomingPhoneNumbers(number.sid).update({ voiceUrl: callerVoiceUrl, voiceMethod: 'POST' });
    log.info({ phoneNumberSid: number.sid, voiceUrl: callerVoiceUrl }, 'Phone number Voice URL updated');
  }

  // Plain stdout so it's easy to copy into .env.
  console.log(`\nAdd to your .env:\nTWILIO_TWIML_APP_SID=${app.sid}\n`);
}

main().catch((err: unknown) => {
  log.fatal({ err }, 'Provisioning failed');
  process.exit(1);
});
