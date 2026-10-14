# Bridge the primary user (scenario 2)

Brings the customer (the "primary user") into a live business call, e.g. when the business needs them to authorise something or prove who they are.

- Code: `src/custom-routes/functions/bridge-primary-user/`
  - `.utils/bridge.ts`: the logic
  - `index.ts`: the HTTP route and the TAC tool

## Two entry points, one implementation

| Entry point | Use |
|---|---|
| `POST /functions/bridge-primary-user { "conferenceName": "CA…" }` | Testing / external orchestration. API key required. |
| `createBridgePrimaryUserTool(twilioClient)` | A TAC `defineTool` tool named `bridge_primary_user`, ready to register with an LLM |

```ts
const tools = [createBridgePrimaryUserTool(twilioClient)];
openai.chat.completions.create({ tools: tools.map((t) => t.toOpenAIFormat()), … });
```

- The agent finds `conferenceName` in its call context (`getCallContext(session).conferenceName`).

## What it does

1. Load the call context by `conferenceName`.
2. Look up who to dial, from the server only. **Input never supplies a phone number:**
   - the customer comes from `externalCustomerId` in the call context
   - their number comes from `onboarding_users.phone_number`
   - the caller ID comes from the lease's pool number
3. `participants.create` with:
   - `from`: leased number
   - `to`: the customer
   - `label`: `primary-user`
   - `beep: onEnter`, `endConferenceOnExit: false`
4. Mark the lease touched (`context.lastBridgeAt`).

## Refusals

| Reason | Status |
|---|---|
| `conference_not_found` | 404 |
| `conference_not_started` | 409 |
| `call_not_bound_to_customer` | 409 |
| `bridge_requires_business_with_proxy` | 409 |
| `lease_not_active` | 409 |
| `customer_not_onboarded` | 409 |
| `invalid_primary_user_number` (it's the business or the pool number) | 409 |
| `participant_create_failed` | 502 |

## Why the leased number is the caller ID

- **Never the customer's own number:** you can't call someone from their own number.
- **Leased numbers are expected to carry the AI company's branding** (CNAM, the caller name shown on screen).
