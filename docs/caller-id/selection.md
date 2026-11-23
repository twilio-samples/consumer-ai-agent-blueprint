# Caller-ID selection

Gives the AI a caller ID for a call it's about to place for a user.

- Code: `src/custom-routes/caller-id/selection/`
  - `index.ts`: the route
  - `.utils/destination-line-type.ts`: is the business on a mobile?
  - `.utils/validate-authority.ts`: may this user have a number?
  - `.utils/selectors.ts`: one selector per scenario
- Shared types: `src/custom-routes/caller-id/.utils/types.ts`

## `POST /caller-id/selection`

```json
{
  "type": "business-with-proxy",
  "externalCustomerId": "cust_123",
  "destination": "+13125550123",
  "target": "business",
  "leaseTtlSeconds": 7200,
  "purpose": "christmas light installation quote",
  "outboundGreeting": "Hi, I'm calling about a quote",
  "inboundGreeting": "Thanks for calling back about the quote"
}
```

| Field | Required | Notes |
|---|---|---|
| `type` | ✅ | `on-behalf-of` \| `business-with-proxy` \| `business-one-way` \| `unique` |
| `externalCustomerId` | ✅ | Must have an onboarding record (default policy) |
| `destination` | ✅ | E.164 number the AI will call |
| `target` | | `business` (default) \| `primary-user`. `on-behalf-of` requires `business`. |
| `leaseTtlSeconds` | `business-with-proxy` only | Max `CALLER_ID_MAX_LEASE_TTL_SECONDS` (default 90 days) |
| `purpose` | | Any scenario: what the call is for. Stored on the selection (also on denials), given to the agent in the call context, and shown in [tracebacks](../concepts/traceback.md). Scenario 2 also copies it to the lease, so callbacks get it; a newer selection on the same lease replaces it |
| `outboundGreeting` | | What the AI says when a call placed on this selection connects. `""` = silent |
| `inboundGreeting` | `business-with-proxy` and `unique` only | What the AI says when the business calls back. `""` = silent |

### Welcome greetings

- **Three states:** omitted means TAC's default greeting ("Hello! How can I assist you today?"). `""` means **silent**: the AI says nothing and waits for the other side to speak. Any other text is spoken as written.
- **Where they're stored:** both greetings are saved on the selection, so a later call (e.g. the dashboard's **Call again**) can reuse them. The inbound greeting is also copied to the lease (scenario 2) or the dedicated number (scenario 4). Callbacks are routed by the number dialled, not by the selection, so that's where they read it from. It outlives the selection and lasts as long as the lease or number.
- **Which wins:**
  - Outbound: `params.welcomeGreeting` on place-outbound-call (even `""`), then the selection's `outboundGreeting`, then TAC's default.
  - Inbound: the lease's or dedicated number's greeting, then TAC's default. Calls to the one-way pool and unmatched lease callbacks hear the shared-number message instead.
- **Change them later:** `PATCH /caller-id/selection/:selectionId/greetings` with `{ "outboundGreeting"?, "inboundGreeting"? }`. Omit a field to leave it unchanged; `null` clears it back to TAC's default. Changing the inbound greeting also updates the lease or dedicated number. The latest selection wins: a new scenario 4 selection with an inbound greeting replaces the dedicated number's greeting.

## Responses

| Status | Body | When |
|---|---|---|
| `201` | `{ status: "granted", selectionId, callerId, callbackNumber, leaseId?, expiresAt? }` | Number handed out |
| `202` | `{ status: "pending_verification", selectionId, phoneNumber, validationCode }` | on-behalf-of only: the user must complete Twilio's verification call, then ask again |
| `400` | `{ status: "failed", error }` | Bad input, missing or excessive `leaseTtlSeconds` |
| `403` | `{ status: "denied", selectionId, reasons }` | validate-authority refused |
| `502` | `no_numbers_available` \| `number_search_failed` \| `number_purchase_failed` | `unique` only: couldn't buy a number |
| `503` | `leased_pool_exhausted` \| `one_way_pool_empty` | No pool number available |

- `callbackNumber` is for the agent's opening line ("calling on behalf of…, you can reach us at…"). It's `null` for one-way numbers.
- **Every request is audited** in `caller_id_selections`, with outcome `granted`, `denied`, `error` or `pending_verification`, including denials.

## Order of operations

1. Validate the input, plus the scenario rules (TTL required for leases).
2. Look up the [destination line type](#destination-line-type-tcpa).
3. **validate-authority**.
4. Run the scenario's selector.
5. Write the audit record and respond.

## validate-authority

- Runs for **every** scenario, before any number is touched.
- **Input:** `type`, `target`, `externalCustomerId`, `destination`, the stored onboarding record, and `destinationLineType`.
- **Default policy:**
  - **Deny** if there's no onboarding record (`no_onboarding_record`).
  - **Deny** if the onboarding record has expired (`onboarding_expired`). The user must onboard again (`POST /onboarding/new-user`), which resets the expiry.
  - **Deny** `on-behalf-of` unless possession is approved (`possession_not_approved`), because the AI will present the user's own number.
  - **Mobile destination:** `destination_is_mobile`, or `destination_line_type_unavailable` if Lookup failed. **Deny** in `deny` mode; a note in `warn` mode. See below.
  - Otherwise **allow**, with a note: `possession_not_approved`.
- **Signals snapshot** stored on the audit record: tier, expired, possession, ownership and score, SIM swap, device intel, the user's line type, `destination` (the destination check), and `consent` (the user's consent evidence, kept for [tracebacks](../concepts/traceback.md#consent-evidence-survives-user-deletion)).
- **Replace it** with `setAuthorityPolicy(fn)` before `server.start()`:

```ts
import { setAuthorityPolicy, allow, deny } from './custom-routes/caller-id/selection/index.js';

setAuthorityPolicy(({ type, onboarding }) => {
  if (!onboarding) return deny('no_onboarding_record');
  if (onboarding.possessionStatus !== 'approved') return deny('possession_not_approved');
  if (type === 'business-with-proxy' && onboarding.tier !== 'caller-id-sim-swap') return deny('sim_swap_tier_required');
  return allow();
});
```

- **Fails closed:** if the policy throws, the request is denied (`policy_error`).

### Destination line type (TCPA)

Is the business the AI is about to call on a mobile number? Public business numbers are usually landline or VoIP, but a sole trader's "business line" may be their mobile. The TCPA treats AI-generated voices as an "artificial voice", and calls with one to a wireless number need the called party's prior consent. This is a guard rail, not legal advice: confirm your obligations with counsel.

| `CALLER_ID_DESTINATION_LINE_TYPE_CHECK` | Behaviour |
|---|---|
| `off` | No Lookup |
| `warn` (default) | Lookup; a mobile is allowed, with `destination_is_mobile` in `authority.reasons` |
| `deny` | Lookup; a mobile is refused (`403 denied`, `destination_is_mobile`). Fails closed: a failed Lookup is refused too (`destination_line_type_unavailable`) |

- **Acting on a warning (AI platform):** check `authority.reasons` **before** calling `place-outbound-call`. On `destination_is_mobile`, don't call unless you have the business's prior consent (or ask the user to confirm). The dashboard shows the pattern: it stops between the selection and the call and asks.
- **Where else it shows:** a `WARN` log line (`[destination-line-type]`), the reasons column in **Audit → Caller-ID selections**, and the warning on **Call again**.
- **Only for `target: business`.** Calling the onboarded user (`primary-user`) is skipped, and so is a request the default policy would deny anyway (the user was never onboarded, or their onboarding expired), so it costs no Lookup.
- **Cost:** one Lookup Line Type Intelligence request per destination. The result is reused for 30 days from the last successful Lookup of that number, read back from earlier selections' signals. Failed Lookups aren't reused.
- **Stored** on the selection as `authority.signals.destination`: `mode`, `source` (`lookup`, `reused`, `skipped`), `lineType`, `carrier`, `checkedAt`, `restricted`, `error`.
- **Which line types count:** `RESTRICTED_DESTINATION_LINE_TYPES` in `destination-line-type.ts` (`mobile`). A custom policy can use `destinationLineType` however it likes.

## Selectors

| Scenario | Selector | Behaviour |
|---|---|---|
| `business-with-proxy` | `selectLeased` | Reuse the active lease for (user, business), extending it if the new TTL is longer. Otherwise lease the pool number with the fewest active leases that has **no** active lease to this business. |
| `business-one-way` | `selectOneWay` | Pluggable strategy (`setOneWayStrategy`); the default is least recently used. Increments `use_count`. |
| `unique` | `selectDedicated` | Return the user's dedicated number. If they have none, **buy one on the fly** and assign it. `details.assignment` is `existing` or `provisioned`. |
| `on-behalf-of` | `selectOnBehalfOf` | The user's onboarded number. It must be a verified caller ID: extend it, adopt it, or start verification (`202`). See [on-behalf-of.md](on-behalf-of.md). |

- **Lease allocation runs in one SQLite transaction**, so two requests can't take the same (number, business) route.
- **Expired leases are marked first**, so they never block allocation.

## Then place the call

`POST /functions/place-outbound-call { "selectionId", "to" }`. The caller ID comes from the selection, and the selection is checked again at call time: granted, not revoked, same destination, and still usable. A selection lasts as long as the number it reserved (one-way: 24h), capped at the user's onboarding expiry. See [../services/outbound-calls.md](../services/outbound-calls.md#selection-checks).
