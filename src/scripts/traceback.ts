/**
 * Answer a traceback request: who originated a call, for whom, and on what
 * authority. Read-only; reads the local database only.
 *
 *   npm run traceback -- CA...                                   any leg's CallSid
 *   npm run traceback -- --from +1... --to +1... --at 2026-11-20T15:04:00Z [--window 30]
 *   npm run traceback -- ... --json                              machine-readable
 *
 * Numbers can be loose ((312) 555-0123). --at is the time from the request
 * (any format Date understands; give a timezone), --window minutes either side.
 * The same answer is on the dashboard: Audit > Traceback.
 */
import './.utils/quiet-logs.js';
import { traceback, type TracebackCall, type TracebackQuery } from '../custom-routes/dashboard/.utils/traceback.js';
import { closeDb } from '../db/index.js';
import { readEnv } from './.utils/env-file.js';

function parseArgs(argv: string[]): TracebackQuery & { json: boolean } {
  const value = (flag: string) => {
    const i = argv.indexOf(flag);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const at = value('--at');
  return {
    callSid: argv.find((a) => /^CA[0-9a-f]{32}$/i.test(a)) ?? value('--call-sid'),
    from: value('--from'),
    to: value('--to'),
    at: at ? new Date(at).toISOString() : undefined,
    windowMinutes: value('--window') ? Number(value('--window')) : undefined,
    json: argv.includes('--json'),
  };
}

const line = (label: string, value: unknown) => console.log(`  ${label.padEnd(22)} ${value ?? '—'}`);

function print(call: TracebackCall): void {
  console.log(`\n=== ${call.callSid} (${call.direction ?? 'unknown direction'}) ===`);
  line('From → to', `${call.from ?? '?'} → ${call.to ?? '?'}`);
  line('Started', call.startedAt);
  line('Final status', call.finalStatus);
  line('Purpose', call.purpose);

  console.log('\nAuthorised by');
  if (call.selection) {
    const s = call.selection;
    line('Selection', `${s.selectionId} (${s.outcome}, ${s.createdAt})`);
    line('Scenario', `${s.type} → target ${s.target}`);
    line('Caller ID', s.callerId);
    line('Authority', `${s.allowed ? 'allowed' : 'denied'}${s.reasons.length ? `: ${s.reasons.join(', ')}` : ''}`);
    const d = s.destinationCheck as { lineType?: string | null; source?: string; error?: string } | null;
    line('Destination line type', d ? `${d.lineType ?? d.error ?? 'unknown'} (${d.source})` : 'not checked');
    if (s.revokedAt) line('Revoked', `${s.revokedAt} (${s.revokedReason})`);
  } else {
    line('Selection', call.direction === 'outbound' ? 'none found' : 'n/a (inbound call)');
  }
  if (call.attempt) line('Attempt', `${call.attempt.attemptId} (${call.attempt.outcome})`);
  if (call.lease) line('Lease', `${call.lease.leaseId} ${call.lease.poolNumber} ↔ ${call.lease.businessNumber}${call.lease.purpose ? ` · ${call.lease.purpose}` : ''}`);

  console.log('\nActing for');
  if (call.user) {
    const u = call.user;
    line('User', `${u.externalCustomerId}${u.stillOnboarded ? '' : ' (since deleted)'}`);
    const c = (u.consent ?? {}) as Record<string, unknown>;
    line('Consent evidence', u.consentSource === 'none' ? 'none recorded' : `from ${u.consentSource.replace('_', ' ')}`);
    if (u.consent) {
      line('  Terms', `${c.termsVersion ?? '?'} accepted ${c.termsAcceptedAt ?? '?'}`);
      line('  OTP possession', c.possessionApprovedAt ? `approved ${c.possessionApprovedAt} via ${c.possessionChannel} (${c.verificationSid})` : 'not approved');
      line('  Onboarded', c.onboardedAt);
    }
  } else {
    line('User', 'not bound to a user (e.g. a call to the main number)');
  }

  console.log('\nTimeline');
  for (const e of call.timeline) {
    const extra = Object.entries(e.data)
      .filter(([, v]) => v !== undefined && v !== null && v !== '')
      .map(([k, v]) => `${k}=${typeof v === 'object' ? JSON.stringify(v) : v}`)
      .join(' ');
    console.log(`  ${e.occurredAt.slice(0, 19)}Z  ${e.type.padEnd(28)} ${e.callSid ?? ''} ${extra}`);
  }
}

function main(): void {
  const env = readEnv();
  process.env.DB_PATH ??= env.DB_PATH || './data/app.db';
  const { json, ...query } = parseArgs(process.argv.slice(2));
  if (!query.callSid && !(query.at && (query.from || query.to))) {
    console.error('Usage: npm run traceback -- CA...   or   --from <number> --to <number> --at <time> [--window <minutes>] [--json]');
    process.exit(2);
  }
  const result = traceback(query);
  if (json) {
    console.log(JSON.stringify(result, null, 2));
  } else if (!result.calls.length) {
    console.log('No matching call found. Widen --window, or check the numbers and the time zone of --at.');
  } else {
    console.log(`${result.calls.length} matching call(s), newest first. Twilio's own records for a call: npm run diagnose -- <CallSid>`);
    result.calls.forEach(print);
  }
  closeDb();
}

main();
