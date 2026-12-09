---
name: consumer-ai-conference-calls
description: Run every call of a consumer AI voice agent inside a Twilio Conference, with the AI joining as a participant over ConversationRelay, so a human (the user, a supervisor) can be added later without dropping the AI. Covers the answer webhook, adding the AI leg through a TwiML App, carrying per-call context across call legs, endConferenceOnExit, retries, answering-machine detection, welcome greetings (including silence), and AI agent tools that end the call or leave it gracefully. Use when building inbound or outbound AI voice calls with ConversationRelay (or Twilio Agent Connect) that may need a third party.
---

# Conference-based AI calls

Put **every** call, inbound or outbound, in a conference, and bring the AI in as a **participant**. The business's leg stays put while you add or remove others: bridge in the user, hand over to a human, add a supervisor. A plain `<Connect><ConversationRelay>` on the business's leg can't do that.

Reference implementation (TypeScript, Twilio Agent Connect "TAC", which wraps ConversationRelay): https://github.com/twilio-samples/consumer-ai-agent-blueprint (`src/custom-routes/conference/`, `src/custom-routes/functions/`). Code for each step: [reference.md](reference.md).

## The call, leg by leg

```
1. Business leg  -> POST /twiml (the number's Voice URL, or the url on calls.create)
     outbound + AMD says machine -> voicemail handler, NO conference
     resolve who the call is for (number dialled, or ?selectionId=) -> store the call context, keyed by THIS CallSid
     <Dial><Conference statusCallback=/conference/status …>{CallSid}</Conference></Dial>      label "customer"
2. Twilio        -> POST /conference/status   participant-join, label customer
     participants.create(to = "app:<TwiML App SID>?conferenceName={CallSid}", label "ai-agent")
3. AI leg        -> POST /conference/agent-twiml?conferenceName=…   (the TwiML App's Voice URL)
     <Connect action=/conference/agent-relay-ended><ConversationRelay url=wss://… welcomeGreeting=…>
       <Parameter name="conferenceName" value="{CallSid}"/>
4. ConversationRelay -> your WebSocket: setup.customParameters.conferenceName -> load the call context
5. Twilio        -> POST /conference/status   conference-end -> delete the call context
```

**Name the conference after the business leg's CallSid.** Every later step finds the call by that one ID.

## Carry the context across legs

- **What the AI needs** (who it acts for, the scenario, the purpose, the greeting) is known on the **business leg**. But the AI runs on **another leg with another CallSid**, and ConversationRelay sessions are keyed by that one.
- **So pass only the conference name across.** Put it in the participant `to` (`app:AP…?conferenceName=…`), forward it as a ConversationRelay `<Parameter>`, and read it from the WebSocket `setup` message's `customParameters`. Look up everything else **server-side**, from a store keyed by the conference name. **Only an ID goes in TwiML.**
- **What the context holds** (other skills read these names): `conferenceName`, `direction`, `userId`, `scenario`, `leaseId`, `selectionId`, `purpose`, `greeting`, `businessNumber` (the other party: `From` inbound, `To` outbound), `ourNumber` (our number on the call: `To` inbound, `From` outbound), `conferenceSid`, `agentCallSid`, `agentRelayCallSid`, `agentAttempts`, `bridgeRequestedAt`, and the per-call `params`.
- **Expire the context** on `conference-end`, plus a TTL safety net (e.g. 4 hours, swept every 5 minutes). Answering-machine and shared-number-message calls never create a conference: don't create a context for them (or delete it at once if you made one earlier).
- **Missed endings:** if your server was down when `conference-end` arrived, the call looks active forever. On startup, check calls you still think are live against Twilio (`calls(sid).fetch()`), and close the finished ones. That needs a **durable** record of live calls (e.g. your events table: `call.received` with no `conference.ended`), not just an in-memory context.
- **Is the AI still on the call?** Check for a **live ConversationRelay socket** (remove sessions from your socket map when the WebSocket closes), not just a stored `agentRelayCallSid`, which stays set after the AI leaves.
- **The LLM needs the conference name for its tools:** put it in the system prompt or the tool context from the session's call context; never ask the model to invent it.
- **For several servers,** use a shared store (Redis) rather than memory.
- **The store needs an atomic check-and-set** (`claimOnce(name, key)`: set if not already set, and report whether you won), e.g. Redis `SET NX` or a compare-and-swap. Twilio can deliver the same webhook twice at once, so "read, check, then write" lets both copies through: a double retry, a double apology, or a double bridge.

## The AI has two CallSids

| CallSid | Where you get it | Use it for |
|---|---|---|
| The AI's **conference participant** leg | `participants.create(...).callSid`, or `participants.list()` (label `ai-agent`) | Conference operations: `conferences(CF).participants(sid).update(...)` |
| The AI's **TwiML App** leg | `CallSid` on the request to your agent-twiml URL | Finding its ConversationRelay session |

Mixing them up gives **20404** on participant updates. Store both, and read the participant SID from `participants.list()` when you need it.

## Settings that matter

- **Every leg joins with `endConferenceOnExit: true`:** the business (label `customer`), the AI (`ai-agent`), and a bridged user (`primary-user`). Whoever hangs up, the call ends for everyone; no one is left alone in a silent conference. A "leave the call" tool switches **its own** flag off first (below).
- **Business leg:** `startConferenceOnEnter: true`, `beep: false`, `waitUrl: ''` (silence: the AI joins within seconds), `statusCallbackEvent: start end join leave`.
- **AI participant:** `from` = a fixed number you own (e.g. your main number; the business never sees this leg), `earlyMedia: true`, `beep: false`.
- **Trust Hub concurrency:** until an account has an approved Business Profile, Twilio caps concurrent calls. Business plus AI (two legs) works; a **third leg** (the user) is rejected with **10004**.

## Adding the AI: retry once, then apologise

- Trigger on `participant-join` with label `customer`.
- **Failures arrive two ways:** `participants.create` throws, or a `participant-leave` comes in with `ReasonParticipantLeft = participant_add_failed`. Handle both.
- **Retry once** (two attempts in total). Then redirect the business leg: `calls(businessCallSid).update({ twiml: '<Say>Sorry, we're unable to connect you right now…</Say><Hangup/>' })`.
- **Handle each failed attempt once:** count attempts in the call context, `claimOnce` each failed AI leg (CallSid), ignore failures of an older attempt, and `claimOnce` the apology. Otherwise a duplicate or late failure retries twice, or apologises while attempt 2 is still connecting.
- **Store `conferenceSid`** on `conference-start` (and on the business's join): later operations need it.
- **The same status callback carries the bridge-failure signal:** `participant-leave` with label `primary-user` and `participant_add_failed` (see the `consumer-ai-bridge-user` skill). Route it there.

## Greetings: three states

- **Omitted:** the default greeting. Plain ConversationRelay has none; TAC's default is "Hello! How can I assist you today?".
- **`""` (empty):** silence. The AI waits for the other side to speak, which suits a queue or IVR that answers first. Pass it through deliberately: most "skip blank params" code drops it.
- **Text:** spoken as written. Disclose it's an AI ("Hi, this is an AI assistant calling for …").
- **Precedence:** a per-call parameter, then a stored greeting for the call (e.g. on the caller-ID selection, or on the lease for callbacks), then the default.

## Answering machines (outbound)

- Synchronous AMD: `calls.create({ machineDetection: 'Enable' | 'DetectMessageEnd', machineDetectionTimeout })`. Twilio holds the answer webhook until it knows. The person who answers hears a few seconds of silence.
- `AnsweredBy` = `machine_start`, `machine_end_*` or `fax`: voicemail handler, no conference (hang up silently by default). `human`, `unknown`, or AMD off: the normal conference.
- For voicemail drops, use `DetectMessageEnd` and `<Say>` a message.

## Agent tools: end the call, or leave it

Give the LLM tools that take **only `conferenceName`**. Look everything else up server-side, so a tool can't act on another call.

**End the AI's session gracefully, never with a REST hangup:**

1. Send the farewell text, then a ConversationRelay **`end`** message (`{ "type": "end", "handoffData": "{\"reason\":\"leave_call\"}" }`). With TAC: set `session.pendingHandoffData = { type: 'end', handoffData }`, then `sendResponse(farewell)`; TAC only sends it straight after a reply, so the farewell is required.
2. ConversationRelay finishes and calls the `<Connect action>` URL. **Answer that with `<Response><Hangup/></Response>`.**

**Gotcha:** if the action URL returns **plain text** (TAC's own default route replies `OK`), Twilio **speaks it**, so callers hear "ok" before the hangup. Use your own action URL that returns TwiML.

| Tool | Steps | Refuse with |
|---|---|---|
| `end_call` | End the session. The AI's `endConferenceOnExit: true` ends the call for everyone | `conference_not_found`, `agent_not_connected`, `agent_session_not_found`, `send_failed` |
| `leave_call` | 0. The AI's session must be live. 1. `participants.list()`: the AI must be listed, and someone besides the business must be there, otherwise use `end_call` (never leave the business alone in silence). 2. Update the AI participant to `endConferenceOnExit: false`; if that fails, stay. 3. End the session; if the farewell can't be sent, set the flag back to `true` | `conference_not_found`, `conference_not_started`, `agent_not_connected`, `participant_list_failed`, `agent_not_in_conference`, `no_one_else_on_the_call`, `participant_update_failed`, `agent_session_not_found`, `send_failed` |

If the farewell gets clipped, add a short delay before sending `end`.

## Gotchas

- **Validate every Twilio webhook's signature over the full URL, query string included** (`?conferenceName=…`, `?selectionId=…`). The params to validate are the POST body's form fields only; don't merge the query parameters into them. Rebuild the URL from your public domain and the raw request target.
- **`conferenceName` and `selectionId` are reserved** in the answer URL: drop any copies that arrive in caller-supplied call options.
- **With TAC:** it creates the ConversationRelay session only on the caller's **first prompt**. Until the business has spoken, `end_call`, `leave_call` and spoken announcements find no session (`agent_session_not_found`). Also, `session.metadata` holds a **copy** of the call context taken at setup, so read live fields (like `bridgeRequestedAt`) from your store.
- **TAC owns `/twiml` by default.** Move its route (e.g. to `/tac/twiml`) if you want your own conference answer webhook there.
- **Keep the TwiML App's Voice URL and every number's Voice URL on your current domain.** After a tunnel or domain change, re-point them all, or calls fail silently.
- **Log each step** (routing decision, context set/hit/miss, AI attempts, WebSocket setup, conference events), each with the conference name. Most call bugs are a missing or mismatched ID across legs.
