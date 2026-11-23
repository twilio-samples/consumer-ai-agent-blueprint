/**
 * Repositories for the caller-ID number inventory:
 *   leasedPool    - scenario 2 numbers + leases (exclusive per customer/business pair)
 *   oneWayPool    - scenario 3 shared numbers (never blocked)
 *   dedicated     - scenario 4 one-number-per-customer
 *   selections    - audit trail of every /caller-id/selection request
 *   callAttempts  - every place-outbound-call invocation, tied to its selection
 *   verifiedCallerIds - scenario 1: customer numbers verified as Twilio caller IDs
 *
 * Writes that must not race (lease allocation, dedicated assignment) run in a
 * single SQLite transaction. node:sqlite is synchronous, so a transaction can't
 * interleave with another request in this process.
 */
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { getDb } from './index.js';

const nowIso = () => new Date().toISOString();

function inTransaction<T>(db: DatabaseSync, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export interface PoolNumberInput {
  phoneNumber: string;
  phoneSid: string;
  areaCode?: string | null;
}

// --- Scenario 2: leased pool ---------------------------------------------------

export interface Lease {
  leaseId: string;
  poolNumber: string;
  externalCustomerId: string;
  businessNumber: string;
  status: 'active' | 'expired' | 'released';
  purpose: string | null;
  context: Record<string, unknown>;
  leasedAt: string;
  expiresAt: string;
  endedAt: string | null;
  lastCallAt: string | null;
  /** Greeting for callbacks on this lease. null = TAC default, '' = silent. */
  inboundGreeting: string | null;
  /** The selection that last granted this lease (consent evidence for callbacks). */
  selectionId: string | null;
}

interface LeaseRow {
  lease_id: string;
  pool_number: string;
  external_customer_id: string;
  business_number: string;
  status: Lease['status'];
  purpose: string | null;
  context: string;
  leased_at: string;
  expires_at: string;
  ended_at: string | null;
  last_call_at: string | null;
  inbound_greeting?: string | null;
  selection_id?: string | null;
}

function leaseFromRow(row: LeaseRow): Lease {
  return {
    leaseId: row.lease_id,
    poolNumber: row.pool_number,
    externalCustomerId: row.external_customer_id,
    businessNumber: row.business_number,
    status: row.status,
    purpose: row.purpose,
    context: JSON.parse(row.context) as Record<string, unknown>,
    leasedAt: row.leased_at,
    expiresAt: row.expires_at,
    endedAt: row.ended_at,
    lastCallAt: row.last_call_at,
    inboundGreeting: row.inbound_greeting ?? null,
    selectionId: row.selection_id ?? null,
  };
}

export type LeaseAllocation =
  | { outcome: 'reused'; lease: Lease }
  | { outcome: 'created'; lease: Lease }
  | { outcome: 'pool_exhausted' };

export const leasedPool = {
  addNumber({ phoneNumber, phoneSid, areaCode }: PoolNumberInput): void {
    const now = nowIso();
    getDb()
      .prepare(
        `INSERT INTO leased_pool_numbers (phone_number, phone_sid, status, area_code, created_at, updated_at)
         VALUES (?, ?, 'active', ?, ?, ?)
         ON CONFLICT (phone_number) DO UPDATE SET phone_sid = excluded.phone_sid, status = 'active', updated_at = excluded.updated_at`,
      )
      .run(phoneNumber, phoneSid, areaCode ?? null, now, now);
  },

  isPoolNumber(phoneNumber: string): boolean {
    return !!getDb()
      .prepare(`SELECT 1 FROM leased_pool_numbers WHERE phone_number = ? AND status = 'active'`)
      .get(phoneNumber);
  },

  /**
   * Get or create the lease for (customer, business).
   *   - an unexpired active lease for the pair is reused (and its TTL extended
   *     if the new request asks for longer)
   *   - otherwise pick the active pool number with the fewest active leases
   *     that has NO active lease to this business (the callback route must be
   *     unique per (pool number, business))
   */
  allocate(
    externalCustomerId: string,
    businessNumber: string,
    ttlSeconds: number,
    purpose: string | undefined,
  ): LeaseAllocation {
    const db = getDb();
    return inTransaction(db, () => {
      const now = new Date();
      const requestedExpiry = new Date(now.getTime() + ttlSeconds * 1000).toISOString();

      // Expire anything past its time first, so it can't block allocation.
      db.prepare(`UPDATE leases SET status = 'expired', ended_at = ? WHERE status = 'active' AND expires_at <= ?`).run(
        now.toISOString(),
        now.toISOString(),
      );

      const existing = db
        .prepare(
          `SELECT * FROM leases WHERE external_customer_id = ? AND business_number = ? AND status = 'active'
           ORDER BY leased_at DESC LIMIT 1`,
        )
        .get(externalCustomerId, businessNumber) as LeaseRow | undefined;

      if (existing) {
        const expiresAt = requestedExpiry > existing.expires_at ? requestedExpiry : existing.expires_at;
        db.prepare(`UPDATE leases SET expires_at = ?, purpose = COALESCE(?, purpose) WHERE lease_id = ?`).run(
          expiresAt,
          purpose ?? null,
          existing.lease_id,
        );
        return {
          outcome: 'reused',
          lease: leaseFromRow({ ...existing, expires_at: expiresAt, purpose: purpose ?? existing.purpose }),
        };
      }

      const candidate = db
        .prepare(
          `SELECT n.phone_number,
                  (SELECT COUNT(*) FROM leases l WHERE l.pool_number = n.phone_number AND l.status = 'active') AS active_leases
           FROM leased_pool_numbers n
           WHERE n.status = 'active'
             AND NOT EXISTS (
               SELECT 1 FROM leases l
               WHERE l.pool_number = n.phone_number AND l.business_number = ? AND l.status = 'active'
             )
           ORDER BY active_leases ASC, n.phone_number ASC
           LIMIT 1`,
        )
        .get(businessNumber) as { phone_number: string } | undefined;

      if (!candidate) return { outcome: 'pool_exhausted' };

      const row: LeaseRow = {
        lease_id: `LS${randomUUID().replace(/-/g, '')}`,
        pool_number: candidate.phone_number,
        external_customer_id: externalCustomerId,
        business_number: businessNumber,
        status: 'active',
        purpose: purpose ?? null,
        context: '{}',
        leased_at: now.toISOString(),
        expires_at: requestedExpiry,
        ended_at: null,
        last_call_at: null,
      };
      db.prepare(
        `INSERT INTO leases (lease_id, pool_number, external_customer_id, business_number, status, purpose, context, leased_at, expires_at)
         VALUES (?, ?, ?, ?, 'active', ?, '{}', ?, ?)`,
      ).run(row.lease_id, row.pool_number, row.external_customer_id, row.business_number, row.purpose, row.leased_at, row.expires_at);
      return { outcome: 'created', lease: leaseFromRow(row) };
    });
  },

  /** Callback routing: the active lease for a call to `poolNumber` from `businessNumber`. */
  findActiveRoute(poolNumber: string, businessNumber: string): Lease | undefined {
    const row = getDb()
      .prepare(
        `SELECT * FROM leases WHERE pool_number = ? AND business_number = ? AND status = 'active' AND expires_at > ?`,
      )
      .get(poolNumber, businessNumber, nowIso()) as LeaseRow | undefined;
    return row ? leaseFromRow(row) : undefined;
  },

  get(leaseId: string): Lease | undefined {
    const row = getDb().prepare('SELECT * FROM leases WHERE lease_id = ?').get(leaseId) as LeaseRow | undefined;
    return row ? leaseFromRow(row) : undefined;
  },

  /** Record that a call happened on this lease, merging into its context. */
  touch(leaseId: string, contextPatch: Record<string, unknown> = {}): void {
    const lease = this.get(leaseId);
    if (!lease) return;
    getDb()
      .prepare('UPDATE leases SET last_call_at = ?, context = ? WHERE lease_id = ?')
      .run(nowIso(), JSON.stringify({ ...lease.context, ...contextPatch }), leaseId);
  },

  /** Set the greeting for callbacks on this lease (latest selection wins). */
  setInboundGreeting(leaseId: string, greeting: string | null): void {
    getDb().prepare('UPDATE leases SET inbound_greeting = ? WHERE lease_id = ?').run(greeting, leaseId);
  },

  /** Link the lease to the selection that (re)granted it; the latest grant wins. */
  setSelection(leaseId: string, selectionId: string): void {
    getDb().prepare('UPDATE leases SET selection_id = ? WHERE lease_id = ?').run(selectionId, leaseId);
  },

  release(leaseId: string): boolean {
    const result = getDb()
      .prepare(`UPDATE leases SET status = 'released', ended_at = ? WHERE lease_id = ? AND status = 'active'`)
      .run(nowIso(), leaseId);
    return Number(result.changes) > 0;
  },

  /**
   * End a customer's active leases. Optionally narrow to one business or one
   * lease. Returns the leases that were released (so the caller can audit them).
   */
  releaseForCustomer(
    externalCustomerId: string,
    filter: { businessNumber?: string; leaseId?: string } = {},
  ): Lease[] {
    const db = getDb();
    return inTransaction(db, () => {
      const rows = db
        .prepare(
          `SELECT * FROM leases
           WHERE external_customer_id = ? AND status = 'active'
             AND (? IS NULL OR business_number = ?)
             AND (? IS NULL OR lease_id = ?)`,
        )
        .all(
          externalCustomerId,
          filter.businessNumber ?? null,
          filter.businessNumber ?? null,
          filter.leaseId ?? null,
          filter.leaseId ?? null,
        ) as unknown as LeaseRow[];
      const endedAt = nowIso();
      const update = db.prepare(`UPDATE leases SET status = 'released', ended_at = ? WHERE lease_id = ?`);
      for (const row of rows) update.run(endedAt, row.lease_id);
      return rows.map((row) => leaseFromRow({ ...row, status: 'released', ended_at: endedAt }));
    });
  },

  /** Mark expired leases. Returns how many changed. Called by the expiry sweeper. */
  expireDue(): number {
    const now = nowIso();
    const result = getDb()
      .prepare(`UPDATE leases SET status = 'expired', ended_at = ? WHERE status = 'active' AND expires_at <= ?`)
      .run(now, now);
    return Number(result.changes);
  },
};

// --- Scenario 3: one-way pool ---------------------------------------------------

export interface OneWayPoolNumber {
  phoneNumber: string;
  areaCode: string | null;
  useCount: number;
  lastUsedAt: string | null;
  reputationScore: number | null;
  tags: string[];
}

export const oneWayPool = {
  addNumber({ phoneNumber, phoneSid, areaCode }: PoolNumberInput): void {
    const now = nowIso();
    getDb()
      .prepare(
        `INSERT INTO one_way_pool_numbers (phone_number, phone_sid, status, area_code, created_at, updated_at)
         VALUES (?, ?, 'active', ?, ?, ?)
         ON CONFLICT (phone_number) DO UPDATE SET phone_sid = excluded.phone_sid, status = 'active', updated_at = excluded.updated_at`,
      )
      .run(phoneNumber, phoneSid, areaCode ?? null, now, now);
  },

  isPoolNumber(phoneNumber: string): boolean {
    return !!getDb()
      .prepare(`SELECT 1 FROM one_way_pool_numbers WHERE phone_number = ? AND status = 'active'`)
      .get(phoneNumber);
  },

  listActive(): OneWayPoolNumber[] {
    const rows = getDb()
      .prepare(`SELECT * FROM one_way_pool_numbers WHERE status = 'active'`)
      .all() as {
      phone_number: string;
      area_code: string | null;
      use_count: number;
      last_used_at: string | null;
      reputation_score: number | null;
      tags: string;
    }[];
    return rows.map((r) => ({
      phoneNumber: r.phone_number,
      areaCode: r.area_code,
      useCount: r.use_count,
      lastUsedAt: r.last_used_at,
      reputationScore: r.reputation_score,
      tags: JSON.parse(r.tags) as string[],
    }));
  },

  recordUse(phoneNumber: string): void {
    getDb()
      .prepare('UPDATE one_way_pool_numbers SET use_count = use_count + 1, last_used_at = ?, updated_at = ? WHERE phone_number = ?')
      .run(nowIso(), nowIso(), phoneNumber);
  },
};

// --- Pool administration (shared by both pools) ----------------------------------

export type PoolName = 'leased' | 'one-way';

const POOL_TABLES: Record<PoolName, string> = {
  leased: 'leased_pool_numbers',
  'one-way': 'one_way_pool_numbers',
};

/** Active numbers in a pool with their Twilio SID; for the provisioning APIs. */
export const poolNumbers = {
  get(pool: PoolName, phoneNumber: string): { phoneNumber: string; phoneSid: string; status: string } | undefined {
    const row = getDb()
      .prepare(`SELECT phone_number, phone_sid, status FROM ${POOL_TABLES[pool]} WHERE phone_number = ?`)
      .get(phoneNumber) as { phone_number: string; phone_sid: string; status: string } | undefined;
    return row && { phoneNumber: row.phone_number, phoneSid: row.phone_sid, status: row.status };
  },

  /** Take a number out of service. The row stays, as history for leases and selections. */
  retire(pool: PoolName, phoneNumber: string): void {
    getDb()
      .prepare(`UPDATE ${POOL_TABLES[pool]} SET status = 'retired', updated_at = ? WHERE phone_number = ?`)
      .run(nowIso(), phoneNumber);
  },
};

// --- Scenario 4: dedicated numbers ----------------------------------------------

export interface DedicatedNumber {
  phoneNumber: string;
  phoneSid: string;
  externalCustomerId: string;
  assignedAt: string;
}

/**
 * Scenario 4. Numbers are bought on demand and recorded straight as
 * `assigned`; release retires them (they're released from Twilio too).
 * `reserved` is kept in the schema for rows created before on-demand buying.
 */
export const dedicatedNumbers = {
  /** Record a just-purchased number as owned by a customer. Returns assigned_at. */
  addAssigned({ phoneNumber, phoneSid, areaCode, externalCustomerId }: PoolNumberInput & { externalCustomerId: string }): string {
    const now = nowIso();
    getDb()
      .prepare(
        `INSERT INTO dedicated_numbers
           (phone_number, phone_sid, status, external_customer_id, area_code, assigned_at, created_at, updated_at)
         VALUES (?, ?, 'assigned', ?, ?, ?, ?, ?)`,
      )
      .run(phoneNumber, phoneSid, externalCustomerId, areaCode ?? null, now, now, now);
    return now;
  },

  /** The customer's current dedicated number, if any. */
  getAssigned(externalCustomerId: string): DedicatedNumber | undefined {
    const row = getDb()
      .prepare(
        `SELECT phone_number, phone_sid, external_customer_id, assigned_at FROM dedicated_numbers
         WHERE external_customer_id = ? AND status = 'assigned'`,
      )
      .get(externalCustomerId) as Record<string, string> | undefined;
    return row
      ? {
          phoneNumber: row.phone_number!,
          phoneSid: row.phone_sid!,
          externalCustomerId: row.external_customer_id!,
          assignedAt: row.assigned_at!,
        }
      : undefined;
  },

  /** Mark a number retired and free its customer slot (UNIQUE external_customer_id). */
  retire(phoneNumber: string): void {
    getDb()
      .prepare(
        `UPDATE dedicated_numbers SET status = 'retired', external_customer_id = NULL, updated_at = ? WHERE phone_number = ?`,
      )
      .run(nowIso(), phoneNumber);
  },

  /** Inbound routing: which customer (if any) owns this dedicated number. */
  findOwner(phoneNumber: string): string | undefined {
    return this.findOwnerWithGreeting(phoneNumber)?.externalCustomerId;
  },

  /** Owner plus the greeting for calls to this number. null = TAC default, '' = silent. */
  findOwnerWithGreeting(phoneNumber: string): { externalCustomerId: string; inboundGreeting: string | null } | undefined {
    const row = getDb()
      .prepare(`SELECT external_customer_id, inbound_greeting FROM dedicated_numbers WHERE phone_number = ? AND status = 'assigned'`)
      .get(phoneNumber) as { external_customer_id: string; inbound_greeting: string | null } | undefined;
    return row && { externalCustomerId: row.external_customer_id, inboundGreeting: row.inbound_greeting };
  },

  /** Set the greeting for calls to a customer's dedicated number (latest selection wins). */
  setInboundGreeting(externalCustomerId: string, greeting: string | null): void {
    getDb()
      .prepare(`UPDATE dedicated_numbers SET inbound_greeting = ?, updated_at = ? WHERE external_customer_id = ? AND status = 'assigned'`)
      .run(greeting, nowIso(), externalCustomerId);
  },

  isDedicatedNumber(phoneNumber: string): boolean {
    return !!getDb().prepare(`SELECT 1 FROM dedicated_numbers WHERE phone_number = ? AND status != 'retired'`).get(phoneNumber);
  },
};

// --- Audit trail ---------------------------------------------------------------

export interface SelectionRecord {
  selectionId: string;
  externalCustomerId: string;
  type: string;
  target: string;
  destination: string;
  outcome: 'granted' | 'denied' | 'error' | 'released' | 'pending_verification';
  callerId: string | null;
  leaseId: string | null;
  authority: Record<string, unknown>;
  reason: string | null;
  createdAt: string;
  /** What the call is for (any scenario), e.g. "quote for gutter cleaning". */
  purpose?: string | null;
  /** null = not set (TAC default greeting); '' = deliberately silent. */
  outboundGreeting?: string | null;
  inboundGreeting?: string | null;
  /** Set when the selection was revoked (numbers released / customer deleted). */
  revokedAt?: string | null;
  revokedReason?: string | null;
}

export const selections = {
  record(entry: Omit<SelectionRecord, 'selectionId' | 'createdAt'>): SelectionRecord {
    const record: SelectionRecord = {
      ...entry,
      selectionId: `CS${randomUUID().replace(/-/g, '')}`,
      createdAt: nowIso(),
    };
    getDb()
      .prepare(
        `INSERT INTO caller_id_selections
           (selection_id, external_customer_id, type, target, destination, outcome, caller_id, lease_id, authority, reason, created_at,
            outbound_greeting, inbound_greeting, purpose)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        record.selectionId,
        record.externalCustomerId,
        record.type,
        record.target,
        record.destination,
        record.outcome,
        record.callerId,
        record.leaseId,
        JSON.stringify(record.authority),
        record.reason,
        record.createdAt,
        record.outboundGreeting ?? null,
        record.inboundGreeting ?? null,
        record.purpose ?? null,
      );
    return record;
  },

  /** Update the stored greetings (undefined = leave as is). */
  setGreetings(selectionId: string, greetings: { outboundGreeting?: string | null; inboundGreeting?: string | null }): void {
    const db = getDb();
    if (greetings.outboundGreeting !== undefined) {
      db.prepare('UPDATE caller_id_selections SET outbound_greeting = ? WHERE selection_id = ?').run(greetings.outboundGreeting, selectionId);
    }
    if (greetings.inboundGreeting !== undefined) {
      db.prepare('UPDATE caller_id_selections SET inbound_greeting = ? WHERE selection_id = ?').run(greetings.inboundGreeting, selectionId);
    }
  },

  /**
   * The most recent successful destination line-type Lookup (run at or after
   * `sinceIso`) stored on a selection's authority signals, so repeat calls to
   * the same business don't pay for a new Lookup each time.
   */
  recentDestinationLineType(destination: string, sinceIso: string): { lineType: string | null; carrier: string | null; checkedAt: string } | undefined {
    const row = getDb()
      .prepare(
        `SELECT json_extract(authority, '$.signals.destination.lineType') AS line_type,
                json_extract(authority, '$.signals.destination.carrier') AS carrier,
                json_extract(authority, '$.signals.destination.checkedAt') AS checked_at
         FROM caller_id_selections
         WHERE destination = ?
           AND json_extract(authority, '$.signals.destination.source') IN ('lookup', 'reused')
           AND json_extract(authority, '$.signals.destination.error') IS NULL
           AND json_extract(authority, '$.signals.destination.checkedAt') >= ?
         ORDER BY created_at DESC LIMIT 1`,
      )
      .get(destination, sinceIso) as { line_type: string | null; carrier: string | null; checked_at: string } | undefined;
    return row ? { lineType: row.line_type, carrier: row.carrier, checkedAt: row.checked_at } : undefined;
  },

  get(selectionId: string): SelectionRecord | undefined {
    const row = getDb().prepare('SELECT * FROM caller_id_selections WHERE selection_id = ?').get(selectionId) as
      | Record<string, string | null>
      | undefined;
    if (!row) return undefined;
    return {
      selectionId: row.selection_id!,
      externalCustomerId: row.external_customer_id!,
      type: row.type!,
      target: row.target!,
      destination: row.destination!,
      outcome: row.outcome as SelectionRecord['outcome'],
      callerId: row.caller_id ?? null,
      leaseId: row.lease_id ?? null,
      authority: JSON.parse(row.authority ?? '{}') as Record<string, unknown>,
      reason: row.reason ?? null,
      createdAt: row.created_at!,
      purpose: row.purpose ?? null,
      outboundGreeting: row.outbound_greeting ?? null,
      inboundGreeting: row.inbound_greeting ?? null,
      revokedAt: row.revoked_at ?? null,
      revokedReason: row.revoked_reason ?? null,
    };
  },

  /**
   * Revoke a customer's still-usable selections, so nothing can place calls on
   * them any more. `type` limits it to one scenario. Returns the revoked rows.
   */
  revokeForCustomer(
    externalCustomerId: string,
    reason: string,
    filter: { type?: string; leaseId?: string } = {},
  ): { selectionId: string; type: string; callerId: string | null }[] {
    const conditions = [`external_customer_id = ?`, `outcome = 'granted'`, `revoked_at IS NULL`];
    const args: string[] = [externalCustomerId];
    if (filter.type) {
      conditions.push('type = ?');
      args.push(filter.type);
    }
    if (filter.leaseId) {
      conditions.push('lease_id = ?');
      args.push(filter.leaseId);
    }
    const db = getDb();
    const rows = db
      .prepare(`SELECT selection_id, type, caller_id FROM caller_id_selections WHERE ${conditions.join(' AND ')}`)
      .all(...args) as { selection_id: string; type: string; caller_id: string | null }[];
    const revoke = db.prepare('UPDATE caller_id_selections SET revoked_at = ?, revoked_reason = ? WHERE selection_id = ?');
    const now = nowIso();
    for (const r of rows) revoke.run(now, reason, r.selection_id);
    return rows.map((r) => ({ selectionId: r.selection_id, type: r.type, callerId: r.caller_id }));
  },
};

// --- Outbound call audit -------------------------------------------------------

export interface CallAttempt {
  attemptId: string;
  selectionId: string | null;
  externalCustomerId: string | null;
  callerId: string | null;
  destination: string | null;
  outcome: 'placed' | 'rejected' | 'error';
  reason: string | null;
  callSid: string | null;
  callStatus: string | null;
  createdAt: string;
  updatedAt: string;
}

export const callAttempts = {
  record(entry: Omit<CallAttempt, 'attemptId' | 'createdAt' | 'updatedAt' | 'callStatus'>): CallAttempt {
    const now = nowIso();
    const attempt: CallAttempt = {
      ...entry,
      attemptId: `OC${randomUUID().replace(/-/g, '')}`,
      callStatus: null,
      createdAt: now,
      updatedAt: now,
    };
    getDb()
      .prepare(
        `INSERT INTO outbound_call_attempts
           (attempt_id, selection_id, external_customer_id, caller_id, destination, outcome, reason, call_sid, call_status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
      )
      .run(
        attempt.attemptId,
        attempt.selectionId,
        attempt.externalCustomerId,
        attempt.callerId,
        attempt.destination,
        attempt.outcome,
        attempt.reason,
        attempt.callSid,
        now,
        now,
      );
    return attempt;
  },

  /** Status callback: record the latest call status. Returns false if the call isn't ours. */
  updateStatus(callSid: string, callStatus: string): boolean {
    const result = getDb()
      .prepare('UPDATE outbound_call_attempts SET call_status = ?, updated_at = ? WHERE call_sid = ?')
      .run(callStatus, nowIso(), callSid);
    return Number(result.changes) > 0;
  },

  /** For debugging/tests: every attempt made with a selection. */
  listBySelection(selectionId: string): CallAttempt[] {
    const rows = getDb()
      .prepare('SELECT * FROM outbound_call_attempts WHERE selection_id = ? ORDER BY created_at')
      .all(selectionId) as Record<string, string | null>[];
    return rows.map((r) => ({
      attemptId: r.attempt_id!,
      selectionId: r.selection_id ?? null,
      externalCustomerId: r.external_customer_id ?? null,
      callerId: r.caller_id ?? null,
      destination: r.destination ?? null,
      outcome: r.outcome as CallAttempt['outcome'],
      reason: r.reason ?? null,
      callSid: r.call_sid ?? null,
      callStatus: r.call_status ?? null,
      createdAt: r.created_at!,
      updatedAt: r.updated_at!,
    }));
  },
};

// --- Scenario 1: verified caller IDs ---------------------------------------------

export type VerifiedCallerIdStatus = 'pending' | 'verified' | 'failed' | 'removed';

export interface VerifiedCallerId {
  externalCustomerId: string;
  phoneNumber: string;
  status: VerifiedCallerIdStatus;
  outgoingCallerIdSid: string | null;
  validationCallSid: string | null;
  validationCode: string | null;
  requestedAt: string;
  verifiedAt: string | null;
  expiresAt: string | null;
  removedAt: string | null;
  lastError: string | null;
  /** False until a selection is granted after the latest verification. */
  grantedSinceVerified: boolean;
  updatedAt: string;
}

function verifiedFromRow(r: Record<string, string | null>): VerifiedCallerId {
  return {
    externalCustomerId: r.external_customer_id!,
    phoneNumber: r.phone_number!,
    status: r.status as VerifiedCallerIdStatus,
    outgoingCallerIdSid: r.outgoing_caller_id_sid ?? null,
    validationCallSid: r.validation_call_sid ?? null,
    validationCode: r.validation_code ?? null,
    requestedAt: r.requested_at!,
    verifiedAt: r.verified_at ?? null,
    expiresAt: r.expires_at ?? null,
    removedAt: r.removed_at ?? null,
    lastError: r.last_error ?? null,
    grantedSinceVerified: Number(r.granted_since_verified) === 1,
    updatedAt: r.updated_at!,
  };
}

export const verifiedCallerIds = {
  get(externalCustomerId: string): VerifiedCallerId | undefined {
    const row = getDb().prepare('SELECT * FROM verified_caller_ids WHERE external_customer_id = ?').get(externalCustomerId) as
      | Record<string, string | null>
      | undefined;
    return row ? verifiedFromRow(row) : undefined;
  },

  /** Start (or restart) verification for a customer's number. */
  markPending(externalCustomerId: string, phoneNumber: string, validationCallSid: string, validationCode: string): void {
    const now = nowIso();
    getDb()
      .prepare(
        `INSERT INTO verified_caller_ids
           (external_customer_id, phone_number, status, validation_call_sid, validation_code, requested_at, updated_at)
         VALUES (?, ?, 'pending', ?, ?, ?, ?)
         ON CONFLICT (external_customer_id) DO UPDATE SET
           phone_number = excluded.phone_number, status = 'pending',
           outgoing_caller_id_sid = NULL, validation_call_sid = excluded.validation_call_sid,
           validation_code = excluded.validation_code, requested_at = excluded.requested_at,
           verified_at = NULL, expires_at = NULL, removed_at = NULL, last_error = NULL,
           granted_since_verified = 0, updated_at = excluded.updated_at`,
      )
      .run(externalCustomerId, phoneNumber, validationCallSid, validationCode, now, now);
  },

  /**
   * Verified (by callback, or adopted from an existing account caller ID). Sets/extends the TTL.
   * `granted` = this call is a selection handing the number out (flags first use).
   */
  markVerified(
    externalCustomerId: string,
    phoneNumber: string,
    outgoingCallerIdSid: string | null,
    expiresAt: string,
    granted = false,
  ): void {
    const now = nowIso();
    getDb()
      .prepare(
        `INSERT INTO verified_caller_ids
           (external_customer_id, phone_number, status, outgoing_caller_id_sid, requested_at, verified_at, expires_at,
            granted_since_verified, updated_at)
         VALUES (?, ?, 'verified', ?, ?, ?, ?, ?, ?)
         ON CONFLICT (external_customer_id) DO UPDATE SET
           phone_number = excluded.phone_number, status = 'verified',
           outgoing_caller_id_sid = COALESCE(excluded.outgoing_caller_id_sid, outgoing_caller_id_sid),
           validation_code = NULL, verified_at = COALESCE(verified_at, excluded.verified_at),
           expires_at = excluded.expires_at, removed_at = NULL, last_error = NULL,
           granted_since_verified = MAX(granted_since_verified, excluded.granted_since_verified),
           updated_at = excluded.updated_at`,
      )
      .run(externalCustomerId, phoneNumber, outgoingCallerIdSid, now, now, expiresAt, granted ? 1 : 0, now);
  },

  /** Find the pending record a Twilio validation call belongs to. */
  findByValidationCall(validationCallSid: string): VerifiedCallerId | undefined {
    const row = getDb()
      .prepare(`SELECT * FROM verified_caller_ids WHERE validation_call_sid = ?`)
      .get(validationCallSid) as Record<string, string | null> | undefined;
    return row ? verifiedFromRow(row) : undefined;
  },

  markFailed(externalCustomerId: string, error: string): void {
    getDb()
      .prepare(
        `UPDATE verified_caller_ids SET status = 'failed', validation_code = NULL, last_error = ?, updated_at = ?
         WHERE external_customer_id = ?`,
      )
      .run(error.slice(0, 500), nowIso(), externalCustomerId);
  },

  markRemoved(externalCustomerId: string, error?: string): void {
    const now = nowIso();
    getDb()
      .prepare(
        `UPDATE verified_caller_ids SET status = 'removed', removed_at = ?, last_error = ?, updated_at = ?
         WHERE external_customer_id = ?`,
      )
      .run(now, error ?? null, now, externalCustomerId);
  },

  /** Verified records past their TTL (the sweeper removes them from Twilio). */
  listExpired(): VerifiedCallerId[] {
    const rows = getDb()
      .prepare(`SELECT * FROM verified_caller_ids WHERE status = 'verified' AND expires_at <= ?`)
      .all(nowIso()) as Record<string, string | null>[];
    return rows.map(verifiedFromRow);
  },

  /** Is any customer still relying on this number as a verified caller ID? */
  isInUseByOther(phoneNumber: string, exceptCustomerId: string): boolean {
    return !!getDb()
      .prepare(
        `SELECT 1 FROM verified_caller_ids
         WHERE phone_number = ? AND external_customer_id != ? AND status = 'verified' AND expires_at > ?`,
      )
      .get(phoneNumber, exceptCustomerId, nowIso());
  },
};
