/**
 * Ordered, append-only schema migrations. Never edit a shipped migration -
 * add a new one. Applied versions are tracked in `schema_migrations`.
 */
import type { DatabaseSync } from 'node:sqlite';
import { createChildLogger } from '../logger/index.js';

const log = createChildLogger('db-migrations');

const MIGRATIONS: { version: number; name: string; sql: string }[] = [
  {
    version: 1,
    name: 'create_onboarding_users',
    sql: `
      CREATE TABLE onboarding_users (
        external_customer_id   TEXT PRIMARY KEY,
        phone_number           TEXT NOT NULL,           -- E.164
        tier                   TEXT NOT NULL CHECK (tier IN ('trial', 'full')),

        -- Check statuses (see docs/onboarding/data-model.md for allowed values)
        possession_status      TEXT NOT NULL,           -- OTP via Verify
        ownership_status       TEXT NOT NULL,           -- Lookup identity_match
        sim_swap_status        TEXT NOT NULL,           -- Lookup sim_swap
        device_intel_status    TEXT NOT NULL,           -- not implemented yet

        -- Line type is captured for every tier; consumers decide acceptability.
        line_type              TEXT,
        line_type_carrier      TEXT,

        -- Per-check results (scores, error codes, SIDs). JSON. Never raw PII.
        check_details          TEXT NOT NULL DEFAULT '{}',

        terms_version          TEXT,
        terms_accepted_at      TEXT,

        created_at             TEXT NOT NULL,           -- ISO-8601 UTC
        updated_at             TEXT NOT NULL,
        expires_at             TEXT NOT NULL            -- reset on create and on tier upgrade
      );
      CREATE INDEX idx_onboarding_users_phone ON onboarding_users (phone_number);
    `,
  },
  {
    version: 2,
    name: 'create_caller_id_inventory',
    sql: `
      -- Scenario 2: numbers leased per (customer, business) pair.
      -- A number can hold many concurrent leases as long as each lease is for a
      -- different business number, so callbacks are routed by (To, From).
      CREATE TABLE leased_pool_numbers (
        phone_number   TEXT PRIMARY KEY,                -- E.164
        phone_sid      TEXT NOT NULL,                   -- PN...
        status         TEXT NOT NULL CHECK (status IN ('active', 'retired')),
        area_code      TEXT,
        created_at     TEXT NOT NULL,
        updated_at     TEXT NOT NULL
      );

      CREATE TABLE leases (
        lease_id              TEXT PRIMARY KEY,
        pool_number           TEXT NOT NULL REFERENCES leased_pool_numbers (phone_number),
        external_customer_id  TEXT NOT NULL,
        business_number       TEXT NOT NULL,            -- E.164 of the business called
        status                TEXT NOT NULL CHECK (status IN ('active', 'expired', 'released')),
        purpose               TEXT,                     -- free text from the AI, for callback context
        context               TEXT NOT NULL DEFAULT '{}',  -- JSON; last call summary etc.
        leased_at             TEXT NOT NULL,
        expires_at            TEXT NOT NULL,
        ended_at              TEXT,
        last_call_at          TEXT
      );
      -- One active lease per (pool number, business): that pair IS the callback route.
      CREATE UNIQUE INDEX uq_leases_active_route
        ON leases (pool_number, business_number) WHERE status = 'active';
      CREATE INDEX idx_leases_customer ON leases (external_customer_id, business_number, status);

      -- Scenario 3: shared, never blocked. Selection strategy is pluggable.
      CREATE TABLE one_way_pool_numbers (
        phone_number      TEXT PRIMARY KEY,
        phone_sid         TEXT NOT NULL,
        status            TEXT NOT NULL CHECK (status IN ('active', 'retired')),
        area_code         TEXT,
        use_count         INTEGER NOT NULL DEFAULT 0,
        last_used_at      TEXT,
        reputation_score  REAL,                         -- reserved for later selection logic
        tags              TEXT NOT NULL DEFAULT '[]',   -- JSON; e.g. industry / tier pools
        created_at        TEXT NOT NULL,
        updated_at        TEXT NOT NULL
      );

      -- Scenario 4: one dedicated number per external customer.
      -- status 'reserved' = bought and waiting; 'assigned' = owned by a customer.
      CREATE TABLE dedicated_numbers (
        phone_number          TEXT PRIMARY KEY,
        phone_sid             TEXT NOT NULL,
        status                TEXT NOT NULL CHECK (status IN ('reserved', 'assigned', 'retired')),
        external_customer_id  TEXT UNIQUE,              -- NULL while reserved
        area_code             TEXT,
        assigned_at           TEXT,
        created_at            TEXT NOT NULL,
        updated_at            TEXT NOT NULL
      );

      -- Audit trail: every caller-id-selection request, granted or denied.
      CREATE TABLE caller_id_selections (
        selection_id          TEXT PRIMARY KEY,
        external_customer_id  TEXT NOT NULL,
        type                  TEXT NOT NULL,
        target                TEXT NOT NULL,            -- business | primary-user
        destination           TEXT NOT NULL,            -- E.164 the AI intends to call
        outcome               TEXT NOT NULL CHECK (outcome IN ('granted', 'denied', 'error')),
        caller_id             TEXT,                     -- number granted (NULL if denied)
        lease_id              TEXT,
        authority             TEXT NOT NULL DEFAULT '{}',  -- JSON validate-authority result
        reason                TEXT,
        created_at            TEXT NOT NULL
      );
      CREATE INDEX idx_selections_customer ON caller_id_selections (external_customer_id, created_at);
    `,
  },
  {
    version: 3,
    name: 'caller_id_audit_allows_release',
    // SQLite can't alter a CHECK constraint, so rebuild the table to add
    // outcome 'released' (written by /caller-id/release).
    sql: `
      CREATE TABLE caller_id_selections_new (
        selection_id          TEXT PRIMARY KEY,
        external_customer_id  TEXT NOT NULL,
        type                  TEXT NOT NULL,
        target                TEXT NOT NULL,
        destination           TEXT NOT NULL,
        outcome               TEXT NOT NULL CHECK (outcome IN ('granted', 'denied', 'error', 'released')),
        caller_id             TEXT,
        lease_id              TEXT,
        authority             TEXT NOT NULL DEFAULT '{}',
        reason                TEXT,
        created_at            TEXT NOT NULL
      );
      INSERT INTO caller_id_selections_new SELECT * FROM caller_id_selections;
      DROP TABLE caller_id_selections;
      ALTER TABLE caller_id_selections_new RENAME TO caller_id_selections;
      CREATE INDEX idx_selections_customer ON caller_id_selections (external_customer_id, created_at);
    `,
  },
  {
    version: 4,
    name: 'create_outbound_call_attempts',
    sql: `
      -- Every place-outbound-call invocation, tethered to the selection it used.
      CREATE TABLE outbound_call_attempts (
        attempt_id            TEXT PRIMARY KEY,           -- OC...
        selection_id          TEXT,                       -- NULL only if none was supplied
        external_customer_id  TEXT,
        caller_id             TEXT,                       -- from (taken from the selection)
        destination           TEXT,                       -- to
        outcome               TEXT NOT NULL CHECK (outcome IN ('placed', 'rejected', 'error')),
        reason                TEXT,                       -- why rejected / errored
        call_sid              TEXT UNIQUE,                -- set when placed
        call_status           TEXT,                       -- latest status callback
        created_at            TEXT NOT NULL,
        updated_at            TEXT NOT NULL
      );
      CREATE INDEX idx_call_attempts_selection ON outbound_call_attempts (selection_id);
    `,
  },
  {
    version: 5,
    name: 'create_verified_caller_ids',
    sql: `
      -- Scenario 1 (on-behalf-of): the customer's own number, verified as a
      -- Twilio Outgoing Caller ID, with our own TTL (Twilio has no expiry).
      CREATE TABLE verified_caller_ids (
        external_customer_id    TEXT PRIMARY KEY,
        phone_number            TEXT NOT NULL,          -- E.164, from onboarding_users
        status                  TEXT NOT NULL CHECK (status IN ('pending', 'verified', 'failed', 'removed')),
        outgoing_caller_id_sid  TEXT,                   -- PN... once verified
        validation_call_sid     TEXT,                   -- Twilio's verification call
        validation_code         TEXT,                   -- shown to the user while pending; cleared after
        requested_at            TEXT NOT NULL,
        verified_at             TEXT,
        expires_at              TEXT,                   -- set when verified; extended on reuse
        removed_at              TEXT,
        last_error              TEXT,
        granted_since_verified  INTEGER NOT NULL DEFAULT 0,  -- 0 until first selection after verification
        updated_at              TEXT NOT NULL
      );
      CREATE INDEX idx_verified_caller_ids_phone ON verified_caller_ids (phone_number);
      CREATE INDEX idx_verified_caller_ids_expiry ON verified_caller_ids (status, expires_at);

      -- Audit 'pending_verification' (on-behalf-of selection waiting for the user).
      CREATE TABLE caller_id_selections_new (
        selection_id          TEXT PRIMARY KEY,
        external_customer_id  TEXT NOT NULL,
        type                  TEXT NOT NULL,
        target                TEXT NOT NULL,
        destination           TEXT NOT NULL,
        outcome               TEXT NOT NULL CHECK (outcome IN ('granted', 'denied', 'error', 'released', 'pending_verification')),
        caller_id             TEXT,
        lease_id              TEXT,
        authority             TEXT NOT NULL DEFAULT '{}',
        reason                TEXT,
        created_at            TEXT NOT NULL
      );
      INSERT INTO caller_id_selections_new SELECT * FROM caller_id_selections;
      DROP TABLE caller_id_selections;
      ALTER TABLE caller_id_selections_new RENAME TO caller_id_selections;
      CREATE INDEX idx_selections_customer ON caller_id_selections (external_customer_id, created_at);
    `,
  },
  {
    version: 6,
    name: 'create_events',
    sql: `
      -- Append-only lifecycle log: calls, conferences, callbacks, bridges,
      -- answering machines, verification. One row per thing that happened.
      CREATE TABLE events (
        event_id              TEXT PRIMARY KEY,         -- EV...
        type                  TEXT NOT NULL,            -- e.g. call.received, conference.ended
        occurred_at           TEXT NOT NULL,            -- ISO-8601 UTC
        call_sid              TEXT,                     -- the call the event is about
        conference_name       TEXT,                     -- customer-leg CallSid (groups a call's events)
        external_customer_id  TEXT,
        direction             TEXT,                     -- inbound | outbound
        from_number           TEXT,
        to_number             TEXT,
        lease_id              TEXT,
        selection_id          TEXT,
        data                  TEXT NOT NULL DEFAULT '{}' -- JSON: event-specific detail, never PII beyond numbers
      );
      CREATE INDEX idx_events_time ON events (occurred_at);
      CREATE INDEX idx_events_conference ON events (conference_name, occurred_at);
      CREATE INDEX idx_events_customer ON events (external_customer_id, occurred_at);
      CREATE INDEX idx_events_type ON events (type, occurred_at);
    `,
  },
  {
    version: 7,
    name: 'welcome_greetings',
    // Per-call ConversationRelay greetings. NULL = not set (TAC's default
    // greeting); '' = deliberately silent (the AI waits for the other side).
    //   selections: both, so "Call again" can recall them
    //   leases / dedicated_numbers: the inbound greeting, read when the business
    //     calls back (callbacks are routed by the number, not the selection)
    sql: `
      ALTER TABLE caller_id_selections ADD COLUMN outbound_greeting TEXT;
      ALTER TABLE caller_id_selections ADD COLUMN inbound_greeting TEXT;
      ALTER TABLE leases ADD COLUMN inbound_greeting TEXT;
      ALTER TABLE dedicated_numbers ADD COLUMN inbound_greeting TEXT;
    `,
  },
  {
    version: 8,
    name: 'selection_revocation',
    // A granted selection stops being usable when its customer's numbers are
    // released or the customer is deleted. The row keeps outcome 'granted' (it
    // WAS granted); revoked_at + revoked_reason record when and why it ended.
    sql: `
      ALTER TABLE caller_id_selections ADD COLUMN revoked_at TEXT;
      ALTER TABLE caller_id_selections ADD COLUMN revoked_reason TEXT;
    `,
  },
  {
    version: 9,
    name: 'rename_onboarding_tiers',
    // trial -> caller-id-only, full -> caller-id-sim-swap. SQLite can't alter a
    // CHECK constraint, so rebuild the table and convert the rows.
    sql: `
      CREATE TABLE onboarding_users_new (
        external_customer_id   TEXT PRIMARY KEY,
        phone_number           TEXT NOT NULL,
        tier                   TEXT NOT NULL CHECK (tier IN ('caller-id-only', 'caller-id-sim-swap')),
        possession_status      TEXT NOT NULL,
        ownership_status       TEXT NOT NULL,
        sim_swap_status        TEXT NOT NULL,
        device_intel_status    TEXT NOT NULL,
        line_type              TEXT,
        line_type_carrier      TEXT,
        check_details          TEXT NOT NULL DEFAULT '{}',
        terms_version          TEXT,
        terms_accepted_at      TEXT,
        created_at             TEXT NOT NULL,
        updated_at             TEXT NOT NULL,
        expires_at             TEXT NOT NULL
      );
      INSERT INTO onboarding_users_new
        SELECT external_customer_id, phone_number,
               CASE tier WHEN 'full' THEN 'caller-id-sim-swap' ELSE 'caller-id-only' END,
               possession_status, ownership_status, sim_swap_status, device_intel_status,
               line_type, line_type_carrier, check_details, terms_version, terms_accepted_at,
               created_at, updated_at, expires_at
        FROM onboarding_users;
      DROP TABLE onboarding_users;
      ALTER TABLE onboarding_users_new RENAME TO onboarding_users;
      CREATE INDEX idx_onboarding_users_phone ON onboarding_users (phone_number);
    `,
  },
  {
    version: 10,
    name: 'selection_purpose',
    // What the call is for, on every selection (any scenario): context for the
    // agent and the "why" in a traceback. Scenario 2 still copies it to the
    // lease, where callbacks (routed by number, not selection) read it.
    sql: `
      ALTER TABLE caller_id_selections ADD COLUMN purpose TEXT;
    `,
  },
  {
    version: 11,
    name: 'lease_selection',
    // The selection that last granted this lease. A business calling back has
    // no selection of its own, so a traceback reaches the user's consent
    // snapshot through the lease.
    sql: `
      ALTER TABLE leases ADD COLUMN selection_id TEXT;
    `,
  },
];

export function runMigrations(db: DatabaseSync): void {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL
  )`);

  const applied = new Set(
    (db.prepare('SELECT version FROM schema_migrations').all() as { version: number }[]).map((r) => r.version),
  );

  for (const migration of MIGRATIONS) {
    if (applied.has(migration.version)) continue;
    db.exec('BEGIN');
    try {
      db.exec(migration.sql);
      db.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)').run(
        migration.version,
        migration.name,
        new Date().toISOString(),
      );
      db.exec('COMMIT');
      log.info({ version: migration.version, name: migration.name }, 'Applied migration');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }
}
