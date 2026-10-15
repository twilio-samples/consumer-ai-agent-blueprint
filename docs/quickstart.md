# Quickstart

From an empty checkout to an AI placing a call on behalf of an onboarded user.

- **Time:** about 20 minutes.
- **Cost:** a few US numbers (billed monthly), plus per-request Lookup, Verify and call charges.

## 0. Prerequisites

- **Node.js 22.13 or newer.** Check with `node --version`.
- **A Twilio account** with:
  - an Account SID and Auth Token (Console → Account info)
  - an **API key and secret** (Console → API keys & tokens → Create API key, type *Standard*)
  - a **voice-capable Twilio phone number**
  - to try **bridging the customer into a call**: an approved **Trust Hub Business Profile**. Without one, Twilio's concurrency limit blocks the third leg. Everything else works without it. See [twilio-approvals.md](twilio-approvals.md#voice-concurrency-required-for-bridging).
- **An HTTPS tunnel** to your machine. These steps use [ngrok](https://ngrok.com); any tunnel works.
- **`jq`**, optional, to make the curl output readable.

## 1. Install

```bash
git clone <this repo> && cd consumer-ai-agent-blueprint
npm install
```

## 2. Start the tunnel

The server listens on port `8000` by default. In a separate terminal:

```bash
ngrok http 8000
```

Copy the host from the `Forwarding` line, e.g. `abc123.ngrok.app`, **without** `https://`.

- **The host must stay the same while you work.** Twilio signs every webhook with it. If it changes, re-run step 4 and update `TWILIO_VOICE_PUBLIC_DOMAIN`.
- **To avoid that,** use a reserved ngrok domain: `ngrok http --url=<your-domain> 8000`.

## 3. Configure `.env`

```bash
cp .env.example .env
```

Fill in these values; leave everything else at its default for now:

| Variable | Value |
|---|---|
| `TWILIO_ACCOUNT_SID` | `AC…` |
| `TWILIO_AUTH_TOKEN` | your auth token |
| `TWILIO_API_KEY` / `TWILIO_API_SECRET` | `SK…` / secret |
| `TWILIO_PHONE_NUMBER` | your Twilio number, E.164 (`+1…`) |
| `TWILIO_VOICE_PUBLIC_DOMAIN` | the ngrok host from step 2 |
| `FUNCTIONS_API_KEY` | output of `openssl rand -hex 32` |
| `TWILIO_VERIFY_BRAND_NAME` | the name in OTP texts, e.g. `GTMI DEMO` |

`TWILIO_TWIML_APP_SID` and `TWILIO_VERIFY_SERVICE_SID` come from the next step.

## 4. Provision the TwiML App and the Verify Service

```bash
npm run provision -- --verify-brand "GTMI DEMO" --configure-number
```

This creates or updates three things. Re-running it is safe.

| Resource | What it's for |
|---|---|
| **TwiML App** (`tac-conference-agent`) | Its Voice URL is `https://<domain>/conference/agent-twiml`. Twilio uses it to bring the AI into each call's conference. |
| **Verify Service** (friendly name = your brand) | Sends onboarding OTPs: "Your GTMI DEMO verification code is …" |
| **Your phone number's Voice URL** (`--configure-number`) | Points it at `https://<domain>/twiml`, so inbound calls reach the agent |

The script prints two SIDs. **Add them to `.env`:**

```
TWILIO_TWIML_APP_SID=AP…
TWILIO_VERIFY_SERVICE_SID=VA…
```

## 5. Buy the caller-ID pools

Only scenarios 2 and 3 use pools. Scenario 1 uses the user's own number, and scenario 4 buys a number on demand.

```bash
# see what you'd get first (free)
npm run provision:pool -- --pool leased  --count 5 --dry-run
npm run provision:pool -- --pool one-way --count 3 --dry-run

# then buy (each number is billed monthly)
npm run provision:pool -- --pool leased  --count 5
npm run provision:pool -- --pool one-way --count 3
```

Later you can add or deactivate pool numbers from the dashboard (**Management → Pools**) or the `/provisioning/*` API. See [provisioning.md](provisioning.md#number-pools).

- **Each number** has its Voice URL set to `/twiml` and is recorded in the local database (`./data/app.db`).
- **Optional:** add `--area-code 312` to choose an area code.

## 6. Start the server

```bash
npm run dev
```

- **Look for** `Server ready - point your phone number Voice URL at callerTwiml`.
- **On first start** the database is created and its migrations run.

Set up shell variables for the remaining steps:

```bash
export BASE="https://<your-ngrok-host>"
export KEY="<your FUNCTIONS_API_KEY>"
export USER_PHONE="+1…"          # a phone you can answer; it will get an OTP text
export BUSINESS="+1…"            # a number you're allowed to call, standing in for a business
```

**Smoke test (optional):** call your Twilio number. The AI answers with your welcome greeting. No LLM is connected, so whatever you say, it replies: "This is a demo app and is not connected to an LLM. You can, however, ask me to bridge the customer I represent into the call." To check that your `/twiml` query parameters reached the call, look for `paramKeys` in the server's `Message ready` log line.

## 7. Onboard a user

Every caller-ID scenario requires an onboarded user whose onboarding hasn't expired.

### 7a. Create the user and send an OTP

```bash
curl -s -X POST "$BASE/onboarding/new-user" \
  -H "Authorization: Bearer $KEY" -H 'content-type: application/json' \
  -d "{
    \"externalCustomerId\": \"cust_demo\",
    \"phoneNumber\": \"$USER_PHONE\",
    \"tier\": \"full\",
    \"termsVersion\": \"2026-10-01\",
    \"termsAcceptedAt\": \"$(date -u +%Y-%m-%dT%H:%M:%SZ)\",
    \"otpChannel\": \"sms\",
    \"identity\": { \"firstName\": \"Sam\", \"lastName\": \"Lee\", \"addressLine1\": \"1 Main St\", \"city\": \"Chicago\", \"state\": \"IL\", \"postalCode\": \"60610\", \"countryCode\": \"US\" }
  }" | jq
```

- **Expect** `201 { "status": "accepted", "user": { "checks": { "possession": { "status": "pending" }, … } } }`.
- **`tier: "trial"`** runs only the OTP and line type. **`full`** also runs identity match and SIM swap.
- **Checks your account isn't approved for** show `unavailable`. See [twilio-approvals.md](twilio-approvals.md).

### 7b. Submit the code the user received

```bash
curl -s -X POST "$BASE/onboarding/verify-otp" \
  -H "Authorization: Bearer $KEY" -H 'content-type: application/json' \
  -d '{ "externalCustomerId": "cust_demo", "code": "123456" }' | jq '.user.checks.possession'
```

- **Expect** `"status": "approved"`. A wrong code leaves it `pending`.
- **Didn't get the code?** Resend it. This only works while possession is still `pending`; once it's approved you get `409`.

  ```bash
  curl -s -X POST "$BASE/onboarding/resend-otp" \
    -H "Authorization: Bearer $KEY" -H 'content-type: application/json' \
    -d '{ "externalCustomerId": "cust_demo" }' | jq '.user.checks.possession'
  ```

### 7c. Read the stored outcome

```bash
curl -s "$BASE/onboarding/users/cust_demo" -H "Authorization: Bearer $KEY" | jq
```

## 8. Select a caller ID, then place a call

Every call takes two requests:

1. **`POST /caller-id/selection`** returns a `selectionId` and the `callerId` to use.
2. **`POST /functions/place-outbound-call`** takes that `selectionId` and the same destination (`to`).

**Helper:** paste this once to save typing; each scenario below uses it.

```bash
# usage: place_call <selectionId>

place_call() {   
  curl -s -X POST "$BASE/functions/place-outbound-call" \
    -H "Authorization: Bearer $KEY" -H 'content-type: application/json' \
    -d "{ \"selectionId\": \"$1\", \"to\": \"$BUSINESS\", \"params\": { \"welcomeGreeting\": \"Hi, I'm calling on behalf of Sam.\" } }" | jq
}
```

- **Expect** `201 { "status": "placed", "attemptId": "OC…", "callSid": "CA…", "from": "+1…" }`.
- **When `$BUSINESS` answers,** the AI joins the call.
- **The caller ID always comes from the selection.** `from` isn't accepted.

### Scenario 1: `on-behalf-of` (the user's own number)

The business sees the user's own number. That number must first be verified on your Twilio account.

```bash
curl -s -X POST "$BASE/caller-id/selection" \
  -H "Authorization: Bearer $KEY" -H 'content-type: application/json' \
  -d "{ \"type\": \"on-behalf-of\", \"externalCustomerId\": \"cust_demo\", \"destination\": \"$BUSINESS\" }" | jq
```

**The first time,** you get `202 pending_verification` with a `validationCode`:

1. Twilio calls `$USER_PHONE` from +1 415-723-4000.
2. The user answers and types the `validationCode` on the keypad. Wait until the call ends.
3. **Send the same request again.** You now get `201 granted`, with `callerId` set to the user's number.
   - **Still `pending_verification`** means the call hasn't been completed yet. Placing a call now gives `409 selection_not_granted`.
   - **`validationCode` changed** means the earlier attempt failed or timed out. Answer the new call.

```bash
SEL=$(curl -s -X POST "$BASE/caller-id/selection" \
  -H "Authorization: Bearer $KEY" -H 'content-type: application/json' \
  -d "{ \"type\": \"on-behalf-of\", \"externalCustomerId\": \"cust_demo\", \"destination\": \"$BUSINESS\" }" | jq -r .selectionId)
place_call "$SEL"
```

- **Requires** the user's possession (OTP) to be approved.
- **The verification lasts 30 days** and resets each time it's used. See [caller-id/on-behalf-of.md](caller-id/on-behalf-of.md).

### Scenario 2: `business-with-proxy` (leased number)

A pool number is leased to this user for calls to this business. If the business calls that number back, the call reaches the same user's agent.

```bash
SEL=$(curl -s -X POST "$BASE/caller-id/selection" \
  -H "Authorization: Bearer $KEY" -H 'content-type: application/json' \
  -d "{
    \"type\": \"business-with-proxy\",
    \"externalCustomerId\": \"cust_demo\",
    \"destination\": \"$BUSINESS\",
    \"leaseTtlSeconds\": 7200,
    \"purpose\": \"quote for christmas light installation\"
  }" | tee /dev/stderr | jq -r .selectionId)
place_call "$SEL"
```

- **`leaseTtlSeconds` is required.** The maximum is 90 days.
- **Try a callback:** from `$BUSINESS`, call the `callerId` you were given. It routes to the agent. From any other phone you'll hear the shared-number message instead.
- **Bring the user into a live call:** this only works **after `$BUSINESS` has answered** and the AI has joined. Use the `callSid` from `place_call` as the `conferenceName`. `$USER_PHONE` then rings from the leased number.

  ```bash
  curl -s -X POST "$BASE/functions/bridge-primary-user" \
    -H "Authorization: Bearer $KEY" -H 'content-type: application/json' \
    -d '{ "conferenceName": "CA…" }' | jq
  ```

### Scenario 3: `business-one-way` (shared number)

A number from the shared pool, never reserved. Callbacks hear the shared-number message.

```bash
SEL=$(curl -s -X POST "$BASE/caller-id/selection" \
  -H "Authorization: Bearer $KEY" -H 'content-type: application/json' \
  -d "{ \"type\": \"business-one-way\", \"externalCustomerId\": \"cust_demo\", \"destination\": \"$BUSINESS\" }" | tee /dev/stderr | jq -r .selectionId)
place_call "$SEL"
```

### Scenario 4: `unique` (dedicated number)

A number dedicated to this user. **The first request buys it** (billed monthly), and later requests return the same number.

```bash
SEL=$(curl -s -X POST "$BASE/caller-id/selection" \
  -H "Authorization: Bearer $KEY" -H 'content-type: application/json' \
  -d "{ \"type\": \"unique\", \"externalCustomerId\": \"cust_demo\", \"destination\": \"$BUSINESS\" }" | tee /dev/stderr | jq -r .selectionId)
place_call "$SEL"
```

- **`details.assignment`** is `provisioned` on the first request and `existing` after that.
- **Inbound calls** to this number reach the user's agent.

## 9. Release the user's numbers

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
| `403 Invalid webhook signature` in the logs | `TWILIO_VOICE_PUBLIC_DOMAIN` doesn't match the host Twilio called. Fix it, then re-run step 4. |
| Call connects but the AI never speaks | The TwiML App's Voice URL is wrong (it must be `https://…/conference/agent-twiml`, POST). Re-run step 4. |
| `401 Unauthorized` | `Authorization: Bearer` doesn't match `FUNCTIONS_API_KEY` |
| `403 denied` from selection | Not onboarded, onboarding expired, or (scenario 1) OTP not approved. Check `reasons`. |
| `409 destination_mismatch` | `to` in place-outbound-call must equal the selection's `destination` |
| `503 leased_pool_exhausted` | Every leased number already has a lease to that business. Buy more in step 5, or from the dashboard (**Management → Pools**). |
| Server won't start: `Missing required environment variable` | Finish steps 3 and 4 |
| Bridge request: busy tone, customer's phone never rings | No approved Trust Hub Business Profile, so Twilio's concurrency limit rejects the third leg (10004). Get the profile approved; bridging then works with no changes. See [twilio-approvals.md](twilio-approvals.md#voice-concurrency-required-for-bridging). |

## Prefer a UI?

Open **`$BASE/dashboard`** and sign in with your `FUNCTIONS_API_KEY`. It does everything in steps 7–9 with buttons: onboard, verify, make a call in each scenario, release, delete. It also shows the audit trail. See [dashboard.md](dashboard.md).

## Next steps

- **Add an LLM:** replace the placeholder reply in `src/index.ts`. See [concepts/extending.md](concepts/extending.md).
- **Understand the flow:** [services/conference-calls.md](services/conference-calls.md), [caller-id/README.md](caller-id/README.md).
- **Every setting:** [configuration.md](configuration.md).
