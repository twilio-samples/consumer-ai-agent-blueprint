# Extending

## Hooks (call before `server.start()` in `src/index.ts`)

| Hook | Import from | Default | Use it to |
|---|---|---|---|
| `tac.onMessageReady(fn)` | TAC | Fixed placeholder reply + DEMO bridge-intent stand-in | Plug in your LLM; delete the DEMO block |
| `setAuthorityPolicy(fn)` | `custom-routes/caller-id/selection/index.js` | Deny if not onboarded, else allow | Enforce onboarding standards per scenario |
| `setOneWayStrategy(fn)` | `custom-routes/caller-id/selection/index.js` | Least recently used | Pick one-way numbers by reputation or area code |
| `setAnsweringMachineHandler(fn)` | `custom-routes/conference/index.js` | Silent hangup | Leave a voicemail |
| `setCallContextStore(store)` | `cache/call-context-cache.js` | In memory | Use Redis for multiple nodes |
| `createAgentTools({ twilioClient, voiceChannel, config })` | `agent/tools.js` | `bridge_primary_user` and `leave_call` invoked by DEMO blocks | Give the LLM every tool: bridge, `end_call`, `leave_call`. See [../services/agent-tools.md](../services/agent-tools.md) |

### Example: voicemail drop

```ts
import twilio from 'twilio';
import { setAnsweringMachineHandler } from './custom-routes/conference/index.js';

setAnsweringMachineHandler(async ({ context }) => {
  const vr = new twilio.twiml.VoiceResponse();
  vr.say(`Hi, this is a message about ${context.params.campaign}. Please call us back.`);
  vr.hangup();
  return vr.toString();
});
// and set OUTBOUND_AMD_MODE=DetectMessageEnd
```

## Adding a route module

1. Create `src/custom-routes/<feature>/index.ts`, exporting a `CustomRouteModule`:

```ts
export const myRoutes: CustomRouteModule = {
  name: 'my-feature',
  register(app, { tac, voiceChannel, twilioClient, config }) {
    app.post('/my-feature', { config: { requireApiKey: true } }, async (req, reply) => { /* … */ });
  },
};
```

2. Add it to the list in `src/custom-routes/index.ts`.
3. **Pick the auth:** `twilioWebhook: true` if Twilio calls the route, `requireApiKey: true` if you do. See [security.md](security.md).

## Conventions

- **One route per file**, with an `index.ts` that registers them.
- **`.utils/`** holds helpers for a feature. `common/.utils/` holds helpers shared across features.
- **Paths** live in a `paths.ts` (or a constant), so scripts can import them.
- **Logging:** `createChildLogger('<module>')` everywhere; log at each step.

## Adding things elsewhere

- **An onboarding check:** see [../onboarding/checks.md](../onboarding/checks.md#adding-a-check).
- **A ConversationRelay param:** add it to `RELAY_OPTION_PARAMS` in `conference/.utils/call-params.ts`.
- **A database table:** add a migration (see [storage.md](storage.md)) and a repository in `src/db/`.
- **Callback behaviour:** replace the `static-message` branch in `conference/twiml.ts`.
- **A lifecycle event:** add the type to `EVENT_TYPES` in `src/db/events.ts`, then call `recordEvent()` where it happens.
- **A dashboard view:** add a read route in `custom-routes/dashboard/`, a component under `app/`, and **list the new file in `ALLOWED` in `page.ts`**.
