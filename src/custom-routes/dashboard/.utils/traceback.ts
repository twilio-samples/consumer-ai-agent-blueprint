/**
 * Traceback: answer "who originated this call, for whom, and on what
 * authority?" from what a traceback request gives you - usually the calling
 * number, the called number and a time, sometimes a CallSid.
 *
 * Read-only. Joins what the app already stores, per call (keyed by conference
 * name = the business leg's CallSid):
 *
 *   outbound_call_attempts  the dial (attempt, outcome, final status)
 *   caller_id_selections    what authorised it: scenario, purpose, caller ID, the
 *                           authority decision, destination line type, and the
 *                           user's consent evidence (snapshot at selection time)
 *   onboarding_users        the user's current record, if they still exist
 *   leases                  scenario 2: the lease (and its purpose, for callbacks)
 *   events                  the call's timeline (incl. inbound callbacks and
 *                           bridge legs, which have their own CallSids)
 *
 * Matches outbound calls (by attempt), inbound calls (call.received) and
 * bridge legs (bridge.requested), so a request about any leg finds the call.
 *
 * Used by GET /dashboard/api/traceback and `npm run traceback`.
 */
import { leasedPool, selections } from '../../../db/caller-id-inventory.js';
import { getDb } from '../../../db/index.js';
import { onboardingUsers } from '../../../db/onboarding-users.js';

export interface TracebackQuery {
  /** Any leg's CallSid (business leg, AI leg or bridge leg). */
  callSid?: string;
  /** Calling number (the caller ID the far end saw). */
  from?: string;
  /** Called number. */
  to?: string;
  /** When the call happened (ISO-8601). Required unless callSid is given. */
  at?: string;
  /** Search window either side of `at`, in minutes (default 30). */
  windowMinutes?: number;
}

const DEFAULT_WINDOW_MINUTES = 30;
const MAX_MATCHES = 20;

/** Loose phone input to E.164, as the dashboard does: (312) 555-0123 -> +13125550123. */
export function normalizeNumber(raw: string | undefined): string | undefined {
  if (!raw?.trim()) return undefined;
  const digits = raw.trim().replace(/[\s().-]/g, '');
  if (/^\+[1-9]\d{6,14}$/.test(digits)) return digits;
  if (/^\d{10}$/.test(digits)) return `+1${digits}`;
  if (/^1\d{10}$/.test(digits)) return `+${digits}`;
  return digits; // leave it; it simply won't match
}

const db = () => getDb();
const parse = (json: string | null) => (json ? (JSON.parse(json) as Record<string, unknown>) : {});

/** Conference names (one per call) matching the query, newest first. */
function findCalls(q: TracebackQuery): string[] {
  const names = new Set<string>();
  if (q.callSid) {
    const sid = q.callSid.trim();
    const viaAttempt = db().prepare('SELECT call_sid FROM outbound_call_attempts WHERE call_sid = ?').get(sid) as
      | { call_sid: string }
      | undefined;
    if (viaAttempt) names.add(viaAttempt.call_sid);
    // Any leg: events carry both the leg's CallSid and the call's conference name.
    const viaEvents = db()
      .prepare('SELECT DISTINCT conference_name FROM events WHERE (call_sid = ? OR conference_name = ?) AND conference_name IS NOT NULL')
      .all(sid, sid) as { conference_name: string }[];
    for (const r of viaEvents) names.add(r.conference_name);
    return [...names];
  }

  if (!q.at) throw new Error('at is required unless callSid is given');
  const at = new Date(q.at);
  if (Number.isNaN(at.getTime())) throw new Error('at must be an ISO-8601 time');
  const windowMs = (q.windowMinutes ?? DEFAULT_WINDOW_MINUTES) * 60 * 1000;
  const since = new Date(at.getTime() - windowMs).toISOString();
  const until = new Date(at.getTime() + windowMs).toISOString();
  const from = normalizeNumber(q.from);
  const to = normalizeNumber(q.to);
  if (!from && !to) throw new Error('give from and/or to (or a callSid)');

  // Outbound dials: the far end saw caller_id calling destination.
  const attempts = db()
    .prepare(
      `SELECT call_sid FROM outbound_call_attempts
       WHERE call_sid IS NOT NULL AND created_at BETWEEN ? AND ?
         AND (? IS NULL OR caller_id = ?) AND (? IS NULL OR destination = ?)
       ORDER BY created_at DESC LIMIT ?`,
    )
    .all(since, until, from ?? null, from ?? null, to ?? null, to ?? null, MAX_MATCHES) as { call_sid: string }[];
  for (const r of attempts) names.add(r.call_sid);

  // Inbound calls and bridge legs, by the numbers on the leg.
  const legs = db()
    .prepare(
      `SELECT DISTINCT conference_name FROM events
       WHERE type IN ('call.received', 'bridge.requested') AND conference_name IS NOT NULL
         AND occurred_at BETWEEN ? AND ?
         AND (? IS NULL OR from_number = ?) AND (? IS NULL OR to_number = ?)
       ORDER BY occurred_at DESC LIMIT ?`,
    )
    .all(since, until, from ?? null, from ?? null, to ?? null, to ?? null, MAX_MATCHES) as { conference_name: string }[];
  for (const r of legs) names.add(r.conference_name);
  return [...names].slice(0, MAX_MATCHES);
}

type ConsentSource = 'selection_snapshot' | 'current_record' | 'none';

/** Everything known about one call, for a traceback answer. */
function traceCall(conferenceName: string) {
  const timeline = (
    db()
      .prepare(
        `SELECT occurred_at, type, call_sid, from_number, to_number, external_customer_id, selection_id, lease_id, direction, data
         FROM events WHERE conference_name = ? ORDER BY occurred_at`,
      )
      .all(conferenceName) as Record<string, string | null>[]
  ).map((e) => ({
    occurredAt: e.occurred_at!,
    type: e.type!,
    callSid: e.call_sid,
    from: e.from_number,
    to: e.to_number,
    data: parse(e.data ?? null),
  }));
  const received = (db().prepare(`SELECT * FROM events WHERE conference_name = ? AND type = 'call.received' ORDER BY occurred_at LIMIT 1`).get(conferenceName) ??
    undefined) as Record<string, string | null> | undefined;

  const attemptRow = db().prepare('SELECT * FROM outbound_call_attempts WHERE call_sid = ?').get(conferenceName) as
    | Record<string, string | null>
    | undefined;
  const selectionId = attemptRow?.selection_id ?? received?.selection_id ?? null;
  const selection = selectionId ? selections.get(selectionId) : undefined;
  const externalCustomerId = selection?.externalCustomerId ?? attemptRow?.external_customer_id ?? received?.external_customer_id ?? null;
  const leaseId = selection?.leaseId ?? received?.lease_id ?? null;
  const lease = leaseId ? leasedPool.get(leaseId) : undefined;

  const signals = (selection?.authority.signals ?? {}) as Record<string, unknown>;
  const current = externalCustomerId ? onboardingUsers.get(externalCustomerId) : undefined;
  // A business calling back has no selection: use the one that granted its lease.
  const leaseSelection = !selection && lease?.selectionId ? selections.get(lease.selectionId) : undefined;
  const leaseSignals = (leaseSelection?.authority.signals ?? {}) as Record<string, unknown>;
  // Prefer the snapshot taken when the call was authorised: it survives user
  // deletion and shows what was true then. Older selections predate it.
  let consent: Record<string, unknown> | null =
    ((signals.consent ?? leaseSignals.consent) as Record<string, unknown> | undefined) ?? null;
  let consentSource: ConsentSource = consent ? 'selection_snapshot' : 'none';
  if (!consent && current) {
    consent = {
      termsVersion: current.termsVersion,
      termsAcceptedAt: current.termsAcceptedAt,
      onboardedAt: current.createdAt,
      possessionApprovedAt: current.checkDetails.possession?.approvedAt ?? null,
      possessionChannel: current.checkDetails.possession?.channel ?? null,
      verificationSid: current.checkDetails.possession?.verificationSid ?? null,
    };
    consentSource = 'current_record';
  }

  const direction = attemptRow ? 'outbound' : (received?.direction ?? null);
  return {
    callSid: conferenceName,
    direction,
    from: attemptRow?.caller_id ?? received?.from_number ?? null,
    to: attemptRow?.destination ?? received?.to_number ?? null,
    startedAt: attemptRow?.created_at ?? timeline[0]?.occurredAt ?? null,
    finalStatus: attemptRow?.call_status ?? null,
    /** What the call was for: the selection's purpose, or the lease's for a scenario 2 callback. */
    purpose: selection?.purpose ?? lease?.purpose ?? null,
    attempt: attemptRow
      ? {
          attemptId: attemptRow.attempt_id,
          outcome: attemptRow.outcome,
          reason: attemptRow.reason,
          callStatus: attemptRow.call_status,
          createdAt: attemptRow.created_at,
        }
      : null,
    selection: selection
      ? {
          selectionId: selection.selectionId,
          type: selection.type,
          target: selection.target,
          outcome: selection.outcome,
          createdAt: selection.createdAt,
          callerId: selection.callerId,
          destination: selection.destination,
          purpose: selection.purpose ?? null,
          revokedAt: selection.revokedAt ?? null,
          revokedReason: selection.revokedReason ?? null,
          allowed: selection.authority.allowed ?? null,
          reasons: (selection.authority.reasons as string[] | undefined) ?? [],
          destinationCheck: signals.destination ?? null,
        }
      : null,
    user: externalCustomerId
      ? {
          externalCustomerId,
          stillOnboarded: !!current,
          current: current
            ? { tier: current.tier, possession: current.possessionStatus, expiresAt: current.expiresAt }
            : null,
          consent,
          consentSource,
        }
      : null,
    lease: lease
      ? {
          leaseId: lease.leaseId,
          poolNumber: lease.poolNumber,
          businessNumber: lease.businessNumber,
          purpose: lease.purpose,
          status: lease.status,
          leasedAt: lease.leasedAt,
          expiresAt: lease.expiresAt,
        }
      : null,
    timeline,
  };
}

export type TracebackCall = ReturnType<typeof traceCall>;

/** Calls matching the query, newest first, each with its full traceback record. */
export function traceback(q: TracebackQuery): { query: TracebackQuery; calls: TracebackCall[] } {
  const calls = findCalls(q)
    .map(traceCall)
    .sort((a, b) => (b.startedAt ?? '').localeCompare(a.startedAt ?? ''));
  return { query: q, calls };
}
