/**
 * Close calls the app still shows as active but Twilio says are over (e.g. the
 * server was killed mid-call and never got the conference-end event).
 *
 *   npm run reconcile               fix them
 *   npm run reconcile -- --dry-run  just show what would change
 *
 * Asks Twilio for each call's real status; live calls are left alone. Nothing
 * is deleted: each finished call gets a closing `conference.ended` event marked
 * `source: reconcile`. The server also does this automatically at startup.
 */
import './.utils/quiet-logs.js';
import twilio from 'twilio';
import { reconcileActiveCalls } from '../custom-routes/conference/.utils/reconcile-calls.js';
import { closeDb } from '../db/index.js';
import { readEnv } from './.utils/env-file.js';

async function main(): Promise<void> {
  const env = readEnv();
  if (!env.TWILIO_ACCOUNT_SID || !env.TWILIO_AUTH_TOKEN) throw new Error('No Twilio credentials in .env - run npm run setup first.');
  process.env.DB_PATH ??= env.DB_PATH || './data/app.db';
  const dryRun = process.argv.includes('--dry-run');

  const client = twilio(env.TWILIO_ACCOUNT_SID, env.TWILIO_AUTH_TOKEN);
  const r = await reconcileActiveCalls(client, { dryRun });

  console.log(`Calls shown as active: ${r.checked}`);
  for (const c of r.closed) console.log(`  ${dryRun ? 'would close' : 'closed'}  ${c.conferenceName}  (Twilio: ${c.twilioStatus})`);
  for (const sid of r.stillLive) console.log(`  still live  ${sid}  (left alone)`);
  for (const e of r.errors) console.log(`  couldn't check  ${e.conferenceName}: ${e.error}`);
  if (!r.checked) console.log('  nothing to do');
  if (r.closed.length && !dryRun) console.log('\nThe dashboard updates on its next refresh.');
}

main()
  .catch((err: unknown) => {
    console.error(`Reconcile failed: ${(err as Error).message}`);
    process.exitCode = 1;
  })
  .finally(() => closeDb());
