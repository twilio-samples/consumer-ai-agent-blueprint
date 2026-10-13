# consumer-ai-agent-blueprint

A [Twilio Agent Connect](https://github.com/twilio/twilio-agent-connect-typescript) (TAC 2.4.0, TypeScript) blueprint. The caller is placed in a **conference** and the AI agent (ConversationRelay) joins it as a second participant through a TwiML App. Query parameters on the inbound `/twiml` webhook are cached per call and passed to the ConversationRelay session.

## Call flow

```
Caller ─► POST /twiml?welcomeGreeting=Hi&campaign=spring        caller leg (CallSid = CA_caller)
            ├─ cache params under CA_caller
            └─ <Dial><Conference>CA_caller</Conference></Dial>
Twilio ─► POST /conference/status  participant-join (label=customer)
            └─ participants.create(to = app:AP…?conferenceName=CA_caller)
Twilio ─► POST /conference/agent-twiml?conferenceName=CA_caller  AI leg (CallSid = CA_agent)
            └─ TAC <Connect><ConversationRelay welcomeGreeting="Hi">
                     <Parameter name="conferenceName" value="CA_caller"/>
Twilio ═► WS /ws (TAC)  setup.customParameters.conferenceName
            └─ cache lookup → session.metadata.callContext
Twilio ─► POST /conference/status  conference-end → cache evicted
```

The AI leg has its own CallSid, and in relay-only mode TAC uses that as the `conversationId`. The original CallSid (the conference name) is therefore carried explicitly: in the participant `to` URL first, then as a ConversationRelay `<Parameter>`. Only that routing key appears in TwiML. The full parameter set stays server-side.

## Layout

```
src/
  index.ts                         wiring: logger → TAC → Fastify → signature hook → custom routes → agent
  config.ts                        app env loading
  logger/index.ts                  pino logger (pino-pretty in dev, JSON in prod, PII-scrubbed), shared by Fastify + TAC
  cache/
    ttl-store.ts                   generic KeyValueStore<T> + InMemoryTtlStore (swap for Redis to scale out)
    call-context-cache.ts          CallContext keyed by original CallSid / conference name
  custom-routes/
    index.ts                       route module registry
    types.ts                       CustomRouteModule / RouteContext contract
    twilio-signature.ts            signature preHandler (query-string safe)
    conference/
      index.ts                     /twiml, /conference/status, /conference/agent-twiml
      paths.ts                     route paths (shared with scripts)
      call-params.ts               which query params mean what (welcomeGreeting, language, …)
      session-context.ts           attaches CallContext to TAC sessions; getCallContext(session)
  scripts/
    provision-twiml-app.ts         idempotent TwiML App create/update
```

## Setup

```bash
npm install
cp .env.example .env               # fill in credentials + TWILIO_VOICE_PUBLIC_DOMAIN
ngrok http 8000                    # or any HTTPS tunnel; put its host in TWILIO_VOICE_PUBLIC_DOMAIN
npm run provision -- --configure-number   # creates the TwiML App, sets the number's Voice URL to /twiml
# add the printed TWILIO_TWIML_APP_SID to .env
npm run dev
```

To pass parameters, set the phone number's Voice URL to e.g. `https://<domain>/twiml?welcomeGreeting=Hello%20from%20Owl%20Loans&campaign=spring`.

## Using call params in the agent

```ts
import { getCallContext } from './custom-routes/conference/session-context.js';

tac.onMessageReady(async ({ message, session }) => {
  const ctx = await getCallContext(session);
  ctx?.params.campaign;           // any /twiml query param
  ctx?.conferenceSid;             // CF… for later orchestration (transfer, hold)
  ctx?.agentCallSid;              // the AI leg's CallSid
});
```

### Adding a well-known param

Params listed in `RELAY_OPTION_PARAMS` ([call-params.ts](src/custom-routes/conference/call-params.ts)) are mapped onto `<ConversationRelay>` attributes and validated against TAC's schema. Currently these are `welcomeGreeting`, `language`, `voice`, `ttsProvider` and `transcriptionProvider`, among others. Every other param passes through untouched. `conferenceName` is reserved.

## Signature validation

Twilio signs `fullUrl + sorted POST params`, and `fullUrl` includes the query string. The validator rebuilds the URL as `https://${TWILIO_VOICE_PUBLIC_DOMAIN}${request.url}`, using the raw request target so the encoding is preserved, and passes only the POST body as params. Any custom route with `config: { twilioWebhook: true }` gets this check automatically. TAC's own routes (`/ws`, `/conversation-relay-callback`, call events) validate themselves.

## Adding routes

Create `src/custom-routes/<feature>/index.ts` exporting a `CustomRouteModule`, then add it to `src/custom-routes/index.ts`.

## Notes / limits

- The in-memory cache is single-process. With more than one instance, implement `KeyValueStore<CallContext>` over a shared store and call `setCallContextStore()`.
- `session-context.ts` owns VoiceChannel's `setup`, `webSocketConnected` and `webSocketDisconnected` callbacks. TAC allows only one callback per event, so use its `onAttached` hook to react to them.
- TAC's default TwiML route is moved to `/tac/twiml` (unused) so the conference route can own `/twiml`.
