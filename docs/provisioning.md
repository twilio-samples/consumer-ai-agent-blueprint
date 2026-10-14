# Provisioning

`npm run provision -- --verify-brand "<brand>" [--configure-number]`

## Scripted

| Resource | Purpose | Env var it prints |
|---|---|---|
| TwiML App | Voice URL for the AI conference leg (`/conference/agent-twiml`) | `TWILIO_TWIML_APP_SID` |
| Verify Service | OTPs; friendly name = brand shown in the SMS | `TWILIO_VERIFY_SERVICE_SID` |
| Phone number Voice URL | Inbound calls to `/twiml` (`--configure-number`) | none |

- Idempotent. Re-run it after your public domain changes.

## Shortlist (not scripted yet)

- **Verify Fraud Guard**: turn it on for the Verify Service.
- **Event Streams sink**: webhook for Verify events.
- **Geo-permissions**: limit SMS and voice destination countries.
