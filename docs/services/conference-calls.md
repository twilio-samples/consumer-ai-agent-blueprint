# Conference calls

Every call, inbound or outbound, runs inside a **conference**. The AI joins as a second participant.

- **Why:** the customer's leg stays free for later orchestration (bridging the user in, transfers, supervisors) without dropping the AI.
- **Code:** `src/custom-routes/conference/`

## Call flow

```
Customer ─► POST /twiml?welcomeGreeting=…              twiml.ts         customer leg (CallSid = CA_cust)
              ├─ outbound + AMD says machine → answering-machine handler (no conference)
              ├─ resolve the route (number-routing.ts) → shared-number message, or continue
              ├─ cache the call context under CA_cust
              └─ <Dial><Conference>CA_cust</Conference></Dial>
Twilio   ─► POST /conference/status   participant-join (customer)   status.ts
              └─ participants.create(to = app:AP…?conferenceName=CA_cust)   agent-participant.ts
Twilio   ─► POST /conference/agent-twiml?conferenceName=CA_cust     agent-twiml.ts   AI leg (CallSid = CA_ai)
              └─ TAC builds <Connect><ConversationRelay welcomeGreeting=…>
                     <Parameter name="conferenceName" value="CA_cust"/>
Twilio   ═► WS /ws (TAC)   setup.customParameters.conferenceName     session-context.ts
              └─ cache lookup → session.metadata.callContext
Twilio   ─► POST /conference/status   conference-end → cache evicted
```

## Key ideas

- **Conference name = the customer leg's CallSid.** Every later step looks the call up by it.
- **The AI leg has its own CallSid**, and TAC uses it as the `conversationId`. So the conference name is carried across explicitly:
  1. in the participant `to` (`app:AP…?conferenceName=…`)
  2. as a ConversationRelay `<Parameter>`
- **Only `conferenceName` appears in TwiML.** The full parameter set stays on the server, in the call context.
- **TAC still builds the ConversationRelay TwiML.** We only add per-call options on top.

## Routes

| Route | Called by | Does |
|---|---|---|
| `POST /twiml` | Twilio (the number's Voice URL, or the outbound `url`) | Routes the call, caches its context, returns conference TwiML |
| `POST /conference/status` | Twilio (conference `statusCallback`) | Adds the AI on customer join, retries on failure, evicts the cache on end |
| `POST /conference/agent-twiml` | Twilio (the TwiML App's Voice URL) | Returns ConversationRelay TwiML for the AI leg |

All three are Twilio webhooks with signature validation; see [../concepts/security.md](../concepts/security.md).

- **TAC's own `/twiml` route** is moved to `/tac/twiml` (unused) so ours can own `/twiml`.
- **Still served by TAC:** `/ws`, `/conversation-relay-callback`, `/twilio/call-events/*`.
- **The AI leg's `<Connect action>` is ours**, `/conference/agent-relay-ended`, not TAC's `/conversation-relay-callback`. TAC's replies with plain-text `OK`, which Twilio would speak when the session ends; ours forwards to TAC and replies with silent `<Hangup/>`.

## Conference settings (customer leg)

- `endConferenceOnExit: true`: the customer hanging up ends the call for everyone.
- `startConferenceOnEnter: true`, `beep: false`.
- `waitUrl: ''`: silence, because the AI joins within seconds.
- `statusCallbackEvent: start end join leave`.
- `participantLabel: customer`.

## Adding the AI participant

- **Triggered by:** `participant-join` with label `customer`.
- **Participant settings:**
  - `from`: `TWILIO_PHONE_NUMBER`
  - `to`: `app:<TWILIO_TWIML_APP_SID>?conferenceName=…`
  - `label`: `ai-agent`
  - `earlyMedia: true`, `endConferenceOnExit: true`: the AI hanging up ends the call (the `leave_call` tool switches this off first; see [agent-tools.md](agent-tools.md))
- **On failure:** when the participant create call throws, or a `participant-leave` with `participant_add_failed` arrives:
  - **Retry once** (`MAX_AGENT_ATTEMPTS = 2` in total).
  - **Then give up:** redirect the customer's leg to "Sorry, we're unable to connect you right now…" and hang up.
- The attempt count is stored in the call context, so a late duplicate failure event can't trigger more retries.

## Query parameters → ConversationRelay

- Any query parameter on `/twiml` is cached as `params`.
- **Well-known params** become `<ConversationRelay>` attributes, each validated against TAC's schema; invalid values are dropped with a warning. They're listed in `RELAY_OPTION_PARAMS`:
  - `welcomeGreeting`, `welcomeGreetingInterruptible`
  - `language`, `ttsLanguage`, `transcriptionLanguage`
  - `voice`, `ttsProvider`, `transcriptionProvider`, `speechModel`
  - `interruptible`, `hints`
- **Reserved:**
  - `conferenceName`: dropped if supplied.
  - `selectionId`: passed through, but validated before use; see [../caller-id/routing.md](../caller-id/routing.md).
- **Everything else** passes through untouched to `callContext.params`.
- **Blank values** are skipped, **except `welcomeGreeting`**: `welcomeGreeting=` (empty) overrides TAC's default greeting with silence, so the AI waits for the other side to speak.
- **Stored greetings:** if a call has no `welcomeGreeting` param, `/twiml` uses the one stored for it: the selection's outbound greeting, or the lease's or dedicated number's inbound greeting. See [../caller-id/selection.md](../caller-id/selection.md#welcome-greetings).
- **Code:** `conference/.utils/call-params.ts`

## Answering machines (outbound only)

- Synchronous AMD: Twilio holds `/twiml` until it knows who answered.
- `machine_start`, `machine_end_*` and `fax` → the answering-machine handler, with no conference.
- `human`, `unknown` and AMD off → normal conference.
- **Default handler:** silent hangup. Replace it with `setAnsweringMachineHandler()`; see [../concepts/extending.md](../concepts/extending.md).

## Inbound numbers

- **Main number (`TWILIO_PHONE_NUMBER`):** default agent, no customer binding.
- **Pool and dedicated numbers:** routed by `number-routing.ts`; see [../caller-id/routing.md](../caller-id/routing.md).
