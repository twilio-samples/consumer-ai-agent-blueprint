/**
 * Point every webhook this app owns at `domain`. Run after the public domain
 * changes (free ngrok gives a new one on every restart):
 *
 *   TwiML App            Voice URL -> /conference/agent-twiml
 *   main number          Voice URL -> /twiml
 *   leased + one-way pool numbers, assigned dedicated numbers -> /twiml
 */
import type { Twilio } from 'twilio';
import { getDb } from '../../db/index.js';
import { callerTwimlUrl, DEFAULT_TWIML_APP_NAME, provisionTwimlApp } from './twilio-resources.js';

export interface RepointResult {
  twimlApp: string;
  updated: string[];
  failed: { phoneNumber: string; error: string }[];
}

/** Every phone number this app answers: the main number plus active pool / dedicated numbers. */
function appNumbers(mainNumber: string | undefined): { phoneNumber: string; phoneSid?: string }[] {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT phone_number, phone_sid FROM leased_pool_numbers WHERE status = 'active'
       UNION SELECT phone_number, phone_sid FROM one_way_pool_numbers WHERE status = 'active'
       UNION SELECT phone_number, phone_sid FROM dedicated_numbers WHERE status = 'assigned'`,
    )
    .all() as { phone_number: string; phone_sid: string }[];
  const list: { phoneNumber: string; phoneSid?: string }[] = rows.map((r) => ({ phoneNumber: r.phone_number, phoneSid: r.phone_sid }));
  if (mainNumber && !list.some((n) => n.phoneNumber === mainNumber)) list.unshift({ phoneNumber: mainNumber });
  return list;
}

export async function repointWebhooks(
  client: Twilio,
  domain: string,
  opts: { mainNumber?: string; twimlAppName?: string } = {},
): Promise<RepointResult> {
  const app = await provisionTwimlApp(client, domain, opts.twimlAppName ?? DEFAULT_TWIML_APP_NAME);
  const result: RepointResult = { twimlApp: app.sid, updated: [], failed: [] };

  for (const n of appNumbers(opts.mainNumber)) {
    try {
      const sid = n.phoneSid ?? (await client.incomingPhoneNumbers.list({ phoneNumber: n.phoneNumber, limit: 1 }))[0]?.sid;
      if (!sid) throw new Error('not on this account');
      await client.incomingPhoneNumbers(sid).update({ voiceUrl: callerTwimlUrl(domain), voiceMethod: 'POST' });
      result.updated.push(n.phoneNumber);
    } catch (err) {
      result.failed.push({ phoneNumber: n.phoneNumber, error: (err as Error).message });
    }
  }
  return result;
}
