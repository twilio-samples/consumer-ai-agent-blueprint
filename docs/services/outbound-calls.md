# Outbound calls

Places a call that, once answered, follows **exactly the same path as an inbound call**: conference plus AI participant.

- Code: `src/custom-routes/functions/place-outbound-call/index.ts`
- Auth: `Authorization: Bearer <FUNCTIONS_API_KEY>`. You call this route, not Twilio.
- **Every call must be tied to a caller-ID selection.** There is no way to place a call without one.

## `POST /functions/place-outbound-call`

```bash
# 1. get a caller ID
curl -X POST https://<domain>/caller-id/selection -H "Authorization: Bearer $FUNCTIONS_API_KEY" \
  -H 'content-type: application/json' \
  -d '{"type":"business-one-way","externalCustomerId":"cust_123","destination":"+15551234567"}'
# → { "selectionId": "CS…", "callerId": "+1…" }

# 2. place the call with it
curl -X POST https://<domain>/functions/place-outbound-call -H "Authorization: Bearer $FUNCTIONS_API_KEY" \
  -H 'content-type: application/json' \
  -d '{"selectionId":"CS…","to":"+15551234567","params":{"welcomeGreeting":"Hi Sam"}}'
# → 201 { "status": "placed", "attemptId": "OC…", "callSid": "CA…", "from": "+1…" }
```

| Field | Required | Notes |
|---|---|---|
| `selectionId` | ✅ | From `POST /caller-id/selection` |
| `to` | ✅ | E.164. **Must equal the selection's `destination`.** |
| `params` | | Sent as query params on `/twiml`, the same as inbound (e.g. `welcomeGreeting`). `welcomeGreeting: ""` means silent; omit it to use the selection's stored outbound greeting (or TAC's default if none) |

- **`from` is not accepted** (`400`). The caller ID always comes from the selection.
- **`selectionId` is added to `/twiml` by the server.** Any `params.selectionId` you send is overwritten.

## Selection checks

| Check | Rejection | Status |
|---|---|---|
| Selection exists | `selection_not_found` | 404 |
| Its outcome is `granted` (not `denied`, `error` or `released`) | `selection_not_granted:<outcome>` | 409 |
| It hasn't been revoked (by a release or the customer being deleted) | `selection_revoked:<reason>` | 409 |
| The customer still has an onboarding record | `customer_not_onboarded` | 409 |
| `to` matches its `destination` | `destination_mismatch` | 409 |
| Created within `CALLER_ID_SELECTION_MAX_AGE_SECONDS` (default 24h) | `selection_expired` | 409 |
| Its lease (scenario 2) is still active | `lease_not_active` | 409 |
| The customer's number (scenario 1) is still a verified caller ID | `caller_id_not_verified` | 409 |

- **A selection can place more than one call** (retries, redials). Each call is audited separately.
- **To get a fresh caller ID**, call `/caller-id/selection` again. For an existing lease it returns the same number.

## Responses

| Status | `status` | When |
|---|---|---|
| `201` | `placed` | Twilio accepted the call |
| `400` | `failed` | Invalid body |
| `404` / `409` | `rejected` | A selection check failed |
| `400` / `502` | `failed` | Twilio rejected or errored |

- **Every response after validation includes an `attemptId`.**
- **If the call was placed but the audit write failed,** you still get `201 placed` with `attemptId: null`, and an error is logged. The call is live, so retrying would dial the business twice.

## Audit trail: `outbound_call_attempts`

Every invocation that passes body validation gets one row.

| Column | Notes |
|---|---|
| `attempt_id` | `OC…`; returned as `attemptId` |
| `selection_id` | The selection used, which ties the call back to `caller_id_selections` |
| `external_customer_id`, `caller_id`, `destination` | Copied from the selection |
| `outcome` | `placed` \| `rejected` \| `error` |
| `reason` | Why it was rejected or errored |
| `call_sid` | Set when placed |
| `call_status` | Latest status callback (`ringing`, `completed`, `busy`…) |

- **Full history of one call:** `caller_id_selections` (who got the number, and why) → `outbound_call_attempts` (each dial) → `call_status`.

## What happens

1. Check the selection; a rejection is audited.
2. `calls.create`:
   - `from` = the selection's caller ID
   - `url` = `/twiml?selectionId=…&<params>`
   - a status callback, plus AMD if enabled
3. Audit the placed call.
4. When someone answers, `/twiml` binds the call to the customer through the `selectionId`, then continues as for an inbound call. See [conference-calls.md](conference-calls.md) and [../caller-id/routing.md](../caller-id/routing.md).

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
- **Events:** `initiated`, `ringing`, `answered`, `completed`. The latest status is written to the attempt's `call_status`.
- **Not connected:** `busy`, `no-answer`, `failed` and `canceled` are logged as warnings. `/twiml` never ran, so there's nothing to clean up.

## Direction and phone numbers

| | Inbound | Outbound |
|---|---|---|
| `externalPhoneNumber` (the other party) | `From` | `To` |
| `twilioPhoneNumber` (us) | `To` | `From` |
| `direction` | `inbound` | `outbound` |
