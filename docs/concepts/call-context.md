# Call context

How per-call data gets from the first webhook to the AI's `onMessageReady`.

- Cache: `src/cache/call-context-cache.ts`
- Session binding: `src/custom-routes/conference/.utils/session-context.ts`

## The problem

- **The data starts on the business leg** (the first leg, label `customer`). It comes from `/twiml` query params, the numbers dialled and the `selectionId`.
- **The AI runs on a different call leg**, with a different CallSid.
- **TAC keys the AI session** by that AI leg's CallSid.
- So the data has to travel between legs.

## The solution

1. `/twiml` stores a `CallContext`, keyed by the **business leg's CallSid**. That CallSid is also the conference name.
2. The AI participant is added with `?conferenceName=…`. ConversationRelay gets `<Parameter name="conferenceName">`.
3. On the WebSocket `setup` message, `session-context.ts` loads the context from the cache.
4. When TAC creates the session, the context is copied to `session.metadata.callContext`.
5. On `conference-end`, the entry is deleted.

## Reading it

```ts
import { getCallContext } from './custom-routes/conference/index.js';

tac.onMessageReady(async ({ message, session }) => {
  const ctx = await getCallContext(session);   // covers the brief window before metadata is attached
});
```

## Fields

| Field | Set by | Meaning |
|---|---|---|
| `conferenceName` | `/twiml` | The business leg's CallSid |
| `params` | `/twiml` | Every query param (opaque `Record<string, string>`) |
| `direction` | `/twiml` | `inbound` \| `outbound` |
| `externalPhoneNumber` | `/twiml` | The other party: `From` inbound, `To` outbound |
| `twilioPhoneNumber` | `/twiml` | Our number on the call |
| `externalCustomerId` | number routing | Who the agent acts **for** (the end user), when known |
| `callerIdScenario` | number routing | e.g. `business-with-proxy`, `unique` |
| `purpose` | number routing | What the call is for: the selection's purpose (outbound, any scenario), or the lease's (scenario 2 callbacks) |
| `leaseId`, `isLeaseCallback` | number routing | Scenario 2 context |
| `selectionId` | number routing | Audit link for outbound calls |
| `conferenceSid` | `conference-start` | CF… |
| `agentCallSid` | AI participant create | The AI's **conference participant** CallSid. Use for `participants(sid).update(...)` |
| `agentRelayCallSid` | `/conference/agent-twiml` | The AI's **TwiML App leg**, which runs ConversationRelay. Use to find its session (`getConversationSessionByCallSid`) |
| `agentAttempts` | AI participant create | Retry counter |
| `createdAt` | `/twiml` | |

## Lifetime

- **Normally:** deleted on `conference-end`.
- **Safety net:** a 4-hour TTL, with a sweep every 5 minutes, in case `conference-end` never arrives.
- **Answering-machine and static-message calls** never create a conference, so their entry is deleted straight away, or never created.

## Scaling

- The store is in memory and single-process.
- For multiple nodes, implement `KeyValueStore<CallContext>` over Redis or similar and call `setCallContextStore()` before startup. See [storage.md](storage.md).
