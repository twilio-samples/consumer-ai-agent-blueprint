# Quickstart

From an empty checkout to an AI placing a call on behalf of an onboarded user.

- **Time:** about 20 minutes.
- **Cost:** a few US numbers (billed monthly), plus per-request Lookup, Verify and call charges.

## 0. Prerequisites

- **Node.js 22.13 or newer.** Check with `node --version`.
- **A Twilio account.** You only need its **Account SID and Auth Token** (Console → Account info). Setup creates everything else.
  - To try **bridging the user into a call** you also need an approved **Trust Hub Business Profile**. Without one, Twilio's concurrency limit blocks the third leg; everything else works. See [twilio-approvals.md](twilio-approvals.md#voice-concurrency-required-for-bridging).
- **An HTTPS tunnel** to port 8000 on your machine (or your `PORT`). These steps use [ngrok](https://ngrok.com); any tunnel works. The app doesn't start or manage it.
- **`jq`**, for the curl steps (6-8). The dashboard doesn't need it.

Using Claude Code? Ask it to "set up this repo": the `setup` skill walks through these steps.

## 1. Install

```bash
git clone <this repo> && cd consumer-ai-agent-blueprint
npm install
```

## 2. Start the tunnel

In a **separate terminal**, and leave it running:

```bash
ngrok http 8000
```

- **The host must stay the same while you work.** Twilio signs every webhook with it. Free ngrok gives you a new host on every restart; when that happens, run `npm run update-domain`.
- **To avoid that,** use a reserved ngrok domain: `ngrok http --url=<your-domain> 8000`.

## 3. Run setup

```bash
npm run setup
```

Press **Enter** to accept each default in brackets. It asks for:

| Prompt | Notes |
|---|---|
| Account SID, Auth Token | The token is hidden as you type |
| Public domain | Pre-filled with your running ngrok tunnel's host |
| Brand name | Shown in OTP texts: "Your <brand> verification code is …" |
| Main phone number | Pick one on your account, or buy one. It won't re-point a number another app uses (e.g. a Flex or Studio number) without asking |
| Pool sizes | Defaults to topping up to **2 leased + 1 one-way** numbers (billed monthly; the price is shown). Enter `0` to skip |

Then it creates and saves everything:

| Resource | What it's for |
|---|---|
| **API key** (Standard) | The app's REST API access. The secret goes straight into `.env` |
| **`DASHBOARD_API_KEY`** | Signs you in to the dashboard and the app's APIs |
| **TwiML App** (`tac-conference-agent`) | Voice URL `https://<domain>/conference/agent-twiml`: brings the AI into each call's conference |
| **Verify Service** (friendly name = your brand) | Sends onboarding OTPs |
| **Main number + pool numbers** | Voice URL `https://<domain>/twiml`, so calls reach the agent |
| **`.env`** | Written for you. Your existing values and comments are kept, and the old file is saved as `.env.backup-<time>`. Both are owner-only |

It finishes by running the same checks as `npm run doctor`, and prints your dashboard URL and sign-in key.

- **Re-running is safe:** it reuses the API key, app, service and numbers it already set up.
- **Scenario 4** numbers aren't bought here; each user gets one on demand.
- **Change pools later** from the dashboard (**Management → Pools**) or the `/provisioning/*` API; see [provisioning.md](provisioning.md#number-pools).

<details>
<summary>Prefer to do it by hand?</summary>

Copy `.env.example` to `.env` and fill in the Twilio values (create a *Standard* API key in the Console, and generate `DASHBOARD_API_KEY` with `openssl rand -hex 32`). Then run:

```bash
npm run provision -- --verify-brand "Acme AI" --configure-number   # writes the SIDs to .env
npm run provision:pool -- --pool leased  --count 2
npm run provision:pool -- --pool one-way --count 1
```
</details>

## 4. Start the server

```bash
npm run dev
```

- **Look for** `Server ready - point your phone number Voice URL at callerTwiml`.
- **On first start** the database is created and its migrations run.
- **Check it:** `npm run doctor`. Every line should be ✓.

## 5. Try it

**Easiest:** open `https://<TWILIO_VOICE_PUBLIC_DOMAIN>/dashboard` (the host from `.env`, also printed by setup) and sign in with `DASHBOARD_API_KEY`. From there you can onboard a user, pick a caller ID in any of the four scenarios, place calls and release numbers. See [dashboard.md](dashboard.md).

**Smoke test (optional):** call your main number. The AI answers. No LLM is connected, so whatever you say, it replies: "This is a demo app and is not connected to an LLM. You can, however, ask me to bridge the customer I represent into the call." (On the main number a bridge request fails: that call isn't for any user.)

**Or with curl**, as an AI platform would: steps 6-8. Every block below can be pasted as is. Set up shell variables first:

```bash
export BASE="https://$(grep ^TWILIO_VOICE_PUBLIC_DOMAIN .env | cut -d= -f2)"
export KEY="$(grep ^DASHBOARD_API_KEY .env | cut -d= -f2)"
export USER_PHONE="+1…"          # a phone you can answer; it will get an OTP text
export BUSINESS="+1…"            # a number you're allowed to call, standing in for a business
```

## 6. Onboard a user

Every caller-ID scenario requires an onboarded user whose onboarding hasn't expired.

### 6a. Create the user and send an OTP

```bash
curl -s -X POST "$BASE/onboarding/new-user" \
  -H "Authorization: Bearer $KEY" -H 'content-type: application/json' \
  -d "{
    \"externalCustomerId\": \"cust_demo\",
    \"phoneNumber\": \"$USER_PHONE\",
    \"tier\": \"caller-id-only\",
    \"termsVersion\": \"2026-10-01\",
    \"termsAcceptedAt\": \"$(date -u +%Y-%m-%dT%H:%M:%SZ)\",
    \"otpChannel\": \"sms\"
  }" | jq
```

- **Expect** `201 { "status": "accepted", "user": { "checks": { "possession": { "status": "pending" }, … } } }`.
- **`caller-id-only`** is all you need to place calls: the OTP proves the user holds the phone. The other tier and the optional identity match are in [onboarding/README.md](onboarding/README.md#tiers).
- **Checks your account isn't approved for** show `unavailable`. See [twilio-approvals.md](twilio-approvals.md).

### 6b. Submit the code the user received

```bash
OTP=123456   # replace with the code from the text
curl -s -X POST "$BASE/onboarding/verify-otp" \
  -H "Authorization: Bearer $KEY" -H 'content-type: application/json' \
  -d "{ \"externalCustomerId\": \"cust_demo\", \"code\": \"$OTP\" }" | jq '.user.checks.possession'
```

- **Expect** `"status": "approved"`. A wrong code leaves it `pending`.
- **Didn't get the code?** Resend it. This only works while possession is still `pending`; once it's approved you get `409`.

  ```bash
  curl -s -X POST "$BASE/onboarding/resend-otp" \
    -H "Authorization: Bearer $KEY" -H 'content-type: application/json' \
    -d '{ "externalCustomerId": "cust_demo" }' | jq '.user.checks.possession'
  ```

### 6c. Read the stored outcome

```bash
curl -s "$BASE/onboarding/users/cust_demo" -H "Authorization: Bearer $KEY" | jq
```

## 7. Select a caller ID, then place a call

Every call takes two requests:

1. **`POST /caller-id/selection`** returns a `selectionId` and the `callerId` to use.
2. **`POST /functions/place-outbound-call`** takes that `selectionId` and the same destination (`to`).

**Paste these two helpers once.** Each prints the response and saves the ID the next step needs (`$SEL`, then `$CALL_SID`):

```bash
# usage: select_caller_id <type> ['"extra": "json fields"']
select_caller_id() {
  local res
  res=$(curl -s -X POST "$BASE/caller-id/selection" \
    -H "Authorization: Bearer $KEY" -H 'content-type: application/json' \
    -d "{ \"type\": \"$1\", \"externalCustomerId\": \"cust_demo\", \"destination\": \"$BUSINESS\"${2:+, $2} }")
  echo "$res" | jq
  SEL=$(echo "$res" | jq -r .selectionId)
}

# usage: place_call   (uses $SEL)
place_call() {
  local res
  res=$(curl -s -X POST "$BASE/functions/place-outbound-call" \
    -H "Authorization: Bearer $KEY" -H 'content-type: application/json' \
    -d "{ \"selectionId\": \"$SEL\", \"to\": \"$BUSINESS\", \"params\": { \"welcomeGreeting\": \"Hi, I'm calling on behalf of Sam.\" } }")
  echo "$res" | jq
  CALL_SID=$(echo "$res" | jq -r .callSid)
}
```

- **Expect** from `place_call`: `201 { "status": "placed", "attemptId": "OC…", "callSid": "CA…", "from": "+1…" }`.
- **When `$BUSINESS` answers,** the AI joins the call.
- **The caller ID always comes from the selection.** `from` isn't accepted.
- **Testing with a mobile as `$BUSINESS`?** The selection's `authority.reasons` will include `destination_is_mobile`. That's expected: real business numbers are checked for TCPA reasons, and the default mode only warns ([why](caller-id/selection.md#destination-line-type-tcpa)).
- **AI disclosure:** the greeting above says who the AI is calling for. Disclosing that the caller is an AI, in the greeting or straight after it, is good practice and required in some places.

### Scenario 1: `on-behalf-of` (the user's own number)

The business sees the user's own number. Twilio must first confirm the user owns it, by calling them. (Fine for testing; at volume, verification throughput is limited, so [talk to your account team](twilio-approvals.md#verified-caller-id-throughput-scenario-1).)

```bash
select_caller_id on-behalf-of
```

**The first time,** you get `202 pending_verification` with a `validationCode`:

1. Twilio calls `$USER_PHONE` from +1 415-723-4000.
2. The user answers and types the `validationCode` on the keypad. Wait until the call ends.
3. **Run `select_caller_id on-behalf-of` again.** You now get `201 granted`, with `callerId` set to the user's number. Then:

```bash
place_call
```

- **Still `pending_verification`** means the call hasn't been completed yet. Placing a call now gives `409 selection_not_granted`.
- **`validationCode` changed** means the earlier attempt failed or timed out. Answer the new call.
- **Later calls skip the verification call** until it expires: 30 days, reset on each use. See [caller-id/on-behalf-of.md](caller-id/on-behalf-of.md).

### Scenario 2: `business-with-proxy` (business two-way with proxy, leased number)

A pool number is leased to this user for calls to this business. If the business calls that number back, the call reaches the same user's agent.

```bash
select_caller_id business-with-proxy '"leaseTtlSeconds": 7200, "purpose": "quote for christmas light installation"'
place_call
```

- **`leaseTtlSeconds` is required.** The maximum is 90 days.
- **Try a callback:** from `$BUSINESS`, call the `callerId` you were given. It routes to the agent. From any other phone you'll hear the shared-number message instead.

### Scenario 3: `business-one-way` (shared number)

A number from the shared pool, never reserved. Callbacks hear the shared-number message.

```bash
select_caller_id business-one-way
place_call
```

### Scenario 4: `unique` (dedicated number)

A number dedicated to this user. **The first request buys it** (billed monthly), and later requests return the same number. Inbound calls to it reach the user's agent.

```bash
select_caller_id unique
place_call
```

- **`details.assignment`** is `provisioned` on the first request and `existing` after that.

### Bridge the user into the call (any scenario)

Only **after `$BUSINESS` has answered** and the AI has joined. `$USER_PHONE` rings from the caller ID for that scenario ([which one](caller-id/bridge.md#caller-id-per-scenario)). Needs an approved Business Profile (see step 0).

```bash
curl -s -X POST "$BASE/functions/bridge-primary-user" \
  -H "Authorization: Bearer $KEY" -H 'content-type: application/json' \
  -d "{ \"conferenceName\": \"$CALL_SID\" }" | jq
```

Or, as the business, just say "can you bridge in the customer".

## 8. Release the user's numbers

```bash
curl -s -X POST "$BASE/caller-id/release" \
  -H "Authorization: Bearer $KEY" -H 'content-type: application/json' \
  -d '{ "externalCustomerId": "cust_demo" }' | jq
```

**This releases everything the user holds:**
- the lease is ended, so callbacks stop routing
- the dedicated number is **released from your Twilio account**
- the verified caller ID is **removed from your account**

To narrow it, add `"type": "business-with-proxy" | "unique" | "on-behalf-of"`, or a `"businessNumber"` or `"leaseId"`. See [caller-id/release.md](caller-id/release.md).

## Troubleshooting

| Symptom | Likely cause |
|---|---|
| `403 Invalid webhook signature` in the logs | `TWILIO_VOICE_PUBLIC_DOMAIN` doesn't match the host Twilio called (usually: the tunnel restarted). Run `npm run update-domain`, then restart the server. |
| Call connects but the AI never speaks | The TwiML App's Voice URL is wrong or on an old domain. `npm run doctor` shows it; `npm run update-domain` fixes it. |
| `401 Unauthorized` | `Authorization: Bearer` doesn't match `DASHBOARD_API_KEY` |
| `403 denied` from selection | Not onboarded, onboarding expired, (scenario 1) OTP not approved, or (`deny` mode) a mobile destination. Check `reasons`. |
| `409 destination_mismatch` | `to` in place-outbound-call must equal the selection's `destination` |
| `503 leased_pool_exhausted` | Every leased number already has a lease to that business. Add more on the dashboard (**Management → Pools**). |
| Server won't start: `Missing required environment variable` | Run `npm run setup` (step 3) |
| A call didn't behave as expected | `npm run diagnose` explains the last call: events, call legs, webhooks and Twilio alerts |
| Bridge request: busy tone, the user's phone never rings | No approved Trust Hub Business Profile (10004). See [twilio-approvals.md](twilio-approvals.md#voice-concurrency-required-for-bridging). |

## Next steps

- **Add an LLM:** replace the placeholder reply in `src/index.ts`. See [concepts/extending.md](concepts/extending.md).
- **Understand the flow:** [services/conference-calls.md](services/conference-calls.md), [caller-id/README.md](caller-id/README.md).
- **Every setting:** [configuration.md](configuration.md).
