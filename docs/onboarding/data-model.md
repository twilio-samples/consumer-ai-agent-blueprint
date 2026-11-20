# Data model

- Engine: SQLite through Node's built-in `node:sqlite`. The file lives at `DB_PATH` (default `./data/app.db`).
- **Demo only:** one file per instance. Production must replace it with shared storage across nodes.
- Schema changes: append a migration in `src/db/migrations.ts`. Never edit a shipped one.

## `onboarding_users`

| Column | Type | Notes |
|---|---|---|
| `external_customer_id` | TEXT PK | Supplied by the caller |
| `phone_number` | TEXT | E.164, indexed, duplicates allowed |
| `tier` | TEXT | `caller-id-only` \| `caller-id-sim-swap` (migration 9 renamed `trial` / `full`) |
| `possession_status` | TEXT | see below |
| `ownership_status` | TEXT | see below |
| `sim_swap_status` | TEXT | see below |
| `device_intel_status` | TEXT | see below |
| `line_type` | TEXT | e.g. `mobile`, `landline`, `nonFixedVoip` |
| `line_type_carrier` | TEXT | Carrier name |
| `check_details` | TEXT (JSON) | Scores, error codes, SIDs, skip reasons. **No raw personal data.** |
| `terms_version` | TEXT | |
| `terms_accepted_at` | TEXT | ISO-8601 |
| `created_at` | TEXT | ISO-8601 UTC |
| `updated_at` | TEXT | ISO-8601 UTC |
| `expires_at` | TEXT | `created_at` + `ONBOARDING_TTL_DAYS`; reset on tier change |

## Status values

| Status | Used by | Meaning |
|---|---|---|
| `pending` | possession | Waiting for the user's code |
| `approved` | possession | Correct code returned |
| `failed` | possession | Too many attempts / verification ended |
| `expired` | possession | Code window passed |
| `completed` | ownership, SIM swap | Twilio returned data; read `check_details` |
| `unavailable` | all | Twilio couldn't answer (not approved, out of coverage, carrier gap) |
| `skipped` | all | Not run; `check_details.<check>.skipReason` says why |

Skip reasons: `not_required_for_tier`, `no_identity_supplied`, `not_mobile`, `not_implemented`.

## TTL

- One TTL for every tier: `ONBOARDING_TTL_DAYS`, default 90.
- It resets when a record is created, when its tier changes, and when an expired record is re-onboarded. Re-onboarding an expired record also requires a new OTP.
- **Enforced by caller-ID selection:** the default authority policy denies an expired record (`onboarding_expired`) for every scenario. Onboarding itself still accepts the record, and `GET` reports `expired`.
