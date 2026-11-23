# Storage

Two stores, both single-process and **demo only**.

| Store | Holds | Lifetime | Code |
|---|---|---|---|
| SQLite (`DB_PATH`) | Onboarding records, number pools, leases, the audit trail | Persistent | `src/db/` |
| In-memory TTL cache | Per-call context | Hours | `src/cache/` |

## SQLite

- **Engine:** Node's built-in `node:sqlite`, so there's no native module to install. Needs Node 22.13 or newer.
- **File:** `DB_PATH` (default `./data/app.db`). The directory is created automatically, and `data/` is gitignored.
- **Mode:** WAL journal mode with foreign keys on.
- **Opened at startup** by the onboarding module, so a broken schema fails fast.
- **Repositories:** routes never write SQL directly.
  - `db/onboarding-users.ts`
  - `db/caller-id-inventory.ts`, which holds `leasedPool`, `oneWayPool`, `dedicatedNumbers`, `selections`, `callAttempts` and `verifiedCallerIds`
- **Transactions:** lease allocation and lease release each run in a single `BEGIN IMMEDIATE` transaction.
- **Dedicated numbers:** simultaneous purchases for the same user are de-duplicated in memory. The UNIQUE `external_customer_id` is the database backstop: a losing purchase is released back to Twilio.

## Migrations

- File: `src/db/migrations.ts`. Ordered, **append-only**, tracked in `schema_migrations`.

| Version | Name | Adds |
|---|---|---|
| 1 | `create_onboarding_users` | `onboarding_users` |
| 2 | `create_caller_id_inventory` | Pools, leases, dedicated numbers, `caller_id_selections` |
| 3 | `caller_id_audit_allows_release` | `outcome = released` (rebuilds the audit table) |
| 4 | `create_outbound_call_attempts` | `outbound_call_attempts`: every place-call, tied to its selection |
| 5 | `create_verified_caller_ids` | `verified_caller_ids` (scenario 1); audit outcome `pending_verification` |
| 6 | `create_events` | `events`: append-only call lifecycle log |
| 7 | `welcome_greetings` | Greeting columns on `caller_id_selections`, `leases` and `dedicated_numbers` |
| 8 | `selection_revocation` | `revoked_at`, `revoked_reason` on `caller_id_selections` |
| 9 | `rename_onboarding_tiers` | Rebuilds `onboarding_users`: tier `trial` → `caller-id-only`, `full` → `caller-id-sim-swap` |
| 10 | `selection_purpose` | `purpose` on `caller_id_selections`, for every scenario |
| 11 | `lease_selection` | `selection_id` on `leases`: the selection that last granted it, so a traceback of a callback finds its consent snapshot |

- **Never edit a shipped migration.** Add a new version instead.
- **Each migration runs in its own transaction** and rolls back on error.

## Tables

- Onboarding: [../onboarding/data-model.md](../onboarding/data-model.md)
- Caller ID: [../caller-id/data-model.md](../caller-id/data-model.md)
- Events: below

## `events` (migration 6)

An append-only record of what happened on each call. Code: `src/db/events.ts`.

| Column | Notes |
|---|---|
| `event_id` PK | `EV…` |
| `type` | See the table below |
| `occurred_at` | ISO-8601 UTC |
| `call_sid` | The call the event is about |
| `conference_name` | The business leg's CallSid; groups one call's events into a timeline |
| `external_customer_id`, `direction`, `from_number`, `to_number`, `lease_id`, `selection_id` | Context, when known |
| `data` | JSON, event-specific (status, reason, label…) |

| Type | Recorded when |
|---|---|
| `call.received` | `/twiml` answers the business leg (inbound or outbound). This is the **inbound call timestamp**. |
| `call.static_message` | The shared-number message played |
| `call.answering_machine` | Outbound AMD detected a machine |
| `call.status` | Each outbound status callback, so the full status history is kept (not just the latest) |
| `conference.started` / `participant_joined` / `participant_left` / `ended` | Conference status callbacks |
| `agent.add_attempted` / `agent.add_failed` / `agent.gave_up` | Adding the AI participant |
| `agent.connected` | The AI leg requested its TwiML |
| `bridge.requested` / `bridge.failed` | The primary user was dialled in / couldn't be reached (busy, no answer, failed) |
| `agent.ended_call` / `agent.left_call` | The `end_call` / `leave_call` tool ran |
| `verification.result` | The on-behalf-of verification call finished |

- **`recordEvent()` never throws:** a logging failure can't break a call.
- **New types** go in `EVENT_TYPES` in `src/db/events.ts`, with a label for the dashboard.
- **Active calls** = a `call.received` with no `conference.ended`, `call.static_message` or `call.answering_machine` for the same conference, within 4 hours.
- **Kept for tracebacks:** nothing in `events`, `caller_id_selections` or `outbound_call_attempts` is deleted automatically, even when a user is deleted. See [traceback.md](traceback.md#retention).
- **Missed endings** are repaired by `reconcile-calls` (at startup, or `npm run reconcile`): calls Twilio says are over get a `conference.ended` event with `data.source = "reconcile"`. Nothing is deleted.

## In-memory cache

- **`KeyValueStore<T>`** interface: `set`, `get`, `update`, `delete`, all async so a networked store can drop in.
- **`InMemoryTtlStore`:** each entry has a TTL, refreshed on write, plus a periodic sweep. Its timer doesn't keep the process alive.
- **Used by** the call context (see [call-context.md](call-context.md)).

## Background jobs

- **Caller ID sweeper** (`src/index.ts`): runs every `CALLER_ID_LEASE_SWEEP_INTERVAL_MS` (default 60s). It:
  - marks expired leases
  - removes expired verified caller IDs from the Twilio account
  - never overlaps a run that's still going
- **Expiry is also checked at use time:** lease lookups and on-behalf-of calls check it themselves, so expiry takes effect on time even between sweeps.
- **Cache sweeper:** every 5 minutes.

## Going to production

- **Replace SQLite** with shared storage (Postgres, DynamoDB…) behind the same repository functions.
- **Replace the cache** with Redis through `setCallContextStore()`.
- **Run the lease sweeper once**, as a scheduled job rather than in every node.
- **Encrypt at rest.**
