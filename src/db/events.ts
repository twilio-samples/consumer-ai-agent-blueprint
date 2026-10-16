/**
 * Lifecycle events: an append-only record of what happened on each call,
 * for the dashboard and for debugging.
 *
 * `recordEvent()` NEVER throws - a logging failure must not break a call.
 * Event types live in `EVENT_TYPES`; add new ones there so the dashboard can
 * label them.
 */
import { randomUUID } from 'node:crypto';
import { createChildLogger } from '../logger/index.js';
import { getDb } from './index.js';

const log = createChildLogger('events');

/** Every event type the app records, with a short human label. */
export const EVENT_TYPES = {
  'call.received': 'Customer leg answered (/twiml)',
  'call.static_message': 'Shared-number message played',
  'call.answering_machine': 'Answering machine detected',
  'call.status': 'Outbound call status changed',
  'conference.started': 'Conference started',
  'conference.participant_joined': 'Participant joined',
  'conference.participant_left': 'Participant left',
  'conference.ended': 'Conference ended',
  'agent.add_attempted': 'AI participant add attempted',
  'agent.add_failed': 'AI participant failed to join',
  'agent.gave_up': 'AI unavailable - caller apologised to',
  'agent.connected': 'AI leg requested TwiML',
  'bridge.requested': 'Primary user bridged in',
  'bridge.failed': 'Primary user could not be reached (busy, no answer, failed)',
  'agent.ended_call': 'AI ended the call (end_call tool)',
  'agent.left_call': 'AI left; business and consumer stay connected (leave_call tool)',
  'verification.result': 'Caller ID verification result',
} as const;

export type EventType = keyof typeof EVENT_TYPES;

export interface EventInput {
  type: EventType;
  callSid?: string | null;
  conferenceName?: string | null;
  externalCustomerId?: string | null;
  direction?: string | null;
  fromNumber?: string | null;
  toNumber?: string | null;
  leaseId?: string | null;
  selectionId?: string | null;
  data?: Record<string, unknown>;
}

export interface EventRecord extends Required<Omit<EventInput, 'data'>> {
  eventId: string;
  occurredAt: string;
  data: Record<string, unknown>;
}

export function recordEvent(input: EventInput): void {
  try {
    getDb()
      .prepare(
        `INSERT INTO events (event_id, type, occurred_at, call_sid, conference_name, external_customer_id,
           direction, from_number, to_number, lease_id, selection_id, data)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        `EV${randomUUID().replace(/-/g, '')}`,
        input.type,
        new Date().toISOString(),
        input.callSid ?? null,
        input.conferenceName ?? null,
        input.externalCustomerId ?? null,
        input.direction ?? null,
        input.fromNumber ?? null,
        input.toNumber ?? null,
        input.leaseId ?? null,
        input.selectionId ?? null,
        JSON.stringify(input.data ?? {}),
      );
  } catch (err) {
    log.error({ err, type: input.type }, 'Failed to record event');
  }
}

function fromRow(r: Record<string, string | null>): EventRecord {
  return {
    eventId: r.event_id!,
    type: r.type as EventType,
    occurredAt: r.occurred_at!,
    callSid: r.call_sid ?? null,
    conferenceName: r.conference_name ?? null,
    externalCustomerId: r.external_customer_id ?? null,
    direction: r.direction ?? null,
    fromNumber: r.from_number ?? null,
    toNumber: r.to_number ?? null,
    leaseId: r.lease_id ?? null,
    selectionId: r.selection_id ?? null,
    data: JSON.parse(r.data ?? '{}') as Record<string, unknown>,
  };
}

export const events = {
  /** Newest first, optionally filtered. */
  list(filter: { type?: string; externalCustomerId?: string; conferenceName?: string; limit?: number } = {}): EventRecord[] {
    const rows = getDb()
      .prepare(
        `SELECT * FROM events
         WHERE (? IS NULL OR type = ?)
           AND (? IS NULL OR external_customer_id = ?)
           AND (? IS NULL OR conference_name = ?)
         ORDER BY occurred_at DESC LIMIT ?`,
      )
      .all(
        filter.type ?? null, filter.type ?? null,
        filter.externalCustomerId ?? null, filter.externalCustomerId ?? null,
        filter.conferenceName ?? null, filter.conferenceName ?? null,
        Math.min(filter.limit ?? 200, 1000),
      ) as Record<string, string | null>[];
    return rows.map(fromRow);
  },

  /**
   * Calls currently in progress: a `call.received` with no `conference.ended`
   * (or `call.static_message` / `call.answering_machine`, which end without one)
   * for the same conference, within the last 4 hours (call-context TTL).
   */
  activeCalls(): EventRecord[] {
    const since = new Date(Date.now() - 4 * 60 * 60 * 1000).toISOString();
    const rows = getDb()
      .prepare(
        `SELECT r.* FROM events r
         WHERE r.type = 'call.received' AND r.occurred_at >= ?
           AND NOT EXISTS (
             SELECT 1 FROM events e
             WHERE e.conference_name = r.conference_name
               AND e.type IN ('conference.ended', 'call.static_message', 'call.answering_machine')
           )
         ORDER BY r.occurred_at DESC`,
      )
      .all(since) as Record<string, string | null>[];
    return rows.map(fromRow);
  },

  countSince(type: EventType, sinceIso: string): number {
    const row = getDb()
      .prepare('SELECT COUNT(*) AS n FROM events WHERE type = ? AND occurred_at >= ?')
      .get(type, sinceIso) as { n: number };
    return row.n;
  },
};
