# Data model (migrations 2–5)

In the SQLite database (`DB_PATH`); see [../concepts/storage.md](../concepts/storage.md). Repository: `src/db/caller-id-inventory.ts`.

## `leased_pool_numbers` (scenario 2)

| Column | Notes |
|---|---|
| `phone_number` PK | E.164 |
| `phone_sid` | PN… |
| `status` | `active` \| `retired` |
| `area_code` | |

## `leases` (scenario 2)

| Column | Notes |
|---|---|
| `lease_id` PK | `LS…` |
| `pool_number` | FK to `leased_pool_numbers` |
| `external_customer_id` | Who the agent acts for |
| `business_number` | E.164 called |
| `status` | `active` \| `expired` \| `released` |
| `purpose` | Copied from the selection, for callbacks (which are routed by number, not selection) |
| `selection_id` | The selection that last granted the lease (migration 11). A callback has no selection, so a traceback reaches the consent snapshot through it |
| `context` | JSON: `lastOutboundAt`, `lastInboundAt`, `lastBridgeAt` |
| `leased_at`, `expires_at`, `ended_at`, `last_call_at` | ISO-8601 |
| `inbound_greeting` | Spoken on callbacks (migration 7). NULL = TAC default, `''` = silent ([greetings](selection.md#welcome-greetings)) |

- **Unique index:** at most one active lease per (`pool_number`, `business_number`). This pair is the callback route.

## `one_way_pool_numbers` (scenario 3)

| Column | Notes |
|---|---|
| `phone_number` PK | |
| `status` | `active` \| `retired` |
| `use_count`, `last_used_at` | Used by the default strategy |
| `reputation_score`, `tags`, `area_code` | Reserved for later selection logic |

## `dedicated_numbers` (scenario 4)

| Column | Notes |
|---|---|
| `phone_number` PK | |
| `status` | `assigned` (bought for a user) \| `retired` (released from Twilio). `reserved` is no longer used. |
| `external_customer_id` | UNIQUE; cleared when retired, so the user can be given a new number |
| `assigned_at` | |
| `inbound_greeting` | Spoken on calls to this number (migration 7). NULL = TAC default, `''` = silent |

## `caller_id_selections` (audit trail: grants *and* releases)

| Column | Notes |
|---|---|
| `selection_id` PK | `CS…`; returned as `selectionId` (selection) or `releaseId` (release) |
| `external_customer_id`, `type`, `target`, `destination` | The request |
| `outcome` | `granted` \| `denied` \| `error` \| `released` (migration 3) \| `pending_verification` (migration 5) |
| `caller_id`, `lease_id` | What was handed out |
| `authority` | JSON: the validate-authority result (allowed, reasons, signals) |
| `reason` | Why it was denied or errored, or the release reason |
| `created_at` | |
| `revoked_at`, `revoked_reason` | Set when a release or user deletion revoked it (migration 8). A revoked selection can't place calls; `outcome` stays `granted` |
| `purpose` | What the call is for, any scenario (migration 10) |
| `outbound_greeting`, `inbound_greeting` | Greetings for calls on this selection (migration 7). NULL = TAC default, `''` = silent. See [selection.md](selection.md#welcome-greetings) |

## `outbound_call_attempts` (migration 4)

Every `place-outbound-call` invocation, tied to the selection it used.

| Column | Notes |
|---|---|
| `attempt_id` PK | `OC…`; returned as `attemptId` |
| `selection_id` | FK-like link to `caller_id_selections.selection_id` |
| `external_customer_id`, `caller_id`, `destination` | Copied from the selection |
| `outcome` | `placed` \| `rejected` \| `error` |
| `reason` | Rejection or error reason |
| `call_sid` | UNIQUE; set when placed |
| `call_status` | Latest status callback |
| `created_at`, `updated_at` | |

## `verified_caller_ids` (scenario 1, migration 5)

| Column | Notes |
|---|---|
| `external_customer_id` PK | |
| `phone_number` | E.164, from `onboarding_users` |
| `status` | `pending` \| `verified` \| `failed` \| `removed` |
| `outgoing_caller_id_sid` | The Twilio Outgoing Caller ID (PN…), once verified |
| `validation_call_sid`, `validation_code` | Twilio's verification call. The code is cleared once the call completes. |
| `requested_at`, `verified_at`, `expires_at`, `removed_at` | `expires_at` resets on each granted selection |
| `granted_since_verified` | 0 until the first grant after a verification |
| `last_error` | Failure or removal note |
