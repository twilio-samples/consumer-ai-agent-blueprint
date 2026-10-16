# Bridge the primary user

Brings the customer (the "primary user") into a live business call, e.g. when the business needs them to authorise something or prove who they are.

> **Requires an approved Trust Hub Business Profile.** Until one is approved, Twilio limits the account's concurrent calls. The bridge is the third leg on the call, so Twilio rejects it (10004): the customer is never dialled and the business hears a busy tone. Once the profile is approved the limit lifts automatically and bridging works with no changes. See [twilio-approvals.md](../twilio-approvals.md#voice-concurrency-required-for-bridging).

- Code: `src/custom-routes/functions/bridge-primary-user/`
  - `.utils/bridge.ts`: the logic
  - `index.ts`: the HTTP route and the TAC tool

## Two entry points, one implementation

| Entry point | Use |
|---|---|
| `POST /functions/bridge-primary-user { "conferenceName": "CA…" }` | Testing / external orchestration. API key required. |
| `createBridgePrimaryUserTool(twilioClient, config)` | A TAC `defineTool` tool named `bridge_primary_user`, ready to register with an LLM |

```ts
const tools = [createBridgePrimaryUserTool(twilioClient, config)];
openai.chat.completions.create({ tools: tools.map((t) => t.toOpenAIFormat()), … });
```

- The agent finds `conferenceName` in its call context (`getCallContext(session).conferenceName`).

## Demo without an LLM

The blueprint isn't wired to an LLM, so `onMessageReady` in `src/index.ts` has a clearly marked **DEMO ONLY** block that stands in for the model's decision:

- It matches what the business says against example requests in `src/agent/bridge-intent.ts`, such as "can you bridge in the original caller" or "can I speak to the customer directly".
- On a confident match it invokes the same `bridge_primary_user` tool object an LLM would call, with the same arguments, then speaks a confirmation or an apology.
- It bridges at most once per call.
- Anything else gets the fixed placeholder reply, which tells the caller the demo isn't connected to an LLM but can bridge the customer in.

Tuning:

- **New wording:** add it to `BRIDGE_INTENT_PHRASES`. If it uses a new verb or a new word for the customer, add that to `SYNONYMS`.
- **Strictness:** `BRIDGE_INTENT_THRESHOLD` (0-1, default 0.75).
- It only fires if the message asks to connect *and* names the customer ("them", "the client", "the account holder"…), or uses an explicit bridge verb ("can you bridge?", "patch them in"). "Connect me to billing" never fires.
- The match is lightweight and runs locally, with no model or API calls. It shows the flow; it is not production intent detection.

When you connect an LLM, delete the block and `src/agent/`, and register the tool with the model.

**After a successful bridge** the AI hands over and drops off: when the consumer answers, the DEMO trigger runs `leave_call` and the AI says "Now connecting you with the original consumer, I'll leave you to it, goodbye." See [agent-tools.md](../services/agent-tools.md#demo-triggers).

**To try it:** place a call in any scenario, answer as the business, and say "can you bridge in the customer". The onboarded user's phone rings from the caller ID for that scenario (see below). This needs an approved Business Profile (see the note at the top); without one you'll hear a busy tone and the agent's apology.

## What it does

1. Load the call context by `conferenceName`.
2. Look up who to dial, from the server only. **Input never supplies a phone number:**
   - the customer comes from `externalCustomerId` in the call context
   - their number comes from `onboarding_users.phone_number`
   - the caller ID depends on the scenario (see [Caller ID per scenario](#caller-id-per-scenario))
3. `participants.create` with:
   - `from`: that caller ID
   - `to`: the customer
   - `label`: `primary-user`
   - `beep: onEnter`, `endConferenceOnExit: true`: the consumer hanging up ends the call
   - `statusCallback`: `/functions/bridge-primary-user/status?conferenceName=…`
4. Scenario 2 only: mark the lease touched (`context.lastBridgeAt`).

## If the customer can't be reached

A successful `participants.create` only means Twilio accepted the request; the customer's leg can still fail seconds later. Two signals report it, and `.utils/bridge-outcome.ts` handles both:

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
- The usual `failed` cause on accounts without an approved Business Profile is **10004, call concurrency limit**: a bridge needs three simultaneous legs (business, AI, customer). See [twilio-approvals.md](../twilio-approvals.md#voice-concurrency-required-for-bridging).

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
| `participant_create_failed` | 502 |

## Caller ID per scenario

The number the customer sees when their phone rings:

| Scenario | Caller ID for the bridge | Why |
|---|---|---|
| 1 · On behalf of | A one-way pool number (least recently used) | The call itself uses the customer's own number, and you can't call someone from their own number |
| 2 · Business with proxy | The leased number | Expected to carry the AI company's branding (CNAM, the caller name shown on screen) |
| 3 · Business one-way | The one-way number this call is using | Already the number on this call |
| 4 · Unique | The customer's dedicated number | Their own agent number, so they'll recognise it |

- **Never the customer's own number.**
- The choice is in `bridgeCallerId()` in `.utils/bridge.ts`.
