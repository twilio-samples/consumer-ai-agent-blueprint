# Configuration

All settings are environment variables, usually in `.env`. Template: [`.env.example`](../.env.example).

## Required

`npm run setup` fills in every required value for you; see [provisioning.md](provisioning.md#npm-run-setup-start-here).

| Variable | Used by | Notes |
|---|---|---|
| `TWILIO_ACCOUNT_SID` | everything | |
| `TWILIO_AUTH_TOKEN` | signature validation | |
| `TWILIO_API_KEY`, `TWILIO_API_SECRET` | REST calls | API key auth |
| `TWILIO_PHONE_NUMBER` | AI participant `from`, inbound main number | E.164. **Not** an outbound caller ID: those always come from a selection. |
| `TWILIO_VOICE_PUBLIC_DOMAIN` | callback URLs, signatures | Bare host, e.g. `abc.ngrok.dev`. **Must match what Twilio calls**, or you get 403s. |
| `TWILIO_TWIML_APP_SID` | AI conference leg | |

## Feature settings

| Variable | Default | Used by |
|---|---|---|
| `DASHBOARD_API_KEY` | n/a (protected routes return 503 without it) | Every API-key route, and the dashboard sign-in. `npm run setup` generates it. Formerly `FUNCTIONS_API_KEY`, which is still read with a warning |
| `TWILIO_VERIFY_SERVICE_SID` | n/a (onboarding returns 503 without it) | Onboarding OTP |
| `TWILIO_VERIFY_BRAND_NAME` | n/a | Verify Service name and OTP text, when setup or provision creates the service |
| `ONBOARDING_TTL_DAYS` | `90` | Onboarding record expiry |
| `DB_PATH` | `./data/app.db` | SQLite |
| `OUTBOUND_AMD_ENABLED` | `false` | Outbound calls |
| `OUTBOUND_AMD_MODE` | `Enable` | `Enable` \| `DetectMessageEnd` |
| `OUTBOUND_AMD_TIMEOUT_SECONDS` | `30` | 2–60 |
| `CALLER_ID_MAX_LEASE_TTL_SECONDS` | `7776000` (90 days) | Lease length cap |
| `CALLER_ID_LEASE_SWEEP_INTERVAL_MS` | `60000` | Lease sweeper |
| `CALLER_ID_SELECTION_MAX_AGE_SECONDS` | `86400` (24h) | How long a **one-way** selection can place calls. Other scenarios last as long as their number ([details](services/outbound-calls.md#selection-checks)) |
| `VERIFIED_CALLER_ID_TTL_DAYS` | `30` | How long an on-behalf-of caller ID stays verified on the account |
| `CALLER_ID_DESTINATION_LINE_TYPE_CHECK` | `warn` | `off` \| `warn` \| `deny`: Lookup whether a business destination is a mobile (TCPA) before granting a caller ID. Costs one Lookup per number, reused for 30 days ([details](caller-id/selection.md#destination-line-type-tcpa)) |
| `CALLER_ID_DEDICATED_AREA_CODE` | any US | Preferred area code for on-demand dedicated numbers |
| `SAY_VOICE` | `ElevenLabs.UgBBYS2sOqTuMpoF3BR0` | Voice for fixed `<Say>` messages (shared-number message, AI-unavailable apology). The default is ConversationRelay's default en-US ElevenLabs voice, so they sound like the agent. ElevenLabs voices for `<Say>` are in public beta; Polly or Google voice names also work |
| `SAY_LANGUAGE` | `en-US` | Language for those messages. For ElevenLabs, Twilio picks the model from it (Flash 2.0 for English, 2.5 otherwise) |
| `CALLER_ID_ON_BEHALF_OF_VERIFICATION` | `required` | `required` verifies the user's number on the account (maximum security). `skip` is only for accounts set up for it by Twilio sales; leave it at `required` otherwise. |

## Optional

| Variable | Default | Notes |
|---|---|---|
| `PORT`, `HOST` | `8000`, `0.0.0.0` | |
| `TWILIO_TWIML_APP_NAME` | `tac-conference-agent` | TwiML App name, for setup and provision |
| `LOG_LEVEL` | `info` | Falls back to `TWILIO_LOG_LEVEL` |
| `LOG_PRETTY` | pretty unless production | |
| `NODE_ENV` | | `production` gives JSON logs |
| `TAC_ANALYTICS_DISABLED` | | `true` turns off TAC telemetry |
| `DISABLE_TWILIO_SIGNATURE_VALIDATION` | `false` | **Local testing only** |

## Gotchas

- **Inline comments are fine** (`KEY=value   # note`); dotenv strips them.
- **Changing the tunnel domain:** run `npm run update-domain`, then restart the server. It re-points every webhook and saves the new domain.
