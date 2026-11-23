---
name: diagnose-call
description: Work out what happened on a call (no AI greeting, silence, bridge failed, call dropped, odd audio) using the app's event log plus Twilio's call, webhook and alert records. Use whenever the user reports a call that didn't behave as expected.
---

# Diagnose a call

## 1. Gather the facts (read-only)

- `npm run diagnose` - the most recent call. `npm run diagnose -- CA...` for a specific one (the business leg's CallSid, which is also the conference name; the dashboard's Audit tab shows it).
- It prints: the app's events for the call, every call leg as Twilio saw it, the webhooks Twilio called and our responses, and Twilio alerts during the call.
- The server's own log is in the user's terminal; ask for the relevant lines if you need them (e.g. a stack trace around the time of the call).
- For deeper Twilio data you can query Voice Insights (`client.insights.v1.calls(sid).summary()`, `.metrics.list()`, `insights.v1.conferences(CF).conferenceParticipants.list()`) with the credentials in `.env`. All read-only.

## 2. Know the call shape

Every call is a conference named after the business leg's CallSid:

| Leg | Label | How it joins |
|---|---|---|
| Business (the far end) | `customer` | `/twiml` -> `<Dial><Conference>` |
| AI conference participant | `ai-agent` | `participants.create(to: app:AP...)` - its SID is `agentCallSid` |
| AI TwiML App leg (runs ConversationRelay) | n/a | `/conference/agent-twiml` - its SID is `agentRelayCallSid`; the ConversationRelay session is keyed by this one |
| Bridged consumer | `primary-user` | `bridge_primary_user` tool |

All three participants join with `endConferenceOnExit: true`; `leave_call` turns the AI's off before it leaves.

## 3. Known causes (check these first)

| Symptom | Likely cause | How to confirm |
|---|---|---|
| Bridge: busy tone, consumer's phone never rings | Account concurrency limit (no approved Trust Hub Business Profile) | `bridge.failed` event / alert **10004** |
| Scenario 1 selections fail with `502 validation_request_failed` during a busy period | Verified caller ID throughput limit (voice verification 20 CPS on a shared Twilio account; SMS verification 4 a minute per subaccount) | The Twilio error code in the server log; how many verifications started around then. Retry later; raise volume with the Twilio account team (`docs/twilio-approvals.md`) |
| Long silence before the outbound greeting | Synchronous AMD (`OUTBOUND_AMD_ENABLED=true`) | ~5 s gap between `in-progress` and `call.received` |
| No greeting when the business is a queue/IVR (e.g. Flex) | The number answered instantly; the greeting played into the queue | `in-progress` within ~0.5 s; Flex agent leg starts seconds later |
| Business hears nothing from the AI, agent leg tagged "silence" | The human side's mic (e.g. Flex browser audio) | Insights summary tags `silence`, audio-level warnings |
| AI says "ok" when it leaves | TAC's plain-text action URL response | Fixed: action URL is `/conference/agent-relay-ended` |
| `403 Invalid webhook signature` | `TWILIO_VOICE_PUBLIC_DOMAIN` doesn't match the host Twilio called | Run the `update-domain` skill |
| Call connects but the AI never joins | TwiML App Voice URL wrong / old domain / http | `npm run doctor` (TwiML App line); `agent.add_failed` events |
| 20404 updating a participant | Used the AI's TwiML App leg SID instead of its participant SID | See the call shape table above |
| Alerts 15003 on another host | A status callback on the number pointing at another app | Usually unrelated; mention it but don't chase it |

## 4. Report

Give the user a short timeline (UTC) of what happened, the cause with the evidence, and the fix. Don't change anything (and never place calls, buy or release numbers) without asking.
