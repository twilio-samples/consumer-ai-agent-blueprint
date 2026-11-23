# On behalf of (scenario 1)

The AI calls a business **from the user's own phone number**. The business sees the user's number, and callbacks go straight to the user.

- Code:
  - `caller-id/selection/.utils/selectors.ts` (`selectOnBehalfOf`)
  - `caller-id/.utils/verified-caller-id.ts`
  - `caller-id/verification-status/index.ts`
- Table: `verified_caller_ids` (see [data-model.md](data-model.md))

## Security model

This implementation uses the **maximum-security model**. Before the AI may present a user's number, that number must be:

1. **Onboarded, with possession approved:** the user proved they hold the phone with an OTP. Otherwise selection is denied (`403 possession_not_approved`).
2. **Verified on the Twilio account as a caller ID:** the user answers a verification call from Twilio and enters a code.
3. **Time-limited:** the verification lasts `VERIFIED_CALLER_ID_TTL_DAYS` (default 30). After that it's **removed from the account** automatically.

> **Note:** this model is the most secure, but it adds friction for users. They must answer a verification call before their first on-behalf-of call, and again after each expiry. Alternative approaches with less friction are available; speak to your Twilio sales team.

## Flow

```
POST /caller-id/selection { type: "on-behalf-of", externalCustomerId, destination }
   │
   ├─ not onboarded / possession not approved ─► 403 denied
   ├─ already verified, unexpired ─────────────► 201 granted  (TTL reset)
   ├─ already verified on the account ─────────► 201 granted  (adopted, TTL set)
   └─ not verified ────────────────────────────► 202 pending_verification { validationCode }
                                                    │
        Twilio calls the user ◄─────────────────┘
        user enters the code on the keypad
                                                    │
        POST /caller-id/verification-status ◄───────┘  (Twilio: success | failed)
                                                    │
POST /caller-id/selection again ───────────────────► 201 granted { callerId: <user's number> }
POST /functions/place-outbound-call { selectionId, to } ─► the business sees the user's number
```

## `POST /caller-id/selection` responses (on-behalf-of)

| Status | `status` | Meaning |
|---|---|---|
| `201` | `granted` | `callerId` is the user's number; `expiresAt` is when its verification lapses |
| `202` | `pending_verification` | Show `validationCode` to the user, then ask again once they've answered Twilio's call |
| `400` | `failed` | `target` must be `business`; you can't call someone from their own number |
| `403` | `denied` | No onboarding record, or possession not approved |
| `409` | `failed` | `customer_not_onboarded` |
| `502` | `failed` | Twilio refused the verification request |

- **`details.verification`** says how the number got there:

| Value | Meaning |
|---|---|
| `started` | A new verification call is under way |
| `in_progress` | A verification call is already under way; the same code is returned |
| `verified` | First grant after the verification succeeded |
| `extended` | Already verified; the TTL is reset |
| `adopted` | The number was already verified on the account; we took it over and set our TTL |

- **The phone number always comes from the onboarding record.** It's never taken from the request.

## TTL

- **Set** when the number is verified or adopted.
- **Reset** on every granted on-behalf-of selection, so the clock restarts with each use.
- **On expiry:** the sweeper (every `CALLER_ID_LEASE_SWEEP_INTERVAL_MS`) removes the caller ID from the Twilio account and marks the record `removed`. The next request starts verification again.
- **Shared numbers:** if two users verified the same phone number, it stays on the account until the last one expires.

## Placing the call

- `place-outbound-call` re-checks, **at call time**, that the user's number is still verified and unexpired.
- A selection granted earlier can't be used after a release or expiry (`409 caller_id_not_verified`).

## Release

- `POST /caller-id/release { externalCustomerId, type: "on-behalf-of" }` removes the caller ID from the account immediately. See [release.md](release.md).
- Releasing while verification is pending closes it. A late "success" from Twilio is then ignored.
- **Re-onboarding with a different phone number** releases the old caller ID and revokes the on-behalf-of selections made with it.

## Gotchas

- **The verification call is in English only.**
- **Calls from verified caller IDs** get B attestation by default (Twilio vouches for the account, not the number). A attestation is available through Twilio sales.
- **Twilio has no expiry for verified caller IDs.** The TTL is enforced by this service, so the sweeper must be running.
- **Throughput is limited:** voice verification calls are capped at 20 CPS on a shared Twilio account, and SMS verification at 4 attempts per minute per subaccount. **Talk to your Twilio account team before relying on this scenario at volume.** See [twilio-approvals.md](../twilio-approvals.md#verified-caller-id-throughput-scenario-1).
