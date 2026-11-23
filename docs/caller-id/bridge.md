# Bridge the primary user

Brings the user (the "primary user") into a live call with a business, e.g. when the business needs them to confirm or authorise something themselves.

> **Requires an approved Trust Hub Business Profile.** Without one, Twilio's concurrency limit rejects the third leg (10004): the user is never dialled and the business hears a busy tone. See [twilio-approvals.md](../twilio-approvals.md#voice-concurrency-required-for-bridging).

- Code: `src/custom-routes/functions/bridge-primary-user/`
  - `.utils/bridge.ts`: the logic
  - `index.ts`: the HTTP route and the TAC tool

## Two entry points, one implementation

| Entry point | Use |
|---|---|
| The `bridge_primary_user` tool | For an LLM to call. Registered with the other agent tools; see [agent-tools.md](../services/agent-tools.md#giving-them-to-an-llm) |
| `POST /functions/bridge-primary-user { "conferenceName": "CA…" }` | Testing / external orchestration. API key required |

## Demo without an LLM

`onMessageReady` in `src/index.ts` has a **DEMO ONLY** block that stands in for the model's decision:

- It matches what the business says against example requests in `src/agent/bridge-intent.ts`, such as "can you bridge in the original caller" or "can I speak to the customer directly".
- On a confident match it calls the same `bridge_primary_user` tool an LLM would, then speaks a confirmation or an apology.
- Anything else gets the fixed placeholder reply.
- **When the user answers,** a second DEMO trigger runs `leave_call`, so the AI hands over and drops off ([demo triggers](../services/agent-tools.md#demo-triggers)).

Tuning:

- **New wording:** add it to `BRIDGE_INTENT_PHRASES`. If it uses a new verb or a new word for the user, add that to `SYNONYMS`.
- **Strictness:** `BRIDGE_INTENT_THRESHOLD` (0-1, default 0.75).
- It only fires if the message asks to connect *and* names the user ("them", "the client", "the account holder"…), or uses an explicit bridge verb ("can you bridge?", "patch them in"). "Connect me to billing" never fires.
- The match runs locally, with no model or API calls. It shows the flow; it is not production intent detection.

When you connect an LLM, delete the block and `src/agent/bridge-intent.ts`, and register the tool with the model.

**To try it:** place a call in any scenario, answer as the business, and say "can you bridge in the customer". The user's phone rings from the caller ID for that scenario (see below).

## What it does

**At most once per call**, however it's called (LLM tool, HTTP route, demo): the function claims a per-call flag before dialling, so a second request gets `409 bridge_already_requested`. A failed dial or a failed leg clears it, so the business can ask again.

1. Load the call context by `conferenceName`.
2. Look up who to dial, from the server only. **Input never supplies a phone number:**
   - the user comes from `externalCustomerId` in the call context
   - their number comes from `onboarding_users.phone_number`
   - the caller ID depends on the scenario (see [Caller ID per scenario](#caller-id-per-scenario))
3. `participants.create` with:
   - `from`: that caller ID
   - `to`: the user
   - `label`: `primary-user`
   - `beep: onEnter`, `endConferenceOnExit: true` (see [who ends the call](../services/conference-calls.md#who-ends-the-call))
   - `statusCallback`: `/functions/bridge-primary-user/status?conferenceName=…`
4. Scenario 2 only: mark the lease touched (`context.lastBridgeAt`).

## If the user can't be reached

A successful `participants.create` only means Twilio accepted the request; the user's leg can still fail seconds later. Two signals report it, and `.utils/bridge-outcome.ts` handles both:

| Signal | Covers |
|---|---|
| The leg's own status callback (`/functions/bridge-primary-user/status`) | `busy`, `no-answer`, `failed` after dialling |
| Conference `participant-leave` with `participant_add_failed` (`/conference/status`) | Rejected before dialling (e.g. **10004**). The leg's status callback never fires in this case |

On a failure:

- A `bridge.failed` event is recorded with the status, error code and which signal reported it.
- The AI tells the business in the live call, e.g. "their line is busy… can I take a message?"
- The once-per-call flag is cleared, so the business can ask again.
- Each failed leg is announced once, even if both signals arrive.

- The wording is in `FAILURE_MESSAGES`.

## Refusals

| Reason | Status |
|---|---|
| `conference_not_found` | 404 |
| `conference_not_started` | 409 |
| `call_not_bound_to_customer` | 409 |
| `call_has_no_caller_id_scenario` | 409 |
| `lease_not_active` (scenario 2) | 409 |
| `one_way_number_unknown` (scenario 3: the call's number isn't in the one-way pool) | 409 |
| `dedicated_number_not_assigned` (scenario 4) | 409 |
| `one_way_pool_empty` (scenario 1) | 503 |
| `customer_not_onboarded` | 409 |
| `invalid_primary_user_number` (it's the business, or the chosen caller ID) | 409 |
| `bridge_already_requested` (one bridge per call; cleared if the dial or the user's leg fails) | 409 |
| `participant_create_failed` | 502 |

## Caller ID per scenario

The number the user sees when their phone rings:

| Scenario | Caller ID for the bridge | Why |
|---|---|---|
| 1 · On behalf of | A one-way pool number (least recently used) | The call itself uses the user's own number, and you can't call someone from their own number |
| 2 · Business two-way with proxy | The leased number | Expected to carry the AI platform's branding (CNAM, the caller name shown on screen) |
| 3 · Business one-way | The one-way number this call is using | Already the number on this call |
| 4 · Unique | The user's dedicated number | Their own agent number, so they'll recognise it |

- **Never the user's own number.**
- The choice is in `bridgeCallerId()` in `.utils/bridge.ts`.
