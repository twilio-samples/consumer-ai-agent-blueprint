/**
 * Health checks for `npm run doctor` (and the end of `npm run setup`).
 * Read-only: nothing here changes Twilio or .env.
 */
import twilio from 'twilio';
import { normalisePublicDomain } from '../../config.js';
import { getDb } from '../../db/index.js';
import { agentTwimlUrl, apiKeyWorks, callerTwimlUrl, tunnelPortMismatch } from './twilio-resources.js';

export type CheckStatus = 'ok' | 'warn' | 'fail';
export interface Check {
  name: string;
  status: CheckStatus;
  detail: string;
}

export const REQUIRED_ENV = [
  'TWILIO_ACCOUNT_SID',
  'TWILIO_AUTH_TOKEN',
  'TWILIO_API_KEY',
  'TWILIO_API_SECRET',
  'TWILIO_PHONE_NUMBER',
  'TWILIO_VOICE_PUBLIC_DOMAIN',
  'TWILIO_TWIML_APP_SID',
  'TWILIO_VERIFY_SERVICE_SID',
  'TWILIO_VERIFY_BRAND_NAME',
  'DASHBOARD_API_KEY',
] as const;

export async function runChecks(env: Record<string, string | undefined>): Promise<Check[]> {
  const checks: Check[] = [];
  const add = (name: string, status: CheckStatus, detail: string) => checks.push({ name, status, detail });

  const missing = REQUIRED_ENV.filter((k) => !env[k]?.trim() && !(k === 'DASHBOARD_API_KEY' && env.FUNCTIONS_API_KEY));
  add('.env complete', missing.length ? 'fail' : 'ok', missing.length ? `missing ${missing.join(', ')} - run npm run setup` : 'all required values set');
  if (env.FUNCTIONS_API_KEY && !env.DASHBOARD_API_KEY) add('.env naming', 'warn', 'FUNCTIONS_API_KEY is deprecated: rename to DASHBOARD_API_KEY (npm run setup does it)');

  const accountSid = env.TWILIO_ACCOUNT_SID ?? '';
  let client;
  try {
    client = twilio(accountSid, env.TWILIO_AUTH_TOKEN ?? '');
    const account = await client.api.v2010.accounts(accountSid).fetch();
    add('Account SID + Auth Token', 'ok', `${account.friendlyName} (${account.type}, ${account.status})`);
    if (account.type === 'Trial') add('Account type', 'warn', 'Trial account: limited numbers and concurrency; bridging needs an upgraded account');
  } catch (err) {
    add('Account SID + Auth Token', 'fail', (err as Error).message);
    return checks;
  }

  const keyOk = env.TWILIO_API_KEY && env.TWILIO_API_SECRET && (await apiKeyWorks(accountSid, env.TWILIO_API_KEY, env.TWILIO_API_SECRET));
  add('API key + secret', keyOk ? 'ok' : 'fail', keyOk ? env.TWILIO_API_KEY! : 'missing or rejected - npm run setup creates one');

  const domain = env.TWILIO_VOICE_PUBLIC_DOMAIN ? normalisePublicDomain(env.TWILIO_VOICE_PUBLIC_DOMAIN) : '';

  if (env.TWILIO_TWIML_APP_SID) {
    try {
      const app = await client.applications(env.TWILIO_TWIML_APP_SID).fetch();
      const expected = agentTwimlUrl(domain);
      add('TwiML App', app.voiceUrl === expected ? 'ok' : 'fail', app.voiceUrl === expected ? `${app.sid} -> ${app.voiceUrl}` : `points at ${app.voiceUrl}, expected ${expected} - run npm run update-domain`);
    } catch (err) {
      add('TwiML App', 'fail', `${env.TWILIO_TWIML_APP_SID}: ${(err as Error).message}`);
    }
  }

  if (env.TWILIO_VERIFY_SERVICE_SID) {
    try {
      const svc = await client.verify.v2.services(env.TWILIO_VERIFY_SERVICE_SID).fetch();
      add('Verify Service', 'ok', `${svc.sid} ("${svc.friendlyName}")`);
    } catch (err) {
      add('Verify Service', 'fail', `${env.TWILIO_VERIFY_SERVICE_SID}: ${(err as Error).message}`);
    }
  }

  // Every number this app answers should point at /twiml on the current domain.
  const expected = callerTwimlUrl(domain);
  const owned = await client.incomingPhoneNumbers.list({ limit: 500 });
  const byNumber = new Map(owned.map((n) => [n.phoneNumber, n]));
  const main = env.TWILIO_PHONE_NUMBER ? byNumber.get(env.TWILIO_PHONE_NUMBER) : undefined;
  if (env.TWILIO_PHONE_NUMBER) {
    add(
      'Main phone number',
      !main ? 'fail' : main.voiceUrl === expected ? 'ok' : 'warn',
      !main ? `${env.TWILIO_PHONE_NUMBER} isn't on this account` : main.voiceUrl === expected ? `${main.phoneNumber} -> /twiml` : `${main.phoneNumber} points at ${main.voiceUrl || 'nothing'}; inbound calls won't reach the agent - run npm run update-domain`,
    );
  }

  const db = getDb();
  for (const [label, sql] of [
    ['Leased pool', `SELECT phone_number FROM leased_pool_numbers WHERE status = 'active'`],
    ['One-way pool', `SELECT phone_number FROM one_way_pool_numbers WHERE status = 'active'`],
    ['Dedicated numbers', `SELECT phone_number FROM dedicated_numbers WHERE status = 'assigned'`],
  ] as const) {
    const numbers = (db.prepare(sql).all() as { phone_number: string }[]).map((r) => r.phone_number);
    const gone = numbers.filter((n) => !byNumber.has(n));
    const stale = numbers.filter((n) => byNumber.has(n) && byNumber.get(n)!.voiceUrl !== expected);
    const status: CheckStatus = gone.length ? 'fail' : stale.length ? 'warn' : label === 'Dedicated numbers' || numbers.length ? 'ok' : 'warn';
    const detail = gone.length
      ? `${gone.length} not on the account any more: ${gone.join(', ')}`
      : stale.length
        ? `${stale.length} of ${numbers.length} point at an old domain - run npm run update-domain`
        : numbers.length
          ? `${numbers.length} number(s), all -> /twiml`
          : label === 'Dedicated numbers'
            ? 'none yet (bought per user on demand)'
            : 'empty - add numbers on the dashboard Pools tab or npm run provision:pool';
    add(label, status, detail);
  }

  const mismatch = await tunnelPortMismatch(domain, env);
  if (mismatch) add('Tunnel port', 'fail', mismatch);

  try {
    const res = await fetch(`https://${domain}/dashboard`, { signal: AbortSignal.timeout(5000) });
    add('Server reachable via tunnel', res.ok ? 'ok' : 'warn', res.ok ? `https://${domain}/dashboard` : `HTTP ${res.status} from https://${domain}/dashboard`);
  } catch {
    add('Server reachable via tunnel', 'warn', `https://${domain}/dashboard didn't answer - start the server (npm run dev) and your tunnel`);
  }
  return checks;
}

export function printChecks(checks: Check[]): void {
  const icon = { ok: '✓', warn: '!', fail: '✗' } as const;
  for (const c of checks) console.log(`  ${icon[c.status]} ${c.name.padEnd(28)} ${c.detail}`);
}
