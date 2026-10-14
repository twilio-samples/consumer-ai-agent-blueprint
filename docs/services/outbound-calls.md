# Outbound calls

Places a call that, once answered, follows **exactly the same path as an inbound call** (conference + AI participant).

- Code: `src/custom-routes/functions/place-outbound-call/index.ts`
- Auth: `Authorization: Bearer <FUNCTIONS_API_KEY>` (called by you, not Twilio)

## `POST /functions/place-outbound-call`

```bash
curl -X POST https://<domain>/functions/place-outbound-call \
  -H "Authorization: Bearer $FUNCTIONS_API_KEY" \
  -H 'content-type: application/json' \
  -d '{"to":"+15551234567","from":"+18005550100","params":{"welcomeGreeting":"Hi Sam","selectionId":"CS…"}}'
# → 201 {"callSid":"CA…","status":"queued"}
```

| Field | Required | Notes |
|---|---|---|
| `to` | ✅ | E.164 |
| `from` | | E.164; defaults to `TWILIO_PHONE_NUMBER`. Use the `callerId` from [caller-ID selection](../caller-id/selection.md). |
| `params` | | Sent as query params on `/twiml`, the same as inbound. Include `selectionId` to bind the call to a customer. |

- **Responses:**
  - `201` with `{ callSid, status }`
  - `400` for an invalid number
  - `401` for a bad API key
  - `502` if Twilio returned an error
- **`from` isn't checked against selections yet.** Requiring a `selectionId` is in [../todo.md](../todo.md).

## What happens

1. `calls.create`:
   - `url = /twiml?<params>`
   - a status callback
   - AMD, if enabled
2. When someone answers, Twilio POSTs to `/twiml` with `Direction=outbound-api` and, with AMD on, `AnsweredBy`.
3. `/twiml` behaves as for an inbound call. See [conference-calls.md](conference-calls.md).

## Answering machine detection (AMD)

| Env | Default | Meaning |
|---|---|---|
| `OUTBOUND_AMD_ENABLED` | `false` | Turn AMD on or off |
| `OUTBOUND_AMD_MODE` | `Enable` | `Enable` answers as soon as Twilio knows. `DetectMessageEnd` waits for the voicemail beep. |
| `OUTBOUND_AMD_TIMEOUT_SECONDS` | `30` | 2–60 |

- **Synchronous:** the person who answers hears a few seconds of silence while detection runs.
- **Machine answers** go to the answering-machine handler, which hangs up silently by default.
- **For voicemail drops:** use `DetectMessageEnd`, and set a handler that `<Say>`s a message.

## Status callback: `POST /functions/place-outbound-call/status`

- Twilio webhook, signature validated.
- Events: `initiated`, `ringing`, `answered`, `completed`.
- `busy`, `no-answer`, `failed` and `canceled` are logged as warnings ("did not connect").
- **Logging only for now.** `/twiml` never ran for these calls, so there's nothing to clean up.

## Direction and phone numbers

| | Inbound | Outbound |
|---|---|---|
| `externalPhoneNumber` (the other party) | `From` | `To` |
| `twilioPhoneNumber` (us) | `To` | `From` |
| `direction` | `inbound` | `outbound` |
