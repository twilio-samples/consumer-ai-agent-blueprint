/**
 * Check the setup end to end without changing anything:
 *   npm run doctor
 * .env complete, credentials valid, TwiML App / Verify Service present, every
 * number pointed at the current domain, server reachable through the tunnel.
 */
import './.utils/quiet-logs.js';
import { closeDb } from '../db/index.js';
import { runChecks, printChecks } from './.utils/checks.js';
import { readEnv } from './.utils/env-file.js';

async function main(): Promise<void> {
  const env = readEnv();
  process.env.DB_PATH ??= env.DB_PATH || './data/app.db';
  const checks = await runChecks(env);
  printChecks(checks);
  const failed = checks.filter((c) => c.status === 'fail').length;
  const warned = checks.filter((c) => c.status === 'warn').length;
  console.log(`\n${failed ? `${failed} problem(s)` : 'All good'}${warned ? `, ${warned} warning(s)` : ''}.`);
  if (failed) process.exitCode = 1;
}

main()
  .catch((err: unknown) => {
    console.error(`Doctor failed: ${(err as Error).message}`);
    process.exitCode = 1;
  })
  .finally(() => closeDb());
