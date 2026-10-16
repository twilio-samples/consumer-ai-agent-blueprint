# Agent tools

The tools the AI agent can call during a call. They're built for an LLM to decide when to use; the blueprint has no LLM, so the demo calls some of them itself (see [Demo triggers](#demo-triggers)).

| Tool | Does | Code |
|---|---|---|
| `bridge_primary_user` | Dials the person the agent acts for into the call | `functions/bridge-primary-user/` ([bridge.md](../caller-id/bridge.md)) |
| `end_call` | Says a farewell and hangs up; **the call ends for everyone** | `functions/end-call/` |
| `leave_call` | Says a farewell and drops off; **the others keep talking** | `functions/leave-call/` |

## Giving them to an LLM

```ts
import { createAgentTools } from './agent/tools.js';

const tools = createAgentTools({ twilioClient, voiceChannel, config });
openai.chat.completions.create({ tools: Object.values(tools).map((t) => t.toOpenAIFormat()), … });
// or t.toAnthropicFormat() / t.toRealtimeFormat()
```

- **Input:** each tool takes only `conferenceName` (from `getCallContext(session).conferenceName`). `end_call` and `leave_call` also take an optional `farewell`.
- **Everything else is looked up on the server**, so a tool can never act on another call.
- **Testing without an LLM:** each tool also has an API-key-protected route that runs the same code:

```bash
curl -X POST https://<domain>/functions/end-call   -H "Authorization: Bearer $FUNCTIONS_API_KEY" \
  -H 'content-type: application/json' -d '{"conferenceName":"CA…","farewell":"Thanks, goodbye."}'
curl -X POST https://<domain>/functions/leave-call -H "Authorization: Bearer $FUNCTIONS_API_KEY" \
  -H 'content-type: application/json' -d '{"conferenceName":"CA…"}'
```

`conferenceName` is the business leg's CallSid; the dashboard's Audit → Active calls shows it.

## Who ends the call

Every leg joins with `endConferenceOnExit: true`: the business (`customer`), the AI (`ai-agent`) and a bridged consumer (`primary-user`). Whoever hangs up, the call ends for everyone. `leave_call` is the one exception: it switches the AI's own flag off first.

## How the AI leaves: a graceful ConversationRelay `end`

Neither tool hangs up the AI leg through the REST API. Both end its ConversationRelay session (`functions/.utils/end-session.ts`):

1. Set `session.pendingHandoffData = { type: 'end', handoffData: '{"reason":…,"conferenceName":…}' }`.
2. Speak the farewell. TAC only sends `pendingHandoffData` from `sendResponse`, straight after the reply, so the farewell is required: it's what carries the `end`.
3. ConversationRelay finishes the session and calls the `<Connect action>` URL, `/conference/agent-relay-ended`. It passes the payload to TAC (which tidies up the session) and replies `<Response><Hangup/></Response>`, so **the AI leg hangs up silently**.
   - Why not TAC's default action URL (`/conversation-relay-callback`)? It replies with plain-text `OK`, and Twilio **speaks** a plain-text webhook response, so you'd hear "ok" before the hangup.

`handoffData` is forwarded to the action URL; nothing reads it today.

**The AI has two CallSids.** It joins as a conference participant (`agentCallSid` in the call context), and Twilio opens a separate TwiML App leg that runs ConversationRelay (`agentRelayCallSid`). Conference operations like `participants(sid).update(...)` need the participant's SID; the ConversationRelay session is found by the TwiML App leg's SID. `leave_call` reads the participant SID from Twilio's participant list (label `ai-agent`).

## `end_call`

- Ends the AI session. Because the AI leg ends the conference when it leaves, everyone is hung up.
- Default farewell: "Thank you for your time. Goodbye."
- Records `agent.ended_call`.

## `leave_call`

1. **Checks someone besides the business is on the call** (asks Twilio for the current participants). If not, it's refused with `no_one_else_on_the_call`: leaving the business alone in a silent call is never right, so use `end_call` instead.
2. **Updates the AI's own participant** to `endConferenceOnExit: false`. If Twilio refuses, the AI stays (`participant_update_failed`); leaving with the flag still on would hang up everyone.
3. **Ends the AI session.** If the farewell can't be sent, the flag is put back to `true`, so hanging up still ends the call.

- Default farewell: "I'll leave you to it. Goodbye."
- Records `agent.left_call`.

## Errors

| Reason | Status | Tool |
|---|---|---|
| `conference_not_found` | 404 | both |
| `agent_not_connected`, `agent_session_not_found` | 409 | both |
| `send_failed` | 502 | both |
| `conference_not_started`, `no_one_else_on_the_call` | 409 | `leave_call` |
| `participant_list_failed`, `participant_update_failed` | 502 | `leave_call` |

## Demo triggers

With no LLM connected, the blueprint calls two tools itself. Both are fenced as **DEMO ONLY** blocks; delete them once an LLM decides.

| Trigger | Tool | Where |
|---|---|---|
| The business asks for the customer ("can you bridge in the customer") | `bridge_primary_user` | `onMessageReady` in `src/index.ts` |
| The bridged consumer **answers** (their `primary-user` leg joins the conference) | `leave_call`, saying "Now connecting you with the original consumer, I'll leave you to it, goodbye." | `participant-join` in `conference/status.ts` |

So after a successful bridge, the AI hands over and drops off, and the business and consumer carry on. Either of them hanging up then ends the call.

- **Needs a working bridge.** That needs an approved Trust Hub Business Profile; see [twilio-approvals.md](../twilio-approvals.md#voice-concurrency-required-for-bridging).
- **`end_call` has no demo trigger.** Try it with the route above.
- **Possible clipping:** if ConversationRelay ends the session before the farewell finishes playing, add a short delay before sending the `end` (in `end-session.ts`).
