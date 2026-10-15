/**
 * Buy numbers for a caller-ID pool and register them in the database.
 *
 *   npm run provision:pool -- --pool leased   --count 5
 *   npm run provision:pool -- --pool one-way  --count 3
 *   ... [--area-code 312] [--country US] [--dry-run]
 *
 * Same logic as POST /provisioning/pools/:pool/numbers (and the dashboard's
 * Pools tab): src/custom-routes/provisioning/.utils/numbers.ts. To shrink a
 * pool, use the dashboard or POST /provisioning/pools/:pool/numbers/deactivate.
 *
 * Scenario 4 (dedicated) numbers are NOT pooled: they're bought on demand by
 * /caller-id/selection the first time a customer asks for one.
 *
 * For each number: search available local numbers -> purchase -> set Voice
 * URL to /twiml (so callbacks route through number-routing.ts) -> insert into
 * the pool's table. Re-running tops up: it buys `--count` MORE numbers.
 *
 * COST: each number is billed monthly by Twilio. `--dry-run` searches only.
 *
 * Reads: TWILIO_ACCOUNT_SID, TWILIO_API_KEY, TWILIO_API_SECRET,
 *        TWILIO_VOICE_PUBLIC_DOMAIN, DB_PATH.
 */
import 'dotenv/config';
import twilio from 'twilio';
import { normalisePublicDomain, requireEnv } from '../config.js';
import { CONFERENCE_PATHS } from '../custom-routes/conference/.utils/paths.js';
import { buyPoolNumbers, POOL_NAMES, searchNumbers } from '../custom-routes/provisioning/.utils/numbers.js';
import type { PoolName } from '../db/caller-id-inventory.js';
import { closeDb } from '../db/index.js';
import { createChildLogger } from '../logger/index.js';

const log = createChildLogger('provision-pool');

const LABELS: Record<PoolName, string> = { leased: 'leased (scenario 2)', 'one-way': 'one-way (scenario 3)' };

function arg(flag: string): string | undefined {
  const i = process.argv.indexOf(flag);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main(): Promise<void> {
  const pool = arg('--pool') as PoolName | undefined;
  if (!pool || !(POOL_NAMES as readonly string[]).includes(pool)) {
    throw new Error(`--pool is required: ${POOL_NAMES.join(' | ')}`);
  }
  const count = Number(arg('--count'));
  if (!Number.isInteger(count) || count < 1 || count > 20) {
    throw new Error('--count must be an integer 1-20');
  }
  const criteria = { count, country: (arg('--country') ?? 'US').toUpperCase(), areaCode: arg('--area-code') };
  const dryRun = process.argv.includes('--dry-run');

  const accountSid = requireEnv('TWILIO_ACCOUNT_SID');
  const client = twilio(requireEnv('TWILIO_API_KEY'), requireEnv('TWILIO_API_SECRET'), { accountSid });
  const voiceUrl = `https://${normalisePublicDomain(requireEnv('TWILIO_VOICE_PUBLIC_DOMAIN'))}${CONFERENCE_PATHS.callerTwiml}`;

  log.info({ pool: LABELS[pool], ...criteria, dryRun, voiceUrl }, 'Provisioning number pool');

  if (dryRun) {
    const available = await searchNumbers(client, criteria);
    console.log(`\nDry run - would buy for ${LABELS[pool]}:\n${available.map((n) => `  ${n.phoneNumber}  ${n.locality ?? ''} ${n.region ?? ''}`).join('\n')}\n`);
    return;
  }

  const result = await buyPoolNumbers(client, pool, criteria, voiceUrl);
  if (!result.ok) {
    throw new Error(`${result.reason}${result.available !== undefined ? ` (only ${result.available} available)` : ''}`);
  }
  console.log(`\nAdded ${result.bought.length} number(s) to ${LABELS[pool]}:\n${result.bought.map((n) => `  ${n.phoneNumber}`).join('\n')}\n`);
  if (result.failed.length) console.log(`Failed:\n${result.failed.map((f) => `  ${f.phoneNumber}: ${f.error}`).join('\n')}\n`);
}

main()
  .catch((err: unknown) => {
    log.fatal({ err }, 'Pool provisioning failed');
    process.exitCode = 1;
  })
  .finally(() => closeDb());
