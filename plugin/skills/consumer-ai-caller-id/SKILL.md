---
name: consumer-ai-caller-id
description: Choose and manage the caller ID a consumer AI agent uses when it phones a business on a person's behalf, with Twilio. Covers the four caller-ID scenarios (the user's own verified number, a leased number per user and business with callback routing, a shared one-way pool, a dedicated number bought per user), selection with an authority check and audit trail, call-time checks, callback routing, release, and the TCPA destination check. Use when building an AI agent that places outbound calls for consumers, deciding which number it calls from, routing callbacks to the right user's agent, or managing number pools.
---

# Caller ID for a consumer AI agent

An AI agent calls businesses **for a person** (the "user"). Before every call your platform asks: which number does the business see, and what happens if the business calls that number back? This skill builds that decision as a small service: **select a caller ID → place the call with it → route callbacks → release**.

Reference implementation (TypeScript, Twilio Agent Connect, SQLite): https://github.com/twilio-samples/consumer-ai-agent-blueprint (`src/custom-routes/caller-id/`). Copy patterns, not the repo: everything you need is in this skill and its two files.

- [schema.sql](schema.sql): portable tables for pools, leases, selections, call attempts, verified caller IDs
- [reference.md](reference.md): code for each step (twilio-node), including lease allocation and the Twilio calls

## Pick the scenario per call

| # | Scenario (`type`) | Business sees | A callback reaches | Use when | Cost / friction |
|---|---|---|---|---|---|
| 1 | `on-behalf-of` | **The user's own number**, verified on your Twilio account | The user directly (your app isn't involved) | The business must recognise the user (doctor, bank, school) | Free; the user answers a one-time Twilio verification call |
| 2 | `business-with-proxy` ("business two-way with proxy") | A **pool number leased** to (user, business) | **That user's agent** | You want callbacks, without one number per user | A small pool serves many users |
| 3 | `business-one-way` | A **shared pool number**, never held | A shared-number message | No callbacks expected (bookings, quick enquiries) | Cheapest; a handful of numbers |
| 4 | `unique` | A **number dedicated to the user**, bought on first use | That user's agent, always | The user wants a stable "agent number" | One number per user, billed monthly |

Let the AI platform choose per call; the same user can use different scenarios with different businesses.

## The flow

```
POST /caller-id/selection { type, userId, destination, purpose?, leaseTtlSeconds? }
  1. validate input + scenario rules     (type, E.164 destination, positive integer lease TTL, capped, scenario 2 only;
                                          inboundGreeting only for scenarios 2 and 4; on-behalf-of needs
                                          target business -> 400 on_behalf_of_requires_target_business)
  2. destination line-type check          (TCPA, see below; skip it when step 3 would deny anyway, so a
                                          never-onboarded or expired user doesn't cost a paid Lookup)
  3. authority policy                     (may this user have a number for this call?)
  4. scenario selector                    (pick or verify or buy the number; a throw = 500 selector_error, audited)
  5. write an audit row, ALWAYS           (granted, denied, error, pending_verification)
  -> 201 { selectionId, callerId, callbackNumber, leaseId?, expiresAt?, authority: { reasons } }
     callbackNumber = the caller ID (null for one-way); expiresAt = when the selection stops placing calls
     202 { selectionId, pending_verification, validationCode }   (scenario 1, first time)
     403 { selectionId, denied, reasons }  |  503 leased_pool_exhausted / one_way_pool_empty
     502 no_numbers_available / number_search_failed / number_purchase_failed (4) | validation_request_failed:<code> (1)

POST /place-call { selectionId, to, params? }
  - `from` is NOT accepted: the caller ID always comes from the selection
  - `params`: a map of strings passed to the answer URL as call options (e.g. welcomeGreeting, language), never user data
  - re-check the selection at call time (below), audit every attempt, then calls.create(from = selection.callerId)
POST /place-call/status  (Twilio status callback, signed) -> update the attempt's call_status; log busy/no-answer/failed

Answer webhook (your TwiML URL)
  - outbound: bind the call to the user via selectionId, only if it's granted, unrevoked, and its caller ID
    matches From. Otherwise never bind it: hang up, or let it proceed unbound and log it
  - inbound: route by the number dialled (below)

POST /caller-id/release { userId, type?, businessNumber?, leaseId? }
  - free what the user holds AND revoke their still-usable selections
```

**Rules that make it safe:**

- **Two kinds of route, two kinds of auth.** Your platform's routes (select, place-call, release) need your own API auth; Twilio's webhooks (answer URL, status and verification callbacks) need signature validation. Never neither.
- **Only the server picks numbers.** The request names a scenario and a destination, never a phone number to call from. The user's own number comes from their onboarding record, never from the request.
- **The authority policy runs for every scenario, before any number is touched.** Default: deny if the user was never onboarded or their onboarding expired; for scenario 1, also deny unless the user proved possession of the number (OTP). For the other scenarios a missing OTP is allowed with a `possession_not_approved` note (tighten that if your product needs it). Make it pluggable, and **fail closed** if it throws.
- **Audit every decision, denials included**, with the signals it was based on: onboarding tier and status, the destination check, and a **consent snapshot**: `termsVersion`, `termsAcceptedAt`, `onboardedAt`, `possessionApprovedAt`, `possessionChannel`, `verificationSid` (the same keys the `consumer-ai-traceback` skill reads). A traceback can arrive months later, after the user is deleted.
- **Store a `purpose` on every selection** (optional free text: "quote for gutter cleaning"). It's agent context and the "why" in a traceback.
- **Greetings can be stored too:** `outboundGreeting` (any scenario) and `inboundGreeting` (scenarios 2 and 4 only, copied to the lease or dedicated number for callbacks; the latest selection that sends one wins, including on a reused lease or an existing dedicated number). Omitted means the default greeting, and `""` means silence.

## Scenario rules

### 1. On behalf of (the user's own number)

- **Verify it as an Outgoing Caller ID on your account:** `validationRequests.create({ phoneNumber, statusCallback })` returns a `validationCode`. Twilio calls the user (from +1 415-723-4000); they enter the code on the keypad. Return `202 pending_verification` with the code, show it to the user, and have the platform ask again after the call.
- **Status callback** posts `VerificationStatus=success|failed` and `OutgoingCallerIdSid`. Validate its signature, and ignore it if the user released in the meantime.
- **Error 21450 = already verified on the account.** Adopt it (find its SID with `outgoingCallerIds.list({ phoneNumber })`) instead of failing.
- **A pending verification is reused for ~10 minutes:** return the same code; don't start a second call. Also de-duplicate **simultaneous** first requests (an in-flight promise per user, as for scenario 4), or two verification calls go out.
- **Twilio never expires a verified caller ID; you must.** Keep a TTL (e.g. 30 days, reset on each granted selection), and a sweeper that runs `outgoingCallerIds(sid).remove()` on expiry. If two users verified the same number, keep it until the last one expires. If `remove()` fails, **leave the record `verified`** so the next sweep retries; treat 20404 as already gone; if the SID is missing (an adopted number), look it up with `outgoingCallerIds.list({ phoneNumber })`.
- **Releasing during a pending verification closes it** (e.g. status `removed`, reason `released_while_pending`), so a late "success" callback is ignored.
- **If the user's onboarded number changes,** release their verified caller ID and revoke their scenario 1 selections (from your onboarding update). If you only notice at selection time (the record's number differs), remove the old caller ID **before** verifying the new one, or the old one is orphaned on the account; if that removal fails, return 502 and try again later.
- **Sweep stale state too:** expire leases past `expires_at` (routing already checks expiry at lookup, so this is housekeeping), and close pending verifications older than the reuse window.
- **Friction:** the verification call is English only, and calls get B attestation. Lower-friction options exist through Twilio sales.
- **Throughput is limited: raise it with the Twilio account team before relying on this scenario at volume.** As of November 2026, voice verification calls go out through a shared Twilio account capped at 20 CPS (a single account can be raised, in principle to 1,000 CPS). Verified Caller ID's SMS verification is limited to 4 attempts a minute per subaccount, with the excess blocked (a fix is in progress). Verification is once per user per TTL, so the limits bite at sign-up spikes: queue or spread first verifications, start them at onboarding rather than at the first call, and treat a refused `validationRequests.create` as "retry later".
- Scenario 1 needs `target: business` (`400 on_behalf_of_requires_target_business`): you can't call someone from their own number.
- Some accounts are set up by Twilio sales to present the user's number **without** account verification. In that mode, there's no verification record to bound the selection, so give it the fixed max age.

### 2. Business two-way with proxy (leased)

- **A lease is keyed on (user, business).** One pool number serves many users at once, as long as each is calling a **different** business. Enforce it with a unique index on `(pool_number, business_number)` among active leases.
- **Allocate in one transaction:** expire stale leases first; **reuse** the user's active lease to that business (extend it if the new TTL is longer); otherwise take the pool number with the **fewest active leases that has no active lease to this business**. None left means `503 leased_pool_exhausted` (to that business).
- **Callbacks route on (number dialled, caller's number)** → the active lease → the user's agent. Check expiry **at lookup time**, not just in a sweeper, so an expired lease stops routing on time.
- **Known limitation:** a business that calls back from a **different** number (another branch, a masked main line, an anonymous caller ID) won't match. It's inherent to keying on (user, business). Play a shared-number message, and plan a fallback (voicemail to the user, or a concierge).
- Copy the selection's `purpose` (and any callback greeting) onto the **lease**, and record the granting selection there (`leases.selection_id`, latest wins): callbacks are routed by number, not by selection, so that's where they read context and a traceback finds the consent snapshot.

### 3. Business one-way (shared)

- Never held; any number of agents use a number at once. Pick with a pluggable strategy (default: least recently used, ties broken by lowest use count; later: reputation, area-code match). Don't retire a one-way number while a usable selection or a live call still uses it.
- **Every inbound call** to a one-way number gets the shared-number message, e.g. "You've reached an AI Agent, this is a shared number, please call back the consumer's direct number if you have it." Then hang up.

### 4. Unique (dedicated)

- **Buy on first request:** `availablePhoneNumbers('US').local.list({ voiceEnabled: true, excludeAllAddressRequired: true, areaCode? })`, then `incomingPhoneNumbers.create({ phoneNumber, voiceUrl: <your answer webhook> })`. Later requests return the same number.
- **De-duplicate simultaneous first requests** (an in-memory promise per user), with a UNIQUE constraint on the user as the backstop. If a purchase loses the race, release it back to Twilio.
- **Twilio errors** while searching or buying return `502` (`no_numbers_available`, `number_search_failed`, `number_purchase_failed`), audited as `error`.
- **Inbound calls** to the number always reach the user's agent.
- **Release** removes the number from your Twilio account (billing stops), and the next request buys a new one.

## Placing the call: call-time checks

A selection authorises calls to **one destination from one caller ID**. On every place-call, check:

| Check | Reject with |
|---|---|
| It exists and was granted | `selection_not_found` / `selection_not_granted:<outcome>` |
| It hasn't been revoked (by a release or user deletion) | `selection_revoked:<reason>` |
| `to` equals the selection's destination | `destination_mismatch` |
| The user still exists and their onboarding hasn't expired | `user_not_onboarded` / `onboarding_expired` |
| **Still within its lifetime** (below) | `lease_not_active`, `caller_id_not_verified`, `dedicated_number_not_assigned`, `selection_expired`, `pool_number_retired` (a one-way number taken out of service) |

**A selection lives as long as the number it reserved, capped at the user's onboarding expiry:** the lease's expiry (2), the verification's expiry (1), until the dedicated number is released (4), or a fixed max age such as 24h for one-way (3), which reserves nothing. Read these expiries **live** at call time, so extending a lease or renewing a verification extends earlier selections too. Selections can place several calls (redials); audit each attempt.

- **Twilio refuses the call:** a Twilio 4xx returns 400, anything else 502; audit the attempt as `error`.
- **The call was placed but the audit write failed:** still return `placed` (log the failure). The call is live, so an error would make the platform retry and dial the business twice.
- **Reserved call parameters:** drop any `selectionId` or `conferenceName` the platform puts in `params`; the server sets those.
- **Validate `selectionId`'s format** before the lookup.

## Release

- Scope it by user, scenario (`business-with-proxy`, `unique`, `on-behalf-of`: one-way holds nothing to release), business or lease. A business or lease filter means leases only. Lease release ends routing at once; dedicated numbers are released from Twilio; verified caller IDs are removed from the account (kept if another user still relies on the same number).
- **Also revoke the user's still-usable selections in that scope, including one-way ones.** One-way numbers aren't held, but a live selection still lets the agent call from one. Keep the audit row (outcome stays `granted`) and set `revoked_at` and `revoked_reason`.
- **Revoke exactly the scope:** releasing one business or lease revokes only the selections on the leases actually released; releasing a whole scenario revokes that scenario's; releasing everything revokes everything.
- Audit each released number as its own row (outcome `released`, with the reason). For a lease, store the **business number** as the row's destination and the pool number as its caller ID, so a traceback by business still works.
- **Twilio failures don't vanish:** if a dedicated number or caller ID can't be removed, keep it assigned (it's still billed and still routes), report `failed`, and let the caller retry.
- Deleting a user = release everything, revoke everything, then delete the user. **If any number failed to release, keep the user** and return an error, so the delete can be retried; otherwise a dedicated number keeps billing and routing to a deleted user's agent. Keep selections, attempts and events for tracebacks.

## TCPA destination check (recommended)

US law (the TCPA) treats AI-generated voices as an "artificial voice", and calls with one to a **wireless** number need the called party's prior consent. Public business numbers are usually landline or VoIP, but a sole trader's may be a mobile.

- Before granting, run a Lookup v2 **Line Type Intelligence** request on the destination (`fields: 'line_type_intelligence'`), for `target: business` only.
- Modes: `off`, `warn` (allow, adding `destination_is_mobile`, or `destination_line_type_unavailable` when it couldn't check, to the authority reasons; the platform must decide before dialling), `deny` (refuse). In `deny` mode **fail closed**: an invalid number, no line type, or a Lookup error counts as "couldn't check" and is refused too.
- Cache **successful** results per destination (e.g. 30 days from the original Lookup, not from each reuse) to limit Lookup charges, and store the result on the selection. Never reuse a failed Lookup: retry it next time.
- Line type can't tell a business line from a home line, and it isn't consent. See the `consumer-ai-calling-guardrails` skill.
- Guard rail, not legal advice: have counsel confirm your obligations.

## Build checklist

Every build: authority policy (fail closed) · audit row for every decision · server-chosen caller ID · place-call re-checks with live lifetimes · signed webhooks · selection-bound answer webhook · release that revokes in scope · purpose on the selection · TCPA destination check.

| Also for | Build |
|---|---|
| Scenario 2 | Pool table, lease allocation in one transaction + partial unique index, reuse/extend, callback routing on (To, From) with expiry at lookup, shared-number message for misses |
| Scenario 3 | Pool table, pluggable pick strategy (LRU), shared-number message for every inbound call |
| Scenario 1 | Verification request + status callback (adopt on 21450), your own TTL + removal sweeper, a queue or rate limit for first verifications (and agreed limits with your Twilio account team) |
| Scenario 4 | Buy-on-demand with race de-duplication + UNIQUE backstop, release back to Twilio |

## Gotchas

- **Webhook signatures include the query string.** Twilio signs the full URL as called (including `?selectionId=…`), plus the POST body. Rebuild the URL from your public domain and the raw request URL. Don't merge query parameters into the signed params.
- **Put only an ID in the answer URL** (`?selectionId=…`), never user data. Look everything else up server-side, and re-check that `selection.callerId === From` before binding the call to the user.
- **Pool numbers need your answer webhook as their Voice URL.** Re-point them all when your public domain changes, or callbacks silently fail.
- **Leases have no "ownership" outside your database.** Twilio only knows the pool number points at your webhook. Your lease table is the routing source of truth, so back it up and keep it consistent.
