-- Caller ID for a consumer AI agent: portable schema (SQLite / Postgres).
-- Timestamps are ISO-8601 UTC strings; adapt types (TIMESTAMPTZ, JSONB) for Postgres.
-- `user_id` is your platform's ID for the person the agent acts for.

-- Scenario 2: numbers that can be leased per (user, business).
CREATE TABLE leased_pool_numbers (
  phone_number TEXT PRIMARY KEY,            -- E.164
  phone_sid    TEXT NOT NULL,               -- PN...
  status       TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'retired')),
  created_at   TEXT NOT NULL
);

CREATE TABLE leases (
  lease_id         TEXT PRIMARY KEY,         -- e.g. LS + uuid
  pool_number      TEXT NOT NULL REFERENCES leased_pool_numbers (phone_number),
  user_id          TEXT NOT NULL,
  business_number  TEXT NOT NULL,            -- E.164 the agent called; callbacks match on it
  status           TEXT NOT NULL CHECK (status IN ('active', 'expired', 'released')),
  purpose          TEXT,                     -- copied from the selection, for callbacks
  inbound_greeting TEXT,                     -- optional, what the agent says on a callback
  selection_id     TEXT,                     -- the selection that last granted it (consent evidence for callbacks)
  leased_at        TEXT NOT NULL,
  expires_at       TEXT NOT NULL,
  ended_at         TEXT
);
-- The callback route: at most one ACTIVE lease per (pool number, business).
CREATE UNIQUE INDEX leases_active_route ON leases (pool_number, business_number) WHERE status = 'active';
CREATE INDEX leases_user_business ON leases (user_id, business_number) WHERE status = 'active';

-- Scenario 3: shared numbers, never held.
CREATE TABLE one_way_pool_numbers (
  phone_number TEXT PRIMARY KEY,
  phone_sid    TEXT NOT NULL,
  status       TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'retired')),
  use_count    INTEGER NOT NULL DEFAULT 0,
  last_used_at TEXT,                         -- least-recently-used strategy
  created_at   TEXT NOT NULL
);

-- Scenario 4: one number per user, bought on demand.
CREATE TABLE dedicated_numbers (
  phone_number     TEXT PRIMARY KEY,
  phone_sid        TEXT NOT NULL,
  status           TEXT NOT NULL CHECK (status IN ('assigned', 'retired')),
  user_id          TEXT UNIQUE,              -- backstop against double purchase; NULL once retired
  inbound_greeting TEXT,
  assigned_at      TEXT
);

-- Scenario 1: the user's own number, verified as a Twilio Outgoing Caller ID.
CREATE TABLE verified_caller_ids (
  user_id                TEXT PRIMARY KEY,
  phone_number           TEXT NOT NULL,      -- from the user's onboarding record, never the request
  status                 TEXT NOT NULL CHECK (status IN ('pending', 'verified', 'failed', 'removed')),
  outgoing_caller_id_sid TEXT,               -- PN..., once verified
  validation_call_sid    TEXT,               -- matches the status callback
  validation_code        TEXT,               -- cleared once the call completes
  requested_at           TEXT NOT NULL,
  verified_at            TEXT,
  expires_at             TEXT,               -- YOUR TTL: Twilio never expires caller IDs
  removed_at             TEXT
);

-- Every selection decision, granted or not: the audit trail and the call authorisation.
CREATE TABLE caller_id_selections (
  selection_id     TEXT PRIMARY KEY,          -- e.g. CS + uuid; returned as selectionId
  user_id          TEXT NOT NULL,
  type             TEXT NOT NULL,             -- on-behalf-of | business-with-proxy | business-one-way | unique
  target           TEXT NOT NULL DEFAULT 'business',
  destination      TEXT NOT NULL,             -- the only number this selection may call
  purpose          TEXT,                      -- what the call is for (any scenario)
  outcome          TEXT NOT NULL CHECK (outcome IN ('granted', 'denied', 'error', 'pending_verification', 'released')),
  caller_id        TEXT,                      -- what the business will see
  lease_id         TEXT,
  authority        TEXT NOT NULL,             -- JSON: allowed, reasons, signals (incl. destination check, consent snapshot)
  reason           TEXT,                      -- why denied / errored / released
  outbound_greeting TEXT,
  created_at       TEXT NOT NULL,
  revoked_at       TEXT,                      -- set by release or user deletion; outcome stays 'granted'
  revoked_reason   TEXT
);
CREATE INDEX selections_user ON caller_id_selections (user_id, created_at);
CREATE INDEX selections_destination ON caller_id_selections (destination, created_at);

-- Every place-call attempt, tied to the selection it used.
CREATE TABLE outbound_call_attempts (
  attempt_id  TEXT PRIMARY KEY,               -- e.g. OC + uuid
  selection_id TEXT NOT NULL,
  user_id     TEXT,
  caller_id   TEXT,
  destination TEXT NOT NULL,
  outcome     TEXT NOT NULL CHECK (outcome IN ('placed', 'rejected', 'error')),
  reason      TEXT,
  call_sid    TEXT UNIQUE,
  call_status TEXT,                           -- latest status callback
  created_at  TEXT NOT NULL
);
