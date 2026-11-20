/**
 * Re-point everything at a new public domain (free ngrok changes it on every
 * restart): TwiML App, main number, and every pool / dedicated number.
 *
 *   npm run update-domain                 asks; the running ngrok tunnel is the default
 *   npm run update-domain -- --yes        use the detected tunnel without asking
 *
 * Writes TWILIO_VOICE_PUBLIC_DOMAIN to .env. Restart the server afterwards.
 */
import './.utils/quiet-logs.js';
import twilio from 'twilio';
import { normalisePublicDomain } from '../config.js';
import { closeDb } from '../db/index.js';
import { readEnv, writeEnv } from './.utils/env-file.js';
import { ask, closePrompts, ok, warn } from './.utils/prompt.js';
import { callerTwimlUrl, detectTunnelDomain } from './.utils/twilio-resources.js';
import { repointWebhooks } from './.utils/webhooks.js';

async function main(): Promise<void> {
  const env = readEnv();
  if (!env.TWILIO_ACCOUNT_SID || !env.TWILIO_AUTH_TOKEN) throw new Error('No Twilio credentials in .env - run npm run setup first.');
  process.env.DB_PATH ??= env.DB_PATH || './data/app.db';

  const detected = await detectTunnelDomain();
  if (detected) ok(`Found a running tunnel: ${detected}`);
  const domain = normalisePublicDomain(
    await ask('New public domain, without https://', { default: detected || env.TWILIO_VOICE_PUBLIC_DOMAIN || undefined }),
  );

  const client = twilio(env.TWILIO_ACCOUNT_SID, env.TWILIO_AUTH_TOKEN);
  const result = await repointWebhooks(client, domain, { mainNumber: env.TWILIO_PHONE_NUMBER, twimlAppName: env.TWILIO_TWIML_APP_NAME || undefined });
  ok(`TwiML App ${result.twimlApp} -> https://${domain}/conference/agent-twiml`);
  ok(`${result.updated.length} number(s) -> ${callerTwimlUrl(domain)}`);
  for (const f of result.failed) warn(`${f.phoneNumber}: ${f.error}`);

  writeEnv({ TWILIO_VOICE_PUBLIC_DOMAIN: domain });
  ok('Saved TWILIO_VOICE_PUBLIC_DOMAIN to .env');
  console.log(`\nRestart the server (it reads .env at startup), then open https://${domain}/dashboard`);
}

main()
  .catch((err: unknown) => {
    console.error(`\nUpdate stopped: ${(err as Error).message}`);
    process.exitCode = 1;
  })
  .finally(() => {
    closePrompts();
    closeDb();
  });
