# Outbound calls

Places a call that, once answered, follows **exactly the same path as an inbound call**: conference plus AI participant.

- Code: `src/custom-routes/functions/place-outbound-call/index.ts`
- Auth: `Authorization: Bearer <DASHBOARD_API_KEY>`. Your AI platform calls this route, not Twilio.
- **Every call must be tied to a caller-ID selection.** There is no way to place a call without one.

## `POST /functions/place-outbound-call`

```bash
# 1. get a caller ID
curl -X POST https://<domain>/caller-id/selection -H "Authorization: Bearer $DASHBOARD_API_KEY" \
  -H 'content-type: application/json' \
  -d '{"type":"business-one-way","externalCustomerId":"cust_123","destination":"+15551234567"}'
# → { "selectionId": "CS…", "callerId": "+1…" }

# 2. place the call with it
curl -X POST https://<domain>/functions/place-outbound-call -H "Authorization: Bearer $DASHBOARD_API_KEY" \
  -H 'content-type: application/json' \
  -d '{"selectionId":"CS…","to":"+15551234567","params":{"welcomeGreeting":"Hi Sam"}}'
# → 201 { "status": "placed", "attemptId": "OC…", "callSid": "CA…", "from": "+1…" }
```

| Field | Required | Notes |
|---|---|---|
| `selectionId` | ✅ | From `POST /caller-id/selection` |
| `to` | ✅ | E.164. **Must equal the selection's `destination`.** |
| `params` | | Sent as query params on `/twiml`, the same as inbound (e.g. `welcomeGreeting`; `""` is silent, omitted uses the [stored greeting](../caller-id/selection.md#welcome-greetings)) |

- **`from` is not accepted** (`400`). The caller ID always comes from the selection.
- **`selectionId` is added to `/twiml` by the server.** Any `params.selectionId` you send is overwritten.

## Selection checks

| Check | Rejection | Status |
|---|---|---|
| Selection exists | `selection_not_found` | 404 |
| Its outcome is `granted` (not `denied`, `error` or `released`) | `selection_not_granted:<outcome>` | 409 |
| It hasn't been revoked (by a release or the user being deleted) | `selection_revoked:<reason>` | 409 |
| `to` matches its `destination` | `destination_mismatch` | 409 |
| The user still has an onboarding record, and it hasn't expired | `customer_not_onboarded`, `onboarding_expired` | 409 |
| Scenario 3: created within `CALLER_ID_SELECTION_MAX_AGE_SECONDS` (default 24h) | `selection_expired` | 409 |
| Scenario 2: its lease is still active | `lease_not_active` | 409 |
| Scenario 1: the user's number is still a verified caller ID | `caller_id_not_verified` | 409 |
| Scenario 4: the dedicated number is still assigned to the user | `dedicated_number_not_assigned` | 409 |

- **How long a selection lasts:** as long as the number it reserved: the lease (scenario 2), the caller-ID verification (scenario 1), or until the dedicated number is released (scenario 4). One-way selections reserve nothing, so they last `CALLER_ID_SELECTION_MAX_AGE_SECONDS`, as do scenario 1 selections with `CALLER_ID_ON_BEHALF_OF_VERIFICATION=skip`. **Every selection stops at the user's onboarding expiry.** Expiries are read at call time, so extending a lease or renewing a verification extends earlier selections on it too. Code: `caller-id/.utils/selection-expiry.ts`.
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

## Audit trail

Every invocation that passes body validation gets one `outbound_call_attempts` row ([columns](../caller-id/data-model.md#outbound_call_attempts-migration-4)), with its latest `call_status`. The full history of one call: `caller_id_selections` (who got the number, and why) → `outbound_call_attempts` (each dial) → `events` (what happened on the call).

## What happens

1. Check the selection; a rejection is audited.
2. `calls.create`:
   - `from` = the selection's caller ID
   - `url` = `/twiml?selectionId=…&<params>`
   - a status callback, plus AMD if enabled
3. Audit the placed call.
4. When someone answers, `/twiml` binds the call to the user through the `selectionId`, then continues as for an inbound call. See [conference-calls.md](conference-calls.md) and [../caller-id/routing.md](../caller-id/routing.md).

## Answering machine detection (AMD)

| Env | Default | Meaning |
|---|---|---|
| `OUTBOUND_AMD_ENABLED` | `false` | Turn AMD on or off |
| `OUTBOUND_AMD_MODE` | `Enable` | `Enable` answers as soon as Twilio knows. `DetectMessageEnd` waits for the voicemail beep. |
| `OUTBOUND_AMD_TIMEOUT_SECONDS` | `30` | 2–60 |

- **Synchronous:** the person who answers hears a few seconds of silence while detection runs.
- **Machine answers** go to the answering-machine handler ([conference-calls.md](conference-calls.md#answering-machines-outbound-only)). For voicemail drops, use `DetectMessageEnd` and a handler that `<Say>`s a message ([example](../concepts/extending.md#example-voicemail-drop)).

## Status callback: `POST /functions/place-outbound-call/status`

- Twilio webhook, signature validated.
- **Events:** `initiated`, `ringing`, `answered`, `completed`. The latest status is written to the attempt's `call_status`.
- **Not connected:** `busy`, `no-answer`, `failed` and `canceled` are logged as warnings. `/twiml` never ran, so there's nothing to clean up.
