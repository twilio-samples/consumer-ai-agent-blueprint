---
name: traceback
description: Answer a traceback request (carrier or industry traceback group asking who originated a call) - find the call from its numbers and time or a CallSid, and report who the AI acted for, what authorised the call, the user's consent evidence and the call timeline. Use when the user mentions a traceback, a robocall complaint, or needs to prove who a call was made for.
---

# Answer a traceback request

Read-only: it only reads the local database. Never paste the answer anywhere external without the user's say-so; it names users and their consent records.

## 1. Find the call

Ask for what the request gives: the calling number, the called number and the time (with its timezone), or a CallSid.

- `npm run traceback -- --from <number> --to <number> --at <ISO time with zone> [--window 30]`
- `npm run traceback -- CA...` (any leg: business, AI or bridge)
- Add `--json` for a machine-readable record to attach to a response.
- The dashboard has the same search: **Audit → Traceback**.

No match? Widen `--window`, check the timezone of `--at`, and try one number only. A bridge leg is our number calling the user's phone, so the request's "from" may be a pool or dedicated number.

## 2. Read the answer

- **Authorised by:** the caller-ID selection (scenario, caller ID, authority decision and reasons, destination line type). `destination_is_mobile` means the business number was a mobile when the call was authorised.
- **Acting for:** `externalCustomerId`. The AI platform maps it to its own customer. Consent evidence: terms version and acceptance, OTP possession approval (with the Verify SID). Check `consentSource`; `none` means the evidence was lost (an older selection for a since-deleted user).
- **Timeline:** what happened on the call.
- For Twilio's side (legs, durations, alerts): `npm run diagnose -- <CallSid>`.

Background: `docs/concepts/traceback.md`.
