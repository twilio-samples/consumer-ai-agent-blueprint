# Provisioning

`npm run provision -- --verify-brand "<brand>" [--configure-number]`

## Scripted

| Resource | Purpose | Env var it prints |
|---|---|---|
| TwiML App | Voice URL for the AI conference leg (`/conference/agent-twiml`) | `TWILIO_TWIML_APP_SID` |
| Verify Service | OTPs; friendly name = brand shown in the SMS | `TWILIO_VERIFY_SERVICE_SID` |
| Phone number Voice URL | Inbound calls to `/twiml` (`--configure-number`) | none |

- Idempotent. Re-run it after your public domain changes.

## Number pools

Grow and shrink the leased (scenario 2) and one-way (scenario 3) pools from the dashboard (**Management → Pools**), the API, or the CLI. All three use the same logic (`src/custom-routes/provisioning/.utils/numbers.ts`).

- **Dedicated numbers (scenario 4) aren't pooled.** `/caller-id/selection` buys one when a customer first asks, and release gives it back to Twilio.
- **Costs money:** each number is billed monthly until it's deactivated. Preview first (dashboard **Preview**, API `dryRun`, CLI `--dry-run`).
- After your public domain changes, re-point the pool numbers' Voice URLs (TODO: script it).

### API (`/provisioning/*`)

All API-key protected (`Authorization: Bearer <FUNCTIONS_API_KEY>`). `:pool` is `leased` or `one-way`.

| Route | Does |
|---|---|
| `GET /provisioning/pools` | Both pools: every active number, and whether (and why) it's in use |
| `POST /provisioning/pools/:pool/numbers` | Buy numbers into the pool |
| `POST /provisioning/pools/:pool/numbers/deactivate` | Release numbers from the Twilio account and retire them from the pool |

**Add numbers:**

```json
{ "count": 1, "country": "US", "areaCode": "312", "contains": "555", "region": "IL", "locality": "Chicago", "dryRun": false }
```

- Only `count` is needed (1-20, default 1). `country` defaults to `US`; the rest narrow the search.
- Searches local, voice-capable numbers that need no address, buys them, points their Voice URL at `/twiml`, and adds them to the pool.
- `409 not_enough_numbers_available` if fewer match than requested; nothing is bought.
- `201 { bought: [...], failed: [...] }`. A number taken between search and purchase lands in `failed`; the rest are still bought.

**Deactivate numbers:**

```json
{ "phoneNumbers": ["+13125550100", "+13125550101"] }
```

- Each number is checked again right before release. Numbers **in use are skipped**, never released:
  - **leased:** it has an active lease (callbacks from that business route by it)
  - **one-way:** it's on a call, or a granted selection that can still place calls points at it (not revoked, not expired, and its customer still exists)
- A free number is released from the Twilio account first, then marked `retired`. If Twilio refuses, it stays in the pool.
- `200 { results: [ { phoneNumber, outcome } ] }`, where `outcome` is `released`, `already_absent` (gone from Twilio already; retired anyway), `in_use` (with `inUse` reasons), `not_in_pool` or `failed`.
- **Can't be undone:** a released number may not be available to buy back.
- Retired rows stay in the database as history for past leases and selections.

### CLI

`npm run provision:pool -- --pool leased|one-way --count N [--area-code 312] [--country US] [--dry-run]`

- **Re-running adds `--count` more** numbers. It doesn't top up to a target.
- There's no CLI for deactivating; use the dashboard or the API.

## Shortlist (not scripted yet)

- **Re-point pool numbers** after a domain change.
- **CNAM branding** for leased numbers.
- **Verify Fraud Guard**: turn it on for the Verify Service.
- **Event Streams sink**: webhook for Verify events.
- **Geo-permissions**: limit SMS and voice destination countries.
