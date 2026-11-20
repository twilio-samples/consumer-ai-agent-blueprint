# Provisioning

## `npm run setup` (start here)

Interactive, one command, needs only the Account SID and Auth Token. Every step is find-or-create, so re-running is safe.

| Step | Creates / updates | Saved to `.env` |
|---|---|---|
| Credentials | Checks them against the account (warns on trial accounts) | `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN` |
| API key | A **Standard** API key named `consumer-ai-agent-blueprint`, unless the one in `.env` still works | `TWILIO_API_KEY`, `TWILIO_API_SECRET` |
| Dashboard key | 32 random bytes, unless one exists (renames `FUNCTIONS_API_KEY`) | `DASHBOARD_API_KEY` |
| Public domain | Nothing; the running ngrok tunnel's host is offered as the default. Setup never starts a tunnel | `TWILIO_VOICE_PUBLIC_DOMAIN` |
| Brand | Nothing yet | `TWILIO_VERIFY_BRAND_NAME` |
| TwiML App | `tac-conference-agent`, Voice URL → `/conference/agent-twiml` | `TWILIO_TWIML_APP_SID` |
| Verify Service | Friendly name = brand; 6-digit codes, skip SMS to landlines | `TWILIO_VERIFY_SERVICE_SID` |
| Main number | Pick a voice number on the account or buy one; Voice URL → `/twiml`. Asks before re-pointing a number another app uses | `TWILIO_PHONE_NUMBER` |
| Pools | Tops up to 2 leased + 1 one-way by default (price shown; enter `0` to skip) | n/a (database) |
| Webhooks | Every number the app owns → the current domain | n/a |
| Checks | Same as `npm run doctor` | n/a |

- **`.env` handling:** existing values and comments are kept; new keys go in their `.env.example` position (new file) or a "Set by npm run setup" block. The previous file is saved as `.env.backup-<time>`. Both are owner-only (600).
- **Unattended:** `npm run setup -- --yes` accepts every default. It needs the SID and token in `.env` already, and **buys numbers** if defaults call for it.
- **Code:** `src/scripts/setup.ts`, helpers in `src/scripts/.utils/`.

## Other scripts

| Command | Does |
|---|---|
| `npm run doctor` | Read-only: `.env` complete, credentials and API key valid, TwiML App and Verify Service exist, every number points at the current domain, server reachable through the tunnel. Exits 1 on a failure |
| `npm run update-domain` | After the tunnel's host changes: TwiML App, main number and every active pool / dedicated number → the new domain; saves it to `.env`. Restart the server afterwards |
| `npm run reconcile [-- --dry-run]` | Calls still shown as active are checked against Twilio; finished ones get a closing `conference.ended` event (`source: reconcile`). Live calls are left alone. Also runs automatically at server startup |
| `npm run diagnose [-- CA…]` | Read-only: one call's app events, its legs, the webhooks Twilio called and what we answered, and alerts |
| `npm run provision -- --verify-brand "<brand>" [--configure-number]` | Just the TwiML App, Verify Service and (optionally) main number; writes the SIDs to `.env` |

## Number pools

Grow and shrink the leased (scenario 2) and one-way (scenario 3) pools from the dashboard (**Management → Pools**), the API, or the CLI. All three use the same logic (`src/custom-routes/provisioning/.utils/numbers.ts`).

- **Dedicated numbers (scenario 4) aren't pooled.** `/caller-id/selection` buys one when a customer first asks, and release gives it back to Twilio.
- **Costs money:** each number is billed monthly until it's deactivated. Preview first (dashboard **Preview**, API `dryRun`, CLI `--dry-run`).
- After your public domain changes, `npm run update-domain` re-points every pool number (and the rest).

### API (`/provisioning/*`)

All API-key protected (`Authorization: Bearer <DASHBOARD_API_KEY>`). `:pool` is `leased` or `one-way`.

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

- **CNAM branding** for leased numbers.
- **Verify Fraud Guard**: turn it on for the Verify Service.
- **Event Streams sink**: webhook for Verify events.
- **Geo-permissions**: limit SMS and voice destination countries.
