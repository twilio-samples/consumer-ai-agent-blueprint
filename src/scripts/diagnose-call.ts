/**
 * Explain what happened on a call: our event timeline plus Twilio's records.
 * Read-only.
 *
 *   npm run diagnose                 the most recent call
 *   npm run diagnose -- CA...        a call by its conference name (business leg CallSid)
 *
 * Prints:
 *   1. the app's events for the call (call.received, joins/leaves, bridge, agent tools...)
 *   2. every call leg involved, as Twilio saw it (direction, from/to, status, duration)
 *   3. each leg's webhook requests and responses (what TwiML Twilio got)
 *   4. Twilio alerts (debugger errors/warnings) raised during the call
 */
import './.utils/quiet-logs.js';
import twilio from 'twilio';
import { closeDb, getDb } from '../db/index.js';
import { readEnv } from './.utils/env-file.js';

interface EventRow {
  occurred_at: string;
  type: string;
  call_sid: string | null;
  from_number: string | null;
  to_number: string | null;
  data: string;
}

const short = (iso: string) => iso.slice(11, 23);

async function main(): Promise<void> {
  const env = readEnv();
  process.env.DB_PATH ??= env.DB_PATH || './data/app.db';
  const db = getDb();

  const arg = process.argv.slice(2).find((a) => /^CA[0-9a-f]{32}$/i.test(a));
  const conferenceName =
    arg ??
    (db.prepare(`SELECT conference_name FROM events WHERE type = 'call.received' ORDER BY occurred_at DESC LIMIT 1`).get() as
      | { conference_name: string }
      | undefined)?.conference_name;
  if (!conferenceName) throw new Error('No calls recorded yet.');

  const events = db
    .prepare(`SELECT occurred_at, type, call_sid, from_number, to_number, data FROM events WHERE conference_name = ? ORDER BY occurred_at`)
    .all(conferenceName) as unknown as EventRow[];
  if (!events.length) throw new Error(`No events for ${conferenceName}.`);

  console.log(`\nCall ${conferenceName}\n\n1. App events (UTC)`);
  for (const e of events) {
    const data = e.data === '{}' ? '' : ` ${e.data}`;
    const nums = e.from_number || e.to_number ? ` ${e.from_number ?? '?'} -> ${e.to_number ?? '?'}` : '';
    console.log(`  ${short(e.occurred_at)}  ${e.type.padEnd(32)} ${e.call_sid ?? ''}${nums}${data}`);
  }

  const client = twilio(env.TWILIO_ACCOUNT_SID!, env.TWILIO_AUTH_TOKEN!);
  const legSids = [...new Set([conferenceName, ...events.map((e) => e.call_sid).filter((s): s is string => !!s && s.startsWith('CA'))])];

  console.log('\n2. Call legs (Twilio)');
  for (const sid of legSids) {
    try {
      const c = await client.calls(sid).fetch();
      console.log(`  ${sid}  ${c.direction.padEnd(13)} ${c.from} -> ${c.to}  ${c.status} ${c.duration ?? 0}s`);
    } catch (err) {
      console.log(`  ${sid}  (not found: ${(err as Error).message})`);
    }
  }

  console.log('\n3. Webhooks Twilio called, and what we answered');
  let webhookCount = 0;
  for (const sid of legSids) {
    const calls = await client.calls(sid).events.list({ limit: 20 }).catch(() => []);
    webhookCount += calls.length;
    for (const ev of calls.reverse()) {
      const req = (ev.request ?? {}) as { url?: string };
      const res = (ev.response ?? {}) as { response_code?: number; response_body?: string };
      const body = String(res.response_body ?? '').replace(/\s+/g, ' ').slice(0, 160);
      console.log(`  ${sid.slice(0, 10)}…  ${req.url ?? '?'} -> ${res.response_code ?? '?'}  ${body}`);
    }
  }
  if (!webhookCount) console.log('  none returned (Twilio only keeps call webhook history for a limited time)');

  const start = new Date(new Date(events[0]!.occurred_at).getTime() - 60_000);
  const end = new Date(new Date(events.at(-1)!.occurred_at).getTime() + 60_000);
  const alerts = await client.monitor.v1.alerts.list({ startDate: start, endDate: end, limit: 30 });
  console.log(`\n4. Twilio alerts ${start.toISOString().slice(11, 19)}-${end.toISOString().slice(11, 19)} UTC`);
  if (!alerts.length) console.log('  none');
  for (const a of alerts) {
    const full = await client.monitor.v1.alerts(a.sid).fetch();
    const text = decodeURIComponent(full.alertText ?? '').replace(/\+/g, ' ').slice(0, 200);
    const mine = legSids.includes(full.resourceSid) ? '' : '  (another resource)';
    console.log(`  ${full.dateCreated.toISOString().slice(11, 19)}  ${full.errorCode}  ${full.resourceSid}${mine}  ${text}`);
    console.log(`           https://www.twilio.com/docs/api/errors/${full.errorCode}`);
  }
  console.log('');
}

main()
  .catch((err: unknown) => {
    console.error(`Diagnose failed: ${(err as Error).message}`);
    process.exitCode = 1;
  })
  .finally(() => closeDb());
