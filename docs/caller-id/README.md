# Caller ID

Decides **which number the AI calls from** when it acts for a user, and what happens when someone calls that number back.

- Code: `src/custom-routes/caller-id/` (selection, release) and `conference/.utils/number-routing.ts` (callbacks)
- All endpoints need `Authorization: Bearer <DASHBOARD_API_KEY>`.

## Docs

- [selection.md](selection.md): `POST /caller-id/selection`, validate-authority, greetings
- [on-behalf-of.md](on-behalf-of.md): scenario 1, verifying the user's own number
- [release.md](release.md): `POST /caller-id/release`
- [routing.md](routing.md): how `/twiml` binds calls and routes callbacks
- [bridge.md](bridge.md): bringing the user into a live call
- [data-model.md](data-model.md): tables

## Scenarios at a glance

| # | `type` | Number the business sees | Callback goes to |
|---|---|---|---|
| 1 | `on-behalf-of` | The user's own number, verified on the account | The user, directly |
| 2 | `business-with-proxy` (business two-way with proxy) | Leased per (user, business) | The user's agent |
| 3 | `business-one-way` | Shared pool, never blocked | The shared-number message |
| 4 | `unique` | Dedicated to the user, bought on first request | The user's agent |

Every scenario can [bridge the user in](bridge.md#caller-id-per-scenario).

## Lifecycle

```
POST /caller-id/selection ─► validate-authority ─► pick a number ─► audit (granted / denied / error / pending_verification)
          │ (on-behalf-of: 202 pending until the user completes Twilio's verification call)
          │ { selectionId, callerId, leaseId? }
          ▼
POST /functions/place-outbound-call  { selectionId, to }   ─► audit (outbound_call_attempts)
          ▼
/twiml binds the call to the user ─► conference + AI
          ▼
(scenario 2) the business calls back ─► the same user's agent
          ▼
(any scenario) the business asks for the user ─► the agent bridges them into the call
          ▼
POST /caller-id/release ─► leases released / dedicated number released from Twilio /
                          verified caller ID removed from the account ─► audit (released)
```

## 1. On behalf of

- The business sees the user's own number, so callbacks go straight to the user. Only for calling businesses (`target: business`).
- **Maximum-security model:** possession must be approved, Twilio confirms the user owns the number with a verification call, and the verification is time-limited. This adds friction for users; lower-friction approaches are available through your Twilio sales team.
- **Verification throughput is limited** (voice 20 CPS shared; SMS 4 a minute per subaccount): talk to your account team before relying on it at volume. See [twilio-approvals.md](../twilio-approvals.md#verified-caller-id-throughput-scenario-1).
- Full detail: [on-behalf-of.md](on-behalf-of.md).

## 2. Business two-way with proxy (leased)

- **Lease key:** (user, business). One number serves many users at once, as long as each is calling a *different* business.
- **Callback route:** (pool number dialled, caller's number) → the lease → the user's agent. A business calling back from a different number won't match; see [routing.md](routing.md#known-limitation-callbacks-depend-on-the-businesss-caller-id).
- **Lease length** is set per request (`leaseTtlSeconds`), up to `CALLER_ID_MAX_LEASE_TTL_SECONDS`.
- **Reuse:** asking again for the same user and business returns the same lease, extended if the new TTL is longer.
- **Expiry:** checked whenever a lease is read, plus a sweeper every `CALLER_ID_LEASE_SWEEP_INTERVAL_MS`. The number is then free for the next lease to that business.
- **Early end:** [release](release.md), for all of a user's leases, one business, or one lease.
- **Exhaustion:** `503 leased_pool_exhausted` means every pool number already has a lease to *that business*. Overflow is a [TODO](../todo.md).
- **Bridge caller ID** is the leased number, expected to carry the AI platform's CNAM branding.

## 3. Business one-way

- **Shared:** a number is never held; many agents can use it at once.
- **Selection:** a pluggable strategy (`setOneWayStrategy`); the default is least recently used. `reputation_score`, `tags` and `area_code` columns are reserved for smarter strategies.
- **Callbacks** hear the shared-number message.

## 4. Unique (dedicated)

- **One number per user, bought on demand.** No pre-bought pool: the first request buys a US local voice number, points it at `/twiml` and assigns it; later requests return the same number. Simultaneous first requests share one purchase.
- **Area code:** `CALLER_ID_DEDICATED_AREA_CODE` to prefer one; otherwise any US number.
- **Inbound calls** to the number route to the user's agent.
- **Cost:** billed monthly until [released](release.md), which gives the number back to Twilio. The user's next request buys a new one.
- **Failures:** `502` with `no_numbers_available`, `number_search_failed` or `number_purchase_failed`.
- **Not covered yet:** releasing automatically when onboarding expires ([TODO](../todo.md)).

## Pools

| Pool | Table | Holds a number for a user? | Released by |
|---|---|---|---|
| Leased | `leased_pool_numbers` + `leases` | Yes, per (user, business), until the lease ends | Release, TTL expiry |
| One-way | `one_way_pool_numbers` | No | n/a |
| Dedicated | `dedicated_numbers` | Yes, bought on demand and kept until released | Release (the number is released from Twilio) |
| Verified caller IDs | `verified_caller_ids` | The user's own number, for the TTL | Release, TTL expiry |

`npm run setup` fills the leased and one-way pools; grow or shrink them later from the dashboard or the API ([provisioning.md](../provisioning.md#number-pools)).
