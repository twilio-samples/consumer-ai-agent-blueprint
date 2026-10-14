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

`npm run provision:pool -- --pool leased|one-way --count N [--area-code 312] [--dry-run]`

- **Dedicated numbers (scenario 4) aren't pooled.** `/caller-id/selection` buys one when a customer first asks, and release gives it back to Twilio.

- Buys US local voice numbers, points their Voice URL at `/twiml`, and registers them in the database.
- **Costs money:** each number is billed monthly. Run `--dry-run` first.
- **Re-running adds `--count` more** numbers. It doesn't top up to a target.
- After your public domain changes, re-point the pool numbers' Voice URLs (TODO: script it).

## Current inventory (this account)

| Pool | Numbers |
|---|---|
| Leased | 5 (+15592459515, +15592381881, +15592458630, +16413693655, +15592490637) |
| One-way | 3 (+12294666359, +18782512449, +13183748823) |
| Dedicated | Bought on demand per customer (none yet) |

## Shortlist (not scripted yet)

- **Re-point pool numbers** after a domain change.
- **CNAM branding** for leased numbers.
- **Retire numbers**: release them from Twilio and mark them `retired`.
- **Verify Fraud Guard**: turn it on for the Verify Service.
- **Event Streams sink**: webhook for Verify events.
- **Geo-permissions**: limit SMS and voice destination countries.
