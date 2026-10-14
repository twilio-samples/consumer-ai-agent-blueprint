/**
 * Buy US numbers for a caller-ID pool and register them in the database.
 *
 *   npm run provision:pool -- --pool leased   --count 5
 *   npm run provision:pool -- --pool one-way  --count 3
 *   npm run provision:pool -- --pool dedicated --count 2   # scenario 4 reserve
 *   ... [--area-code 312] [--dry-run]
 *
 * For each number: search available US local numbers -> purchase -> set Voice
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
import { closeDb } from '../db/index.js';
import { dedicatedNumbers, leasedPool, oneWayPool, type PoolName } from '../db/caller-id-inventory.js';
import { createChildLogger } from '../logger/index.js';

const log = createChildLogger('provision-pool');

const POOLS: Record<PoolName, { register: (n: { phoneNumber: string; phoneSid: string; areaCode: string | null }) => void; label: string }> = {
  leased: { register: (n) => leasedPool.addNumber(n), label: 'leased (scenario 2)' },
  'one-way': { register: (n) => oneWayPool.addNumber(n), label: 'one-way (scenario 3)' },
  dedicated: { register: (n) => dedicatedNumbers.addReserved(n), label: 'dedicated reserve (scenario 4)' },
};

function arg(flag: string): string | undefined {
  const i = process.argv.indexOf(flag);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

/** US NANP area code = digits 2-4 of +1NXXNXXXXXX. */
const areaCodeOf = (e164: string) => (e164.startsWith('+1') ? e164.slice(2, 5) : null);

async function main(): Promise<void> {
  const pool = arg('--pool') as PoolName | undefined;
  if (!pool || !(pool in POOLS)) {
    throw new Error(`--pool is required: ${Object.keys(POOLS).join(' | ')}`);
  }
  const count = Number(arg('--count'));
  if (!Number.isInteger(count) || count < 1 || count > 20) {
    throw new Error('--count must be an integer 1-20');
  }
  const areaCode = arg('--area-code');
  const dryRun = process.argv.includes('--dry-run');

  const accountSid = requireEnv('TWILIO_ACCOUNT_SID');
  const client = twilio(requireEnv('TWILIO_API_KEY'), requireEnv('TWILIO_API_SECRET'), { accountSid });
  const voiceUrl = `https://${normalisePublicDomain(requireEnv('TWILIO_VOICE_PUBLIC_DOMAIN'))}${CONFERENCE_PATHS.callerTwiml}`;

  log.info({ pool: POOLS[pool].label, count, areaCode, dryRun, voiceUrl }, 'Provisioning number pool');

  const available = await client.availablePhoneNumbers('US').local.list({
    voiceEnabled: true,
    excludeAllAddressRequired: true,
    ...(areaCode && { areaCode: Number(areaCode) }),
    limit: count,
  });
  if (available.length < count) {
    throw new Error(`Only ${available.length} numbers available${areaCode ? ` in area code ${areaCode}` : ''}; need ${count}`);
  }

  if (dryRun) {
    console.log(`\nDry run - would buy for ${POOLS[pool].label}:\n${available.map((n) => `  ${n.phoneNumber}  ${n.locality ?? ''} ${n.region ?? ''}`).join('\n')}\n`);
    return;
  }

  const bought: string[] = [];
  for (const candidate of available) {
    const purchased = await client.incomingPhoneNumbers.create({
      phoneNumber: candidate.phoneNumber,
      voiceUrl,
      voiceMethod: 'POST',
      friendlyName: `caller-id-pool:${pool}`,
    });
    POOLS[pool].register({
      phoneNumber: purchased.phoneNumber,
      phoneSid: purchased.sid,
      areaCode: areaCodeOf(purchased.phoneNumber),
    });
    bought.push(purchased.phoneNumber);
    log.info({ phoneNumber: purchased.phoneNumber, phoneSid: purchased.sid, pool }, 'Number purchased and registered');
  }

  console.log(`\nAdded ${bought.length} number(s) to ${POOLS[pool].label}:\n${bought.map((n) => `  ${n}`).join('\n')}\n`);
}

main()
  .catch((err: unknown) => {
    log.fatal({ err }, 'Pool provisioning failed');
    process.exitCode = 1;
  })
  .finally(() => closeDb());
