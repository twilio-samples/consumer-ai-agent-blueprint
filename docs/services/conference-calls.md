# Conference calls

Every call, inbound or outbound, runs inside a **conference**. The AI joins as a second participant.

- **Why:** the business leg stays free for later orchestration (bridging the user in, transfers, supervisors) without dropping the AI.
- **Code:** `src/custom-routes/conference/`

## Call flow

```
Business ─► POST /twiml?welcomeGreeting=…             twiml.ts         business leg (CallSid = CA_biz)
              ├─ outbound + AMD says machine → answering-machine handler (no conference)
              ├─ resolve the route (number-routing.ts) → shared-number message, or continue
              ├─ cache the call context under CA_biz
              └─ <Dial><Conference>CA_biz</Conference></Dial>
Twilio   ─► POST /conference/status   participant-join (customer)   status.ts
              └─ participants.create(to = app:AP…?conferenceName=CA_biz)   agent-participant.ts
Twilio   ─► POST /conference/agent-twiml?conferenceName=CA_biz      agent-twiml.ts   AI leg (CallSid = CA_ai)
              └─ TAC builds <Connect><ConversationRelay welcomeGreeting=…>
                     <Parameter name="conferenceName" value="CA_biz"/>
Twilio   ═► WS /ws (TAC)   setup.customParameters.conferenceName     session-context.ts
              └─ cache lookup → session.metadata.callContext
Twilio   ─► POST /conference/agent-relay-ended   (only if the AI ends its session) → <Hangup/>
Twilio   ─► POST /conference/status   conference-end → cache evicted
```

## Key ideas

- **Conference name = the business leg's CallSid.** Every later step looks the call up by it.
- **The AI leg has its own CallSid**, and TAC uses it as the `conversationId`. So the conference name is carried across explicitly:
  1. in the participant `to` (`app:AP…?conferenceName=…`)
  2. as a ConversationRelay `<Parameter>`
- **Only `conferenceName` appears in TwiML.** The full parameter set stays on the server, in the call context.
- **TAC still builds the ConversationRelay TwiML.** We only add per-call options on top.

## Routes

| Route | Called by | Does |
|---|---|---|
| `POST /twiml` | Twilio (the number's Voice URL, or the outbound `url`) | Routes the call, caches its context, returns conference TwiML |
| `POST /conference/status` | Twilio (conference `statusCallback`) | Adds the AI when the business joins, retries on failure, evicts the cache on end |
| `POST /conference/agent-twiml` | Twilio (the TwiML App's Voice URL) | Returns ConversationRelay TwiML for the AI leg |
| `POST /conference/agent-relay-ended` | Twilio (the AI leg's `<Connect action>`) | Hangs up the AI leg silently when its session ends ([why](agent-tools.md#how-the-ai-leaves-a-graceful-conversationrelay-end)) |

All of these are Twilio webhooks with signature validation; see [../concepts/security.md](../concepts/security.md).

- **TAC's own `/twiml` route** is moved to `/tac/twiml` (unused) so ours can own `/twiml`.
- **Still served by TAC:** `/ws`, `/conversation-relay-callback`, `/twilio/call-events/*`.

## Who ends the call

Every leg joins with `endConferenceOnExit: true`: the business (label `customer`), the AI (`ai-agent`) and a bridged user (`primary-user`). Whoever hangs up, the call ends for everyone. The one exception is the [`leave_call`](agent-tools.md#leave_call) tool, which switches the AI's own flag off before it drops off.

## Conference settings (business leg)

- `endConferenceOnExit: true`, `startConferenceOnEnter: true`, `beep: false`.
- `waitUrl: ''`: silence, because the AI joins within seconds.
- `statusCallbackEvent: start end join leave`.
- `participantLabel: customer`.

## Adding the AI participant

- **Triggered by:** `participant-join` with label `customer`.
- **Participant settings:**
  - `from`: `TWILIO_PHONE_NUMBER`
  - `to`: `app:<TWILIO_TWIML_APP_SID>?conferenceName=…`
  - `label`: `ai-agent`
  - `earlyMedia: true`, `endConferenceOnExit: true`
- **On failure:** when the participant create call throws, or a `participant-leave` with `participant_add_failed` arrives:
  - **Retry once** (`MAX_AGENT_ATTEMPTS = 2` in total).
  - **Then give up:** redirect the business leg to "Sorry, we're unable to connect you right now…" and hang up.
- **Each failure is handled once,** keyed by the failed AI leg's CallSid: a duplicate webhook, or a late failure for an older leg after the retry started, is ignored. So there's never a double retry or an early apology.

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
- **Blank values** are skipped, **except `welcomeGreeting`**: empty means silent. With no `welcomeGreeting` param, `/twiml` uses the greeting stored for the call. See [welcome greetings](../caller-id/selection.md#welcome-greetings).
- **Code:** `conference/.utils/call-params.ts`

## Answering machines (outbound only)

- Synchronous AMD: Twilio holds `/twiml` until it knows who answered.
- `machine_start`, `machine_end_*` and `fax` → the answering-machine handler, with no conference.
- `human`, `unknown` and AMD off → normal conference.
- **Default handler:** silent hangup. Replace it with `setAnsweringMachineHandler()`; see [../concepts/extending.md](../concepts/extending.md).

## Inbound numbers

- **Main number (`TWILIO_PHONE_NUMBER`):** default agent, no user binding.
- **Pool and dedicated numbers:** routed by `number-routing.ts`; see [../caller-id/routing.md](../caller-id/routing.md).
