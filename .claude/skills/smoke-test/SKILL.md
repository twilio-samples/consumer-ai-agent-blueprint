---
name: smoke-test
description: Walk through an end-to-end test of a fresh setup - onboard a user with an OTP, select a caller ID, place a call, and check the result. Use after setup, or when the user wants to prove the app works.
---

# Smoke test

Needs a running server (`npm run dev`) and a passing `npm run doctor`. The user needs **two phones**: one for the "user" (receives the OTP) and one to act as the "business" (receives the AI's call).

Placing calls and sending OTPs cost a little money and ring real phones: confirm the numbers with the user first.

## Easiest: the dashboard

Tell the user to open `https://<TWILIO_VOICE_PUBLIC_DOMAIN>/dashboard` (sign in with `DASHBOARD_API_KEY` from `.env`), then:

1. **Management > Users > + Onboard user** - their mobile number (e.g. +13125550123; US numbers can skip the +1), OTP by SMS. Enter the code.
2. **Call** on that user - pick **3 · Business one-way** (needs no extra setup), enter the "business" phone, place the call. The business phone rings and the AI joins.
3. **Audit > Events** shows the call's timeline.

## Or with curl

```bash
BASE=https://$(grep ^TWILIO_VOICE_PUBLIC_DOMAIN .env | cut -d= -f2)
KEY=$(grep ^DASHBOARD_API_KEY .env | cut -d= -f2)
curl -s -X POST $BASE/onboarding/new-user -H "Authorization: Bearer $KEY" -H 'content-type: application/json' \
  -d "{\"externalCustomerId\":\"smoke-1\",\"phoneNumber\":\"+1USERPHONE\",\"tier\":\"caller-id-only\",\"termsVersion\":\"v1\",\"termsAcceptedAt\":\"$(date -u +%Y-%m-%dT%H:%M:%SZ)\",\"otpChannel\":\"sms\"}"
# then /onboarding/verify-otp with the code, /caller-id/selection, /functions/place-outbound-call
```

The full curl sequence is in `docs/quickstart.md` (steps 6-8).

## Check

- `npm run diagnose` for the call you just placed: `call.received`, the AI joining (`agent.connected`, `conference.participant_joined` ai-agent), and no alerts.
- If anything looks wrong, use the `diagnose-call` skill.
