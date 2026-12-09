---
name: consumer-ai-bridge-user
description: Bring the person a consumer AI agent acts for into a live call with a business ("bridge in the user"), with Twilio Conference. The AI calls a tool; the server dials the user's onboarded number from the right caller ID, detects every way the leg can fail and tells the business, and the AI can then hand over and drop off. Covers the tool contract, caller ID per scenario, the two failure signals, the Trust Hub concurrency requirement (error 10004) and the hand-over. Use when an AI phone agent needs to pull its user into a call (to authorise something, answer a question, or take over).
---

# Bridge the user into a live call

Mid-call, the business asks to speak to the person the AI represents ("can I speak to them directly?"). The AI calls a tool, the user's phone rings, they join the same conference, and the AI can hand over and leave.

**Requires conference-based calls:** the AI must already be a participant in a conference that holds the business's leg (see the `consumer-ai-conference-calls` skill). A plain `<Connect><ConversationRelay>` call can't take a third party.

Reference implementation: https://github.com/twilio-samples/consumer-ai-agent-blueprint (`src/custom-routes/functions/bridge-primary-user/`).

## Requirement: an approved Trust Hub Business Profile

Until your account's **Primary Business Profile is approved in Trust Hub**, Twilio limits concurrent calls. A bridge is the **third leg** (business, AI, user), so Twilio rejects it with **10004 (call concurrency limit)**: the user is never dialled, and the business hears a busy tone. Once approved, the limit lifts with no code change. Two-leg calls (business plus AI) work without it, so **test bridging specifically**, and handle 10004 as a normal failure (below).

## The tool contract

- **Input is only `conferenceName`** (the business leg's CallSid, from the call context). **Never accept a phone number to dial:** the user is looked up server-side from the call context, and their number from the onboarding record. A prompt-injected AI then can't dial an arbitrary number.
- **Expose the same function twice:** as an LLM tool (`bridge_primary_user`), and as an authenticated HTTP route for testing and orchestration.
- **Bridge at most once per call, enforced in the function itself** (not only in whatever calls it): **claim** a `bridgeRequestedAt` flag in the call context **before** dialling, so two quick tool calls can't both dial. Clear it if the dial fails, or when the leg fails later, so the business can ask again.
- **Call-context fields used here** (named as in the `consumer-ai-conference-calls` skill): `conferenceSid`, `userId`, `scenario`, `leaseId`, `businessNumber` (the other party), `ourNumber` (our number on this call), `bridgeRequestedAt`.

## What it does

1. Load the call context by `conferenceName`. Refuse if there's none (`conference_not_found`), the conference hasn't started (`conference_not_started`), or the call isn't bound to a user (`call_not_bound_to_user`; e.g. a call to your main number).
2. Look up the user's onboarded number. Refuse if it's missing (`user_not_onboarded`), or equals the business's number (`invalid_primary_user_number`).
3. **Claim the once-per-call flag** (atomically: see the conference skill's `claimOnce`). A loser stops here, before any side effect.
4. Choose the caller ID for the scenario (below); it can have side effects (a one-way pick records a use). Refuse if it equals the user's number. **Release the flag on any refusal from here on.**
5. `conferences(CF).participants.create({ from: callerId, to: userPhone, label: 'primary-user', beep: 'onEnter', earlyMedia: true, endConferenceOnExit: true, statusCallback: …/bridge/status?conferenceName=…, statusCallbackEvent: ['answered', 'completed'] })`.
6. Record a `bridge.requested` event with the **bridge leg's own** CallSid and from/to (a traceback may arrive about that leg), and update the lease's "last used" time for scenario 2. If `participants.create` throws, record `bridge.failed` (`participant_create_failed`) and release the flag.
7. **Return a result the LLM turns into a holding line** ("Of course, I'm calling them now…"). Don't also send a fixed line from the server, or it's said twice. Send one yourself only when no LLM is involved.

## Caller ID per scenario: what the user's phone shows

| Scenario | Bridge caller ID | Why |
|---|---|---|
| 1 · Own number (on behalf of) | A **one-way pool number** (least recently used) | The call already uses the user's own number, and you can't call someone from their own number |
| 2 · Leased (two-way with proxy) | **The leased number** (the lease must still be active) | It should carry your brand (CNAM), so the user recognises it |
| 3 · Shared one-way | **The one-way number this call is using** | Already on this call |
| 4 · Dedicated | **The user's dedicated number** | Their own agent number |

**Never the user's own number.**

## When the user can't be reached: two signals

`participants.create` succeeding only means Twilio accepted the request; the leg can still fail seconds later. Watch **both**:

| Signal | Catches |
|---|---|
| The leg's own **status callback** (`CallStatus` = `busy`, `no-answer`, `failed`, `canceled`) | Failures after dialling |
| The **conference status callback**: `participant-leave`, label `primary-user`, `ReasonParticipantLeft = participant_add_failed` | Rejections **before** dialling, e.g. **10004**. The leg's own callback **never fires** for these |

On a failure: **always** record `bridge.failed` (with the status, the error code if the signal has one, and which signal fired; the conference event has no error code, so a 10004 rejection appears only as `failed` from the `conference` signal). Then, **if the AI is still connected** (it has a live ConversationRelay socket), clear the once-per-call flag and have the AI tell the business in the live call (send the text into its ConversationRelay session: "I'm sorry, their line is busy. Can I take a message?"). If the call has already ended, there's no one to tell. **De-duplicate by the leg's CallSid** (the conference event carries the failed leg's `CallSid`), since both signals can arrive for one failure.

The conference event arrives on the **same conference status callback** that adds the AI. Route `participant-leave` with label `primary-user` and `participant_add_failed` from there to this handler.

## Hand over: the AI drops off when the user answers

When the `primary-user` participant **joins** (conference `participant-join` with that label), the AI can leave so the business and user talk directly. Use a `leave_call` tool:

1. switch the AI participant's `endConferenceOnExit` to `false`;
2. end its ConversationRelay session with a farewell and an `end` message ("Now connecting you with them, I'll leave you to it, goodbye.").

The user and the business both still have `endConferenceOnExit: true`, so either hanging up ends the call. Details are in the conference skill. Without an LLM, you can trigger this automatically on the join event; with an LLM, let it decide.

## Code

```ts
async function bridgePrimaryUser({ conferenceName }: { conferenceName: string }) {
  const ctx = await callContext.get(conferenceName);
  if (!ctx) return fail(404, 'conference_not_found');
  if (!ctx.conferenceSid) return fail(409, 'conference_not_started');
  if (!ctx.userId) return fail(409, 'call_not_bound_to_user');

  const user = getOnboardedUser(ctx.userId);                       // server-side; never from the input
  if (!user) return fail(409, 'user_not_onboarded');
  if (user.phoneNumber === ctx.businessNumber) return fail(409, 'invalid_primary_user_number');

  // Claim the flag atomically, BEFORE any side effect, so concurrent calls can't both dial (or both record a pool use).
  if (!(await callContext.claimOnce(conferenceName, 'bridgeRequestedAt'))) return fail(409, 'bridge_already_requested');
  const releaseFlag = () => callContext.update(conferenceName, (c) => ({ ...c, bridgeRequestedAt: undefined }));
  const choice = bridgeCallerId(ctx);                              // table above (may record a one-way use)
  if (!choice.ok) { await releaseFlag(); return choice; }
  if (user.phoneNumber === choice.callerId) { await releaseFlag(); return fail(409, 'invalid_primary_user_number'); }
  try {
    const p = await twilio.conferences(ctx.conferenceSid).participants.create({
      from: choice.callerId, to: user.phoneNumber, label: 'primary-user',
      beep: 'onEnter', earlyMedia: true, endConferenceOnExit: true,
      statusCallback: `https://${PUBLIC_DOMAIN}/bridge/status?conferenceName=${encodeURIComponent(conferenceName)}`,
      statusCallbackMethod: 'POST', statusCallbackEvent: ['answered', 'completed'],
    });
    recordEvent({ type: 'bridge.requested', conferenceName, callSid: p.callSid, from: choice.callerId, to: user.phoneNumber });
    return { ok: true, callSid: p.callSid, message: 'Dialling them now; tell the business to hold.' };
  } catch {
    recordEvent({ type: 'bridge.failed', conferenceName, data: { status: 'participant_create_failed', source: 'create' } });
    await releaseFlag();                                           // allow another try
    return fail(502, 'participant_create_failed');
  }
}

function bridgeCallerId(ctx) {
  switch (ctx.scenario) {
    case 'business-with-proxy': { const l = getLease(ctx.leaseId); return l?.status === 'active' ? { ok: true, callerId: l.poolNumber } : fail(409, 'lease_not_active'); }
    case 'business-one-way':    return isOneWayPoolNumber(ctx.ourNumber) ? { ok: true, callerId: ctx.ourNumber } : fail(409, 'one_way_number_unknown');
    case 'unique':              { const d = getDedicated(ctx.userId); return d ? { ok: true, callerId: d.phoneNumber } : fail(409, 'dedicated_number_not_assigned'); }
    case 'on-behalf-of':        { const n = pickOneWayLeastRecentlyUsed(); return n ? { ok: true, callerId: n } : fail(503, 'one_way_pool_empty'); }
    default:                    return fail(409, 'call_has_no_caller_id_scenario');
  }
}

const FAILURE_MESSAGES = {
  busy: "I'm sorry, their line is busy right now. Can I help with anything else, or take a message for them?",
  'no-answer': "I'm sorry, they didn't pick up. Can I help with anything else, or take a message for them?",
};
// Called from BOTH the leg's status callback and the conference participant_add_failed event.
async function onBridgeLegFailed(conferenceName: string, legCallSid: string, status: string, errorCode?: string, source = 'leg') {
  if (!(await callContext.claimOnce(conferenceName, `bridgeFailure:${legCallSid}`))) return;   // de-dup in the call context
  recordEvent({ type: 'bridge.failed', conferenceName, callSid: legCallSid, data: { status, errorCode, source } });   // always
  const ctx = await callContext.get(conferenceName);
  if (!ctx || !hasLiveSession(ctx.agentRelayCallSid)) return;     // call over, or the AI left: no one to tell
  await callContext.update(conferenceName, (c) => ({ ...c, bridgeRequestedAt: undefined }));   // allow another try
  const say = FAILURE_MESSAGES[status] ?? "I'm sorry, I wasn't able to connect them just now. Can I help with anything else, or take a message for them?";
  await speakInSession(conferenceName, say);                       // ConversationRelay { type: 'text', token: say, last: true }
}
```

Tool definition for the LLM:

```ts
{ name: 'bridge_primary_user',
  description: 'Dial the person you are acting for into this call, e.g. when the business needs to speak to them directly. Takes no phone number.',
  parameters: { type: 'object', properties: { conferenceName: { type: 'string' } }, required: ['conferenceName'] } }
```
