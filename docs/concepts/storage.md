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
  - `db/caller-id-inventory.ts`, which holds `leasedPool`, `oneWayPool`, `dedicatedNumbers`, `selections` and `callAttempts`
- **Transactions:** lease allocation, dedicated assignment and release each run in a single `BEGIN IMMEDIATE` transaction.

## Migrations

- File: `src/db/migrations.ts`. Ordered, **append-only**, tracked in `schema_migrations`.

| Version | Name | Adds |
|---|---|---|
| 1 | `create_onboarding_users` | `onboarding_users` |
| 2 | `create_caller_id_inventory` | Pools, leases, dedicated numbers, `caller_id_selections` |
| 3 | `caller_id_audit_allows_release` | `outcome = released` (rebuilds the audit table) |
| 4 | `create_outbound_call_attempts` | `outbound_call_attempts`: every place-call, tied to its selection |

- **Never edit a shipped migration.** Add a new version instead.
- **Each migration runs in its own transaction** and rolls back on error.

## Tables

- Onboarding: [../onboarding/data-model.md](../onboarding/data-model.md)
- Caller ID: [../caller-id/data-model.md](../caller-id/data-model.md)

## In-memory cache

- **`KeyValueStore<T>`** interface: `set`, `get`, `update`, `delete`, all async so a networked store can drop in.
- **`InMemoryTtlStore`:** each entry has a TTL, refreshed on write, plus a periodic sweep. Its timer doesn't keep the process alive.
- **Used by** the call context (see [call-context.md](call-context.md)).

## Background jobs

- **Lease sweeper** (`src/index.ts`): runs every `CALLER_ID_LEASE_SWEEP_INTERVAL_MS` (default 60s) and marks expired leases. Lease lookups also check expiry, so callbacks are cut off on time even between sweeps.
- **Cache sweeper:** every 5 minutes.

## Going to production

- **Replace SQLite** with shared storage (Postgres, DynamoDB…) behind the same repository functions.
- **Replace the cache** with Redis through `setCallContextStore()`.
- **Run the lease sweeper once**, as a scheduled job rather than in every node.
- **Encrypt at rest.**
