/**
 * One-command setup: everything except your Account SID and Auth Token.
 *
 *   npm run setup            interactive; Enter accepts each [default]
 *   npm run setup -- --yes   accept every default (needs SID + token in .env already)
 *
 * Steps (each is skipped or reused if already done, so re-running is safe):
 *    1. Account SID + Auth Token     checked against Twilio
 *    2. API key + secret             reused if it still works, else a Standard key is created
 *    3. DASHBOARD_API_KEY            reused, else generated
 *    4. Public domain                your tunnel's host; the running ngrok tunnel is offered
 *                                    as the default (setup never starts ngrok)
 *    5. Verify brand name            shown in OTP messages
 *    6. TwiML App + Verify Service
 *    7. Main phone number            pick one on the account, or buy one
 *    8. Number pools                 top up to 2 leased + 1 one-way by default (billed monthly)
 *    9. Webhooks                     every number this app owns -> the current domain
 *   10. Checks                       same as `npm run doctor`
 *
 * .env is written after step 5 and again at the end; the previous file is kept
 * as .env.backup-<timestamp>. Twilio secrets are never printed.
 */
import './.utils/quiet-logs.js';
import { randomBytes } from 'node:crypto';
import type { Twilio } from 'twilio';
import { normalisePublicDomain } from '../config.js';
import { buyPoolNumbers } from '../custom-routes/provisioning/.utils/numbers.js';
import { getDb, closeDb } from '../db/index.js';
import { runChecks, printChecks } from './.utils/checks.js';
import { ENV_PATH, readEnv, writeEnv } from './.utils/env-file.js';
import { acceptDefaults, ask, askSecret, choose, closePrompts, confirm, mask, ok, step, warn } from './.utils/prompt.js';
import {
  apiKeyWorks,
  buyMainNumber,
  callerTwimlUrl,
  checkAccount,
  createApiKey,
  detectTunnelDomain,
  tunnelPortMismatch,
  listVoiceNumbers,
  localNumberPrice,
  provisionTwimlApp,
  provisionVerifyService,
  setNumberVoiceUrl,
} from './.utils/twilio-resources.js';
import { repointWebhooks } from './.utils/webhooks.js';

const TOTAL = 10;
const DEFAULT_POOLS = { leased: 2, 'one-way': 1 } as const;
const DEFAULT_BRAND = 'Consumer AI Agent';

function poolCount(pool: 'leased' | 'one-way'): number {
  const table = pool === 'leased' ? 'leased_pool_numbers' : 'one_way_pool_numbers';
  return (getDb().prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE status = 'active'`).get() as { n: number }).n;
}

/** Numbers already used as pool / dedicated numbers: not candidates for the main number. */
function numbersInUse(): Set<string> {
  const rows = getDb()
    .prepare(
      `SELECT phone_number FROM leased_pool_numbers WHERE status = 'active'
       UNION SELECT phone_number FROM one_way_pool_numbers WHERE status = 'active'
       UNION SELECT phone_number FROM dedicated_numbers WHERE status = 'assigned'`,
    )
    .all() as { phone_number: string }[];
  return new Set(rows.map((r) => r.phone_number));
}

function describeRouting(n: { voiceUrl: string; voiceApplicationSid: string }, domain: string): string {
  if (n.voiceUrl === callerTwimlUrl(domain)) return 'already this app';
  if (n.voiceUrl?.endsWith('/twiml')) return 'this app, old domain';
  if (n.voiceUrl?.includes('webhooks.twilio.com') && n.voiceUrl.includes('/Flows/')) return 'a Studio Flow';
  if (n.voiceApplicationSid) return `TwiML App ${n.voiceApplicationSid}`;
  if (!n.voiceUrl) return 'not configured';
  try {
    return new URL(n.voiceUrl).host;
  } catch {
    return n.voiceUrl;
  }
}

async function chooseMainNumber(client: Twilio, current: string | undefined, domain: string): Promise<{ sid: string; phoneNumber: string }> {
  const taken = numbersInUse();
  const candidates = (await listVoiceNumbers(client)).filter((n) => !taken.has(n.phoneNumber));
  const choices = [
    ...candidates.map((n) => ({ label: `${n.phoneNumber}  ${n.friendlyName}  (now: ${describeRouting(n, domain)})`, value: n as typeof n | 'buy' })),
    { label: 'Buy a new US number (billed monthly)', value: 'buy' as const },
  ];
  // Default: the number already in .env, else one that isn't routed anywhere else,
  // else buy. Never default to a number another app (e.g. a Flex flow) is using.
  const free = (n: (typeof candidates)[number]) => /^(already|this app|not configured)/.test(describeRouting(n, domain));
  let defaultIndex = candidates.findIndex((n) => n.phoneNumber === current);
  if (defaultIndex < 0) defaultIndex = candidates.findIndex(free);
  if (defaultIndex < 0) defaultIndex = choices.length - 1;
  const picked = await choose('Which number should take inbound calls and place the AI leg?', choices, defaultIndex);

  if (picked === 'buy') {
    const bought = await buyMainNumber(client, domain);
    ok(`Bought ${bought.phoneNumber}`);
    return bought;
  }
  const routing = describeRouting(picked, domain);
  if (!routing.startsWith('already') && !routing.startsWith('this app') && routing !== 'not configured') {
    const go = await confirm(`${picked.phoneNumber} currently goes to ${routing}. Point it at this app instead?`, false);
    if (!go) throw new Error(`${picked.phoneNumber} left as it is. Re-run npm run setup and pick another number, or buy one.`);
  }
  await setNumberVoiceUrl(client, picked.sid, domain);
  ok(`${picked.phoneNumber} -> ${callerTwimlUrl(domain)}`);
  return picked;
}

async function main(): Promise<void> {
  const env = readEnv();
  const values: Record<string, string> = {};
  console.log(`Consumer AI Agent setup - writes ${ENV_PATH}\nPress Enter to accept a [default].`);

  // 1. Credentials -----------------------------------------------------------
  step(1, TOTAL, 'Twilio Account SID and Auth Token (Console > Account info)');
  const accountSid = await ask('Account SID', {
    default: env.TWILIO_ACCOUNT_SID || undefined,
    validate: (v) => (/^AC[0-9a-f]{32}$/i.test(v) ? undefined : 'Should look like AC followed by 32 hex characters'),
  });
  let account;
  for (;;) {
    const authToken = await askSecret('Auth Token', { existing: env.TWILIO_AUTH_TOKEN || undefined });
    try {
      account = await checkAccount(accountSid, authToken);
      values.TWILIO_ACCOUNT_SID = accountSid;
      values.TWILIO_AUTH_TOKEN = authToken;
      break;
    } catch (err) {
      warn(`Twilio rejected those credentials: ${(err as Error).message}`);
      if (acceptDefaults) throw err;
      env.TWILIO_AUTH_TOKEN = '';
    }
  }
  const { client } = account;
  ok(`${account.friendlyName} (${account.type})`);
  if (account.type === 'Trial') warn('Trial account: you can own one number and concurrency is limited. Pools and bridging need an upgraded account.');

  // 2. API key ------------------------------------------------------------------
  step(2, TOTAL, 'API key (used by the app for API calls)');
  if (env.TWILIO_API_KEY && env.TWILIO_API_SECRET && (await apiKeyWorks(accountSid, env.TWILIO_API_KEY, env.TWILIO_API_SECRET))) {
    values.TWILIO_API_KEY = env.TWILIO_API_KEY;
    values.TWILIO_API_SECRET = env.TWILIO_API_SECRET;
    ok(`Reusing ${env.TWILIO_API_KEY}`);
  } else {
    const key = await createApiKey(client);
    values.TWILIO_API_KEY = key.sid;
    values.TWILIO_API_SECRET = key.secret;
    ok(`Created Standard API key ${key.sid} (secret saved to .env only)`);
  }

  // 3. Dashboard key ------------------------------------------------------------
  step(3, TOTAL, 'Dashboard key (signs you in to /dashboard and the APIs)');
  const existingKey = env.DASHBOARD_API_KEY || env.FUNCTIONS_API_KEY;
  values.DASHBOARD_API_KEY = existingKey || randomBytes(32).toString('hex');
  ok(existingKey ? `Reusing ${mask(existingKey)}${env.FUNCTIONS_API_KEY && !env.DASHBOARD_API_KEY ? ' (renamed from FUNCTIONS_API_KEY)' : ''}` : 'Generated a new key');

  // 4. Public domain ------------------------------------------------------------
  step(4, TOTAL, 'Public domain Twilio will call (start your tunnel first, e.g. ngrok http 8000)');
  const detected = await detectTunnelDomain();
  if (detected) ok(`Found a running tunnel: ${detected}`);
  const domain = normalisePublicDomain(
    await ask('Public domain, without https://', {
      default: detected || env.TWILIO_VOICE_PUBLIC_DOMAIN || undefined,
      validate: (v) => (/^[a-z0-9.-]+\.[a-z]{2,}(:\d+)?(\/.*)?$/i.test(normalisePublicDomain(v)) ? undefined : 'e.g. abc123.ngrok-free.app'),
    }),
  );
  values.TWILIO_VOICE_PUBLIC_DOMAIN = domain;
  ok(`Using https://${domain}`);
  const mismatch = await tunnelPortMismatch(domain, env);
  if (mismatch) warn(`Heads up: ${mismatch}.`);
  if (env.TWILIO_VOICE_PUBLIC_DOMAIN && env.TWILIO_VOICE_PUBLIC_DOMAIN !== domain) warn(`Domain changed from ${env.TWILIO_VOICE_PUBLIC_DOMAIN}; every webhook will be re-pointed in step 9.`);

  // 5. Brand ----------------------------------------------------------------------
  step(5, TOTAL, 'Brand name shown in OTP messages ("Your <brand> verification code is ...")');
  values.TWILIO_VERIFY_BRAND_NAME = await ask('Brand name', {
    default: env.TWILIO_VERIFY_BRAND_NAME || DEFAULT_BRAND,
    validate: (v) => (v.length >= 1 && v.length <= 30 ? undefined : '1-30 characters'),
  });

  // Save progress now, so a failure below doesn't lose the keys created above.
  const backup = writeEnv(values);
  ok(`Saved .env${backup ? ` (previous copy: ${backup.replace(/^.*\//, '')})` : ''}`);
  process.env.DB_PATH ??= env.DB_PATH || './data/app.db';

  // 6. TwiML App + Verify ---------------------------------------------------------
  step(6, TOTAL, 'TwiML App (AI leg) and Verify Service (OTPs)');
  const app = await provisionTwimlApp(client, domain, env.TWILIO_TWIML_APP_NAME || undefined);
  values.TWILIO_TWIML_APP_SID = app.sid;
  ok(`TwiML App ${app.sid} ${app.created ? 'created' : 'updated'}`);
  const verify = await provisionVerifyService(client, values.TWILIO_VERIFY_BRAND_NAME, env.TWILIO_VERIFY_SERVICE_SID || undefined);
  values.TWILIO_VERIFY_SERVICE_SID = verify.sid;
  ok(`Verify Service ${verify.sid} ${verify.created ? 'created' : 'updated'}`);

  // 7. Main number ------------------------------------------------------------------
  step(7, TOTAL, 'Main phone number');
  const main = await chooseMainNumber(client, env.TWILIO_PHONE_NUMBER || undefined, domain);
  values.TWILIO_PHONE_NUMBER = main.phoneNumber;
  writeEnv(values);

  // 8. Pools ----------------------------------------------------------------------------
  step(8, TOTAL, 'Caller-ID number pools (leased: scenario 2, one-way: scenario 3)');
  const price = await localNumberPrice(client);
  const priceText = price ? `${price.price.toFixed(2)} ${price.unit.toUpperCase()}/month each` : 'billed monthly';
  for (const pool of ['leased', 'one-way'] as const) {
    const have = poolCount(pool);
    const suggested = account.type === 'Trial' ? 0 : Math.max(0, DEFAULT_POOLS[pool] - have);
    const count = Number(
      await ask(`${pool === 'leased' ? 'Leased' : 'One-way'} pool has ${have}. How many more to buy (${priceText})?`, {
        default: String(suggested),
        validate: (v) => (/^\d+$/.test(v) && Number(v) <= 20 ? undefined : '0-20'),
      }),
    );
    if (!count) {
      ok(`${pool}: keeping ${have}`);
      continue;
    }
    const result = await buyPoolNumbers(client, pool, { country: 'US', count }, callerTwimlUrl(domain));
    if (!result.ok) {
      warn(`${pool}: couldn't buy (${result.reason}). Add numbers later on the dashboard Pools tab.`);
      continue;
    }
    ok(`${pool}: bought ${result.bought.map((b) => b.phoneNumber).join(', ')}`);
    for (const f of result.failed) warn(`${pool}: ${f.phoneNumber} failed: ${f.error}`);
  }

  // 9. Webhooks -------------------------------------------------------------------------
  step(9, TOTAL, 'Point every number this app owns at the current domain');
  const repointed = await repointWebhooks(client, domain, { mainNumber: main.phoneNumber, twimlAppName: env.TWILIO_TWIML_APP_NAME || undefined });
  ok(`${repointed.updated.length} number(s) -> ${callerTwimlUrl(domain)}`);
  for (const f of repointed.failed) warn(`${f.phoneNumber}: ${f.error}`);

  writeEnv(values);

  // 10. Checks ---------------------------------------------------------------------------
  step(10, TOTAL, 'Checking everything');
  const checks = await runChecks({ ...readEnv() });
  printChecks(checks);

  const failed = checks.filter((c) => c.status === 'fail');
  console.log(`
${failed.length ? `Setup finished with ${failed.length} problem(s) above.` : 'Setup complete.'}

  Start the app:     npm run dev     (restart it if it was already running: it reads .env at startup)
  Dashboard:         https://${domain}/dashboard
  Sign in with:      ${values.DASHBOARD_API_KEY}   (DASHBOARD_API_KEY in .env)
  Re-check anytime:  npm run doctor
  Tunnel restarted?  npm run update-domain
`);
  if (failed.length) process.exitCode = 1;
}

main()
  .catch((err: unknown) => {
    console.error(`\nSetup stopped: ${(err as Error).message}`);
    process.exitCode = 1;
  })
  .finally(() => {
    closePrompts();
    closeDb();
  });
