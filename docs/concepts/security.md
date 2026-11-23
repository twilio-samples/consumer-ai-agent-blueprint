# Security

Two kinds of caller, two kinds of auth, both **declared per route** and attached automatically in `src/index.ts`.

| Route config | Auth | For routes called by |
|---|---|---|
| `config: { twilioWebhook: true }` | `X-Twilio-Signature` validation | Twilio |
| `config: { requireApiKey: true }` | `Authorization: Bearer <DASHBOARD_API_KEY>` | You / the AI platform / the dashboard |
| neither | none (don't do this for new routes) | n/a |

- **Wiring:** an `onRoute` hook in `src/index.ts` adds the right `preHandler` to each route before the custom routes register.
- **TAC's own routes** (`/ws`, `/conversation-relay-callback`, `/twilio/call-events/*`) validate signatures themselves.

## Twilio signatures

- Code: `src/custom-routes/common/.utils/twilio-signature.ts`
- **How Twilio signs:** `Base64(HMAC-SHA1(authToken, fullUrl + sorted POST params))`. `fullUrl` **includes the query string**.
- **To validate correctly:**
  1. Rebuild the URL Twilio called: `https://${TWILIO_VOICE_PUBLIC_DOMAIN}` + the raw `request.url`. The raw request target keeps the encoding byte for byte.
  2. Pass **only** the POST body as params. Never merge the parsed query string in.
- **Fallbacks:** without `TWILIO_VOICE_PUBLIC_DOMAIN`, the URL comes from `X-Forwarded-Proto`/`-Host`, then `Host`.
- **Port and encoding:** `twilio.validateRequest` retries with and without the port, and with legacy query-string encoding.
- **On failure:** `403 { error: "Invalid webhook signature" }`, plus a warning log.
- **Local testing only:** `DISABLE_TWILIO_SIGNATURE_VALIDATION=true`.
- **Common cause of 403s:** `TWILIO_VOICE_PUBLIC_DOMAIN` doesn't match the host Twilio actually called, e.g. a stale ngrok name.

## API key

- Code: `src/custom-routes/common/.utils/api-key-auth.ts`
- **Protected routes:**
  - `place-outbound-call`
  - `/onboarding/*`
  - `/caller-id/*` (including `PATCH /caller-id/selection/:id/greetings`)
  - `bridge-primary-user`, `end-call`, `leave-call`
  - `/provisioning/*` (buys and releases numbers, so it spends money: keep the key to operators)
  - `/dashboard/api/*`
- **The dashboard page itself** (`/dashboard`, `/dashboard/app/*`) is public but holds no data. It asks for the key and keeps it in `sessionStorage` for that tab. Its files are served from an explicit allow-list, so there's no path traversal.
- **Comparison** uses `timingSafeEqual`, so response timing doesn't leak the key.
- **Fails closed:** if `DASHBOARD_API_KEY` is unset, protected routes return `503`.
- **Generate a key:** `npm run setup` does it, or `openssl rand -hex 32`.
- **`.env`** holds the Auth Token, API secret and this key. `npm run setup` writes it (and its backups) owner-only (600); all are gitignored.

## Personal data

- **Identity inputs** (name, address, national ID, date of birth) are sent to Twilio Lookup and **never stored or logged**.
- **Stored instead:** match levels, the summary score, and the names of the fields supplied.
- **OTP codes** are never logged.
- **Logs** mask phone numbers and redact credentials and identity fields; see [logging.md](logging.md#personal-data-protection).

## Call recording and transcription

- **The app doesn't record calls or keep transcripts.** ConversationRelay turns speech into text in real time to drive the AI; the text is handed to `onMessageReady` and isn't logged or stored. The event log holds call events only (no audio, no words spoken). Your LLM integration may keep the conversation: that counts as a transcript.
- **If you add recording or transcripts** (e.g. recording the conference, Conversation Intelligence, or keeping the LLM conversation): tell the other party, and get consent where the law requires it. Some US states require **every party** on a call to consent, so a business, or a bridged user, must agree before you record.
- **The AI greeting is the natural place** for the disclosure, alongside saying it's an AI: "This call may be recorded…". Set it per call ([greetings](../caller-id/selection.md#welcome-greetings)).
- This is a pointer, not legal advice: confirm your obligations with counsel.

## Abuse controls already in place

- **Caller ID:**
  - the default `validate-authority` policy denies users who were never onboarded, or whose onboarding has expired
  - on-behalf-of needs possession approved **and** the number verified on the account; it's time-limited and re-checked at call time
  - dedicated numbers cost money per user, and the same authority policy gates who can trigger a purchase
  - business destinations on a mobile are flagged, or refused in `deny` mode ([destination line type](../caller-id/selection.md#destination-line-type-tcpa))
  - every grant, denial and release is audited
- **Bridge:** never dials a number supplied in the request; it's always the onboarded number.
- **Outbound calls:**
  - every call needs a granted, unrevoked `selectionId` for that destination, still within its lifetime (its number's expiry, one-way 24h, never past the user's onboarding expiry)
  - a leaked `selectionId` stays usable for that long, so treat it like a credential; it still needs the API key and only calls its own destination
  - the caller ID always comes from the selection
  - every attempt is audited, including rejections
  - `/twiml` re-checks that the selection's caller ID matches `From`

## Not done yet

See [../todo.md](../todo.md).

- Rate limiting
- Verify Fraud Guard
- Destination vetting beyond the mobile check
