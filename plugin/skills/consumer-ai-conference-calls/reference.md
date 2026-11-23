# Reference code

TypeScript with the `twilio` Node SDK, framework-neutral. `context` is a key-value store (memory or Redis) keyed by the conference name, with `get`, `set`, `update(name, fn)`, `delete`, and an **atomic** `claimOnce(name, key) -> boolean` (true only for the first caller). `PUBLIC_DOMAIN` is the host Twilio calls. Validate every Twilio webhook's signature before the handler runs.

`resolveRoute(form, selectionId)` comes from the caller-ID skill. It returns `{ kind: 'agent', userId?, scenario?, leaseId?, purpose?, storedGreeting? }` (an unbound call to your main number has no `userId`), or `{ kind: 'message', say }` for a shared-number message.

## 1. Answer webhook: put the business leg in a conference

```ts
// POST /twiml  (each number's Voice URL; also the url for outbound calls.create)
async function answer(form: Record<string, string>, query: Record<string, string>) {
  const callSid = form.CallSid;                                   // = the conference name
  const direction = form.Direction?.startsWith('outbound') ? 'outbound' : 'inbound';

  if (direction === 'outbound' && form.AnsweredBy && /^(machine_|fax)/.test(form.AnsweredBy)) {
    return voicemailHandler(form);                                // no conference; hang up silently by default
  }
  const route = resolveRoute(form, query.selectionId);           // who the call is for (see the caller-ID skill)
  if (route.kind === 'message') return `<Response><Say>${route.say}</Say><Hangup/></Response>`;

  const { conferenceName: _c, selectionId: _s, ...params } = query;   // reserved params
  await context.set(callSid, {
    conferenceName: callSid, direction, userId: route.userId, scenario: route.scenario, leaseId: route.leaseId,
    selectionId: query.selectionId, purpose: route.purpose,
    businessNumber: direction === 'inbound' ? form.From : form.To,  // the other party
    ourNumber: direction === 'inbound' ? form.To : form.From,       // our number on this call
    greeting: 'welcomeGreeting' in query ? query.welcomeGreeting : route.storedGreeting,   // '' (silence) must survive
    params, agentAttempts: 0, agentLegs: {}, createdAt: new Date().toISOString(),
  }, { ttlSeconds: 4 * 3600 });

  const vr = new twilio.twiml.VoiceResponse();
  vr.dial().conference({
    endConferenceOnExit: true, startConferenceOnEnter: true, beep: 'false', waitUrl: '',
    statusCallback: `https://${PUBLIC_DOMAIN}/conference/status`, statusCallbackMethod: 'POST',
    statusCallbackEvent: ['start', 'end', 'join', 'leave'], participantLabel: 'customer',
  }, callSid);
  return vr.toString();
}
```

## 2. Conference status: add the AI, retry once, clean up

```ts
const MAX_AGENT_ATTEMPTS = 2;

// POST /conference/status
async function conferenceStatus(form: Record<string, string>) {
  const name = form.FriendlyName;                                 // the conference name (business CallSid)
  switch (form.StatusCallbackEvent) {
    case 'conference-start':
      await context.update(name, (c) => ({ ...c, conferenceSid: form.ConferenceSid }));
      break;
    case 'participant-join':
      if (form.ParticipantLabel === 'customer') await addAgent(name, form.ConferenceSid);
      // The bridged user answered: hand over (an LLM may decide instead; without one, do it here).
      if (form.ParticipantLabel === 'primary-user') await leaveCall({ conferenceName: name, farewell: "Now connecting you with them, I'll leave you to it, goodbye." });
      break;
    case 'participant-leave':
      if (form.ReasonParticipantLeft !== 'participant_add_failed') break;
      if (form.ParticipantLabel === 'ai-agent') await agentFailed(name, form.ConferenceSid, form.CallSid);
      // No error code on this event: a pre-dial rejection (e.g. 10004) shows only as 'failed' here.
      if (form.ParticipantLabel === 'primary-user') await onBridgeLegFailed(name, form.CallSid, 'failed', undefined, 'conference');   // bridge skill
      break;
    case 'conference-end':
      await context.delete(name);
      break;
  }
}

async function addAgent(name: string, conferenceSid: string) {
  const ctx = await context.update(name, (c) => ({ ...c, conferenceSid, agentAttempts: c.agentAttempts + 1 }));
  if (!ctx) return;                                                // context gone: don't add an AI with no context
  try {
    const p = await twilio.conferences(conferenceSid).participants.create({
      from: OUR_NUMBER,
      to: `app:${TWIML_APP_SID}?${new URLSearchParams({ conferenceName: name })}`,
      label: 'ai-agent', beep: 'false', earlyMedia: true, endConferenceOnExit: true,
    });
    await context.update(name, (c) => ({ ...c, agentCallSid: p.callSid,          // the PARTICIPANT leg
                                          agentLegs: { ...c.agentLegs, [p.callSid]: ctx.agentAttempts } }));
  } catch {
    await agentFailed(name, conferenceSid, `create-attempt-${ctx.agentAttempts}`);
  }
}

/** Handle each failed AI leg once; ignore stale failures; retry once; apologise once. */
async function agentFailed(name: string, conferenceSid: string, failedLeg: string) {
  if (!(await context.claimOnce(name, `agentFailure:${failedLeg}`))) return;   // atomic: duplicate webhooks stop here
  const ctx = await context.get(name);
  if (!ctx) return;
  const attempt = ctx.agentLegs?.[failedLeg] ?? ctx.agentAttempts;     // a create() failure is the latest attempt
  if (attempt < ctx.agentAttempts) return;                            // stale: a newer attempt is already under way
  if (ctx.agentAttempts < MAX_AGENT_ATTEMPTS) return addAgent(name, conferenceSid);
  if (!(await context.claimOnce(name, 'apologised'))) return;          // apologise once
  await twilio.calls(name).update({                                  // give up: apologise on the business leg
    twiml: `<Response><Say>Sorry, we're unable to connect you right now. Please try your call again later.</Say><Hangup/></Response>`,
  });
}
```

## 3. The AI leg: ConversationRelay TwiML

```ts
// POST /conference/agent-twiml?conferenceName=…  (the TwiML App's Voice URL)
async function agentTwiml(form: Record<string, string>, query: Record<string, string>) {
  const name = query.conferenceName;
  const ctx = name && (await context.update(name, (c) => ({ ...c, agentRelayCallSid: form.CallSid })));   // the TwiML App leg
  if (!ctx) return '<Response><Hangup/></Response>';              // no context: don't start an AI with nothing to go on
  const vr = new twilio.twiml.VoiceResponse();
  const connect = vr.connect({ action: `https://${PUBLIC_DOMAIN}/conference/agent-relay-ended` });
  const relay = connect.conversationRelay({
    url: `wss://${PUBLIC_DOMAIN}/ws`,
    // Omit for the default; '' for silence; text otherwise.
    ...(ctx?.greeting !== undefined && { welcomeGreeting: ctx.greeting }),
  });
  relay.parameter({ name: 'conferenceName', value: name });       // only the ID crosses over
  return vr.toString();
}

// WebSocket: { type: 'setup', callSid, customParameters: { conferenceName } }
//   -> const ctx = await context.get(msg.customParameters.conferenceName); attach it to the session
//   -> sessionsByCallSid.set(msg.callSid, ws); on ws 'close': sessionsByCallSid.delete(msg.callSid)
//   Tell the LLM the conference name (system prompt / tool context) so it can pass it to tools.

// POST /conference/agent-relay-ended  (the <Connect action>)
function agentRelayEnded(form: Record<string, string>) {
  // form.HandoffData carries the JSON you sent with `end`. (With TAC: forward it to TAC's own handler first.)
  return '<Response><Hangup/></Response>';                        // TwiML, never plain text: Twilio speaks text
}
```

## 4. Agent tools

```ts
/** End the AI's ConversationRelay session: farewell, then `end`. Raw protocol shown; TAC version below. */
async function endAgentSession(name: string, farewell: string, reason: 'end_call' | 'leave_call') {
  const ctx = await context.get(name);
  if (!ctx) return { ok: false, status: 404, reason: 'conference_not_found' };
  if (!ctx.agentRelayCallSid) return { ok: false, status: 409, reason: 'agent_not_connected' };
  const ws = sessionsByCallSid.get(ctx.agentRelayCallSid);         // your map of live ConversationRelay sockets
  if (!ws) return { ok: false, status: 409, reason: 'agent_session_not_found' };
  try {
    ws.send(JSON.stringify({ type: 'text', token: farewell, last: true }));
    ws.send(JSON.stringify({ type: 'end', handoffData: JSON.stringify({ reason, conferenceName: name }) }));
  } catch {
    return { ok: false, status: 502, reason: 'send_failed' };
  }
  return { ok: true };
}
// With TAC:
//   const session = voiceChannel.getConversationSessionByCallSid(ctx.agentRelayCallSid);
//   session.pendingHandoffData = { type: 'end', handoffData: JSON.stringify({ reason, conferenceName: name }) };
//   await voiceChannel.sendResponse(session.conversationId, farewell);   // `end` goes out right after this reply

async function endCall({ conferenceName, farewell = 'Thank you for your time. Goodbye.' }) {
  return endAgentSession(conferenceName, farewell, 'end_call');    // the AI's endConferenceOnExit ends it for all
}

async function leaveCall({ conferenceName, farewell = "I'll leave you to it. Goodbye." }) {
  const ctx = await context.get(conferenceName);
  if (!ctx) return { ok: false, status: 404, reason: 'conference_not_found' };
  if (!ctx.conferenceSid) return { ok: false, status: 409, reason: 'conference_not_started' };
  if (!ctx.agentRelayCallSid) return { ok: false, status: 409, reason: 'agent_not_connected' };   // check BEFORE touching the flag
  let participants;
  try { participants = await twilio.conferences(ctx.conferenceSid).participants.list({ limit: 20 }); }
  catch { return { ok: false, status: 502, reason: 'participant_list_failed' }; }
  const ai = participants.find((p) => p.label === 'ai-agent') ?? (ctx.agentCallSid && { callSid: ctx.agentCallSid });
  if (!ai) return { ok: false, status: 409, reason: 'agent_not_in_conference' };
  const others = participants.filter((p) => p.label !== 'ai-agent' && p.label !== 'customer');
  if (!others.length) return { ok: false, status: 409, reason: 'no_one_else_on_the_call' };   // use end_call instead
  try {
    await twilio.conferences(ctx.conferenceSid).participants(ai.callSid).update({ endConferenceOnExit: false });
  } catch {
    return { ok: false, status: 502, reason: 'participant_update_failed' };                   // stay on the call
  }
  const ended = await endAgentSession(conferenceName, farewell, 'leave_call');
  if (!ended.ok) {                                                 // still here: hanging up must end the call again
    await twilio.conferences(ctx.conferenceSid).participants(ai.callSid).update({ endConferenceOnExit: true }).catch(() => {});
  }
  return ended;
}

// LLM tool definitions take only conferenceName (+ optional farewell):
const tools = [
  { name: 'end_call', description: 'Say goodbye and hang up; the call ends for everyone.',
    parameters: { type: 'object', properties: { conferenceName: { type: 'string' }, farewell: { type: 'string' } }, required: ['conferenceName'] } },
  { name: 'leave_call', description: 'Say goodbye and drop off; the others stay connected. Only when someone besides the business is on the call.',
    parameters: { type: 'object', properties: { conferenceName: { type: 'string' }, farewell: { type: 'string' } }, required: ['conferenceName'] } },
];
```

## 5. Outbound call with AMD

```ts
await twilio.calls.create({
  from, to,
  url: `https://${PUBLIC_DOMAIN}/twiml?${new URLSearchParams({ selectionId, ...callOptions })}`,
  statusCallback: `https://${PUBLIC_DOMAIN}/place-call/status`,
  statusCallbackEvent: ['initiated', 'ringing', 'answered', 'completed'],
  ...(AMD_ENABLED && { machineDetection: 'Enable', machineDetectionTimeout: 30 }),   // 'DetectMessageEnd' for voicemail drops
});
```
