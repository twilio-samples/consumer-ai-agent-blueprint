# Caller ID

Decides **which number the AI calls from** when it acts for an **external customer** (the end user), and what happens when someone calls that number back.

- Code: `src/custom-routes/caller-id/` (selection, release) and `conference/.utils/number-routing.ts` (callbacks)
- All endpoints need `Authorization: Bearer <DASHBOARD_API_KEY>`.

## Docs

- [selection.md](selection.md): `POST /caller-id/selection` and validate-authority
- [on-behalf-of.md](on-behalf-of.md): scenario 1, verifying the customer's own number
- [release.md](release.md): `POST /caller-id/release`
- [scenarios.md](scenarios.md): the 4 scenarios in depth, including open questions
- [routing.md](routing.md): how `/twiml` binds calls and routes callbacks
- [bridge.md](bridge.md): bringing the user into a live call
- [data-model.md](data-model.md): tables

## Scenarios at a glance

| # | `type` | Number the business sees | Callback goes to | Status |
|---|---|---|---|---|
| 1 | `on-behalf-of` | The customer's own number, verified on the account | The customer | ✅ |
| 2 | `business-with-proxy` | Leased per (customer, business) | The customer's agent | ✅ |
| 3 | `business-one-way` | Shared pool, never blocked | The shared-number message | ✅ |
| 4 | `unique` | Dedicated to the customer, bought on first request | The customer's agent | ✅ |

## Lifecycle

```
POST /caller-id/selection ─► validate-authority ─► pick a number ─► audit (granted / denied / error / pending_verification)
          │ (on-behalf-of: 202 pending until the customer completes Twilio's verification call)
          │ { selectionId, callerId, leaseId? }
          ▼
POST /functions/place-outbound-call  { selectionId, to }   ─► audit (outbound_call_attempts)
          ▼
/twiml binds the call to the customer ─► conference + AI
          ▼
(scenario 2) the business calls back ─► the same customer's agent
          ▼
(any scenario) the business asks for the customer ─► the agent bridges them into the call
          ▼
POST /caller-id/release ─► leases released / dedicated number released from Twilio /
                          verified caller ID removed from the account ─► audit (released)
```

## Pools

| Pool | Table | Holds a number for a customer? | Released by |
|---|---|---|---|
| Leased | `leased_pool_numbers` + `leases` | Yes, per (customer, business), until the lease ends | Release, TTL expiry |
| One-way | `one_way_pool_numbers` | No | n/a |
| Dedicated | `dedicated_numbers` | Yes, bought on demand and kept until released | Release (the number is released from Twilio) |
| Verified caller IDs | `verified_caller_ids` | The customer's own number, for the TTL | Release, TTL expiry |

Fill the leased and one-way pools with `npm run provision:pool`; see [../provisioning.md](../provisioning.md). Dedicated numbers aren't pooled; they're bought when first requested.

## Known limitation

**A lease is only as good as the business's caller ID.**
- Callbacks are matched on (leased number dialled, the caller ID the business calls from).
- **A business that calls back from a different number** than the one the agent called won't match. It hears:
  > You've reached an AI Agent, this is a shared number, please call back the consumer's direct number if you have it.
- The same message plays when a lease has expired and the number is back in the pool, and on every call to a one-way number.
- See [routing.md](routing.md#known-limitation-callbacks-depend-on-the-businesss-caller-id).
