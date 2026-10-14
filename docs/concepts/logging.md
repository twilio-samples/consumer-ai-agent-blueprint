# Logging

One pino logger is shared by Fastify, TAC and every module.

- Code: `src/logger/index.ts`

## Output

| Environment | Format |
|---|---|
| Development (default) | pino-pretty: coloured, `[module] message` |
| `NODE_ENV=production` | JSON lines |
| `LOG_PRETTY=true\|false` | Overrides either |

- **Level:** `LOG_LEVEL`, then `TWILIO_LOG_LEVEL`, then `info`.

## Usage

```ts
import { createChildLogger } from '../logger/index.js';
const log = createChildLogger('my-module');
log.info({ callSid }, 'Something happened');
```

- **Module name:** the `module` binding shows as a `[my-module]` prefix in pretty mode, and as a field in JSON.
- **Fastify** gets the logger through `loggerInstance`.
- **TAC** gets it through `TAC.create({ logger })`.

## Personal data protection

- **Masking:** every log call runs through TAC's `scrubObject`.
  - phone numbers become `+1***1234` and emails `a***@b.com`
  - SIDs stay readable
- **Redacted to `[REDACTED]`:**
  - `authToken`, `apiSecret`
  - `req.headers.authorization`, `x-twilio-signature`
  - `identity`, `*.nationalId`, `*.dateOfBirth`, `*.addressLine1`, `*.addressLine2`

## What's logged

- **Every step of a call:** the routing decision, cache set/hit/miss, AI participant attempts, the WebSocket setup, conference events.
- **Every onboarding check result**, and every caller-ID grant, denial and release.
- **Warnings:**
  - signature or API-key rejections
  - calls that didn't connect
  - mismatched `selectionId`s
  - unmatched lease callbacks
