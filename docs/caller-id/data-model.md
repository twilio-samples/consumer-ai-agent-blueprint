# Data model (migrations 2 and 3)

- Same SQLite database as onboarding (`DB_PATH`). Demo only.
- Repository: `src/db/caller-id-inventory.ts`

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
| `purpose` | Free text from the AI |
| `context` | JSON: `lastOutboundAt`, `lastInboundAt`, `lastBridgeAt` |
| `leased_at`, `expires_at`, `ended_at`, `last_call_at` | ISO-8601 |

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
| `status` | `reserved` \| `assigned` \| `retired`; release puts an assigned number back to `reserved` |
| `external_customer_id` | UNIQUE; NULL while reserved |
| `assigned_at` | |

## `caller_id_selections` (audit trail: grants *and* releases)

| Column | Notes |
|---|---|
| `selection_id` PK | `CS…`; returned as `selectionId` (selection) or `releaseId` (release) |
| `external_customer_id`, `type`, `target`, `destination` | The request |
| `outcome` | `granted` \| `denied` \| `error` \| `released` (added in migration 3) |
| `caller_id`, `lease_id` | What was handed out |
| `authority` | JSON: the validate-authority result (allowed, reasons, signals) |
| `reason` | Why it was denied or errored, or the release reason |
| `created_at` | |
