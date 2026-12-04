# Build your own app with the skills

This repo is a runnable reference. If you'd rather build these pieces **into your own codebase**, the `consumer-ai-agent` Claude Code plugin gives a coding agent the know-how: six build skills drawn from this repo. This guide takes you from an empty folder to a working, tested service.

The skills are self-contained: they work in a project that has never seen this repo, and they link to it only as the full example. They were tested that way, by fresh agents building from the skills alone in empty folders.

## 0. Before you start

- **Claude Code** (any recent version; the one-step install below needs 2.1.275 or later).
- **Node.js 22+**, or your own stack: the reference code is TypeScript with the `twilio` Node SDK, but the rules apply to any language.
- **A Twilio account** with an Account SID and Auth Token. You don't need any Twilio resources yet: [step 5](#5-create-the-twilio-resources) creates them, once there's code to point them at.
- **A public HTTPS URL** for Twilio's webhooks when you test against the real account (e.g. an ngrok tunnel or a deployed environment). The automated tests need nothing.

## 1. Install the plugin

In Claude Code:

```
/plugin install consumer-ai-agent --marketplace twilio-samples/consumer-ai-agent-blueprint
```

Older Claude Code: `/plugin marketplace add twilio-samples/consumer-ai-agent-blueprint`, then `/plugin install consumer-ai-agent@consumer-ai-agent-blueprint`.

To try it from a clone of this repo instead, without installing: `claude --plugin-dir <path-to-clone>/plugin`.

**Check it loaded:** type `/consumer-ai-agent:` and you should see the six skills listed.

| Skill | Builds |
|---|---|
| `consumer-ai-onboarding` | OTP possession check, line type, optional SIM swap tier and identity match, expiry, deletion |
| `consumer-ai-caller-id` | The four caller-ID scenarios, selection with authority and audit, call-time checks, callback routing, release, the TCPA destination check |
| `consumer-ai-conference-calls` | Every call in a conference with the AI as a ConversationRelay participant; `end_call` and `leave_call` |
| `consumer-ai-bridge-user` | Dialling the user into a live call, and the hand-over |
| `consumer-ai-calling-guardrails` | Review and launch checklist (disclosure, consent, TCPA, vetting, abuse controls) |
| `consumer-ai-traceback` | What to store, and answering "who made this call, for whom, and why?" |

## 2. Start a fresh repo

```bash
mkdir my-ai-caller && cd my-ai-caller && git init
claude
```

Tell the agent your stack in the first prompt (framework, database, language). The skills don't assume one; the examples below use Node, Express and SQLite, matching what the tests used.

**How skills load:** Claude Code loads a skill when your request matches its description, so describing the job ("build caller-ID selection for…") is enough. To be explicit, name it: "use the consumer-ai-caller-id skill", or invoke `/consumer-ai-agent:consumer-ai-caller-id`.

## 3. Build in this order

Each step builds on the last. Build one step at a time, run its tests, commit, then move on. Every prompt below asks for a **fake Twilio client** in tests, so nothing touches your account, sends an OTP or costs money until you choose.

### Step 1: onboarding

> Using the consumer-ai-onboarding skill, build user onboarding: Node 22, TypeScript (tsx), Express, SQLite. Endpoints: create/update user (sends an OTP), verify OTP, resend OTP, get user, delete user (with an injected caller-ID release hook for now). Default to the OTP-only tier. Inject the Twilio client and use a fake in tests; write node --test tests and run them until they pass.

**Done when:** an onboarded user's possession goes `pending` → `approved`, a wrong code stays `pending`, an invalid number is rejected with nothing stored, and identity details never appear in the database or logs.

### Step 2: caller ID

> Using the consumer-ai-caller-id skill, add caller-ID selection for scenario 3 (business one-way) and scenario 2 (business two-way with proxy), on top of the onboarding we built: select, place call, the Twilio answer webhook (bind outbound calls, route callbacks), release. Include the TCPA destination check in warn mode. Fake Twilio in tests; run them until they pass.

Then, once that passes:

> Now add scenario 1 (the user's own number as a verified caller ID, with the verification webhook and an expiry sweeper) and scenario 4 (a dedicated number bought on first use). Wire the delete-user hook from step 1 to the real release.

**Done when:** the caller ID never comes from the request; a lease is reused for the same user and business; a callback from the business reaches the right user; a release revokes the user's selections; deleting a user keeps them if a number fails to release.

### Step 3: conference calls

> Using the consumer-ai-conference-calls skill, make every call run in a Twilio Conference with the AI joining as a ConversationRelay participant: the answer webhook, the conference status callback, the AI leg's TwiML, the <Connect action> handler, and the end_call and leave_call tools. Use the caller-ID routing from step 2. Fake Twilio and a fake WebSocket in tests; include a test where Twilio delivers the same failure webhook twice.

**Done when:** only the conference name crosses between call legs; an empty greeting stays silent; a failed AI join is retried once and apologised for once; `leave_call` refuses when nobody but the business is on the call; the action handler returns `<Hangup/>`, never plain text.

### Step 4: bridging the user in

> Using the consumer-ai-bridge-user skill, add the bridge_primary_user tool on top of the conference flow: caller ID per scenario, both failure signals, and the hand-over with leave_call when the user answers. Test that two simultaneous tool calls dial only once.

**Done when:** the tool takes only `conferenceName`; the user's number comes from the server; concurrent calls dial once; a busy user is announced to the business once.

### Step 5: traceback

> Using the consumer-ai-traceback skill, add the events table and the consent snapshot on selections (if not already there), and build traceback search: by any leg's CallSid, or by from/to/time. Give it a CLI with --json. Seed tests with an outbound call, a callback, a bridge leg, and a call for a user who was later deleted.

**Done when:** a call is found from the bridge leg's CallSid, or from the numbers alone; a deleted user's call still shows their consent evidence.

### Step 6: guard rails review

> Using the consumer-ai-calling-guardrails skill, review what we've built against the launch checklist. List what's covered, what's missing, and the items marked ⚖ that need our counsel.

This step is a review, not a build. The ⚖ items (TCPA, disclosure, recording consent, retention) are legal questions to settle before launch.

## 4. Test without spending money

- **Every step's tests use a fake Twilio client**, so they're free and safe to run anytime. Keep it that way in CI.
- **Ask the agent to show you the tests,** not only the pass count, and check each "done when" above has a test behind it.
- **If a result looks wrong, compare with the reference:** the skill links to the matching code in this repo.

## 5. Create the Twilio resources

When you're ready to try real calls, create the resources the code expects, pointing at your public URL (`https://<your-domain>`). The skills assume these already exist:

| Resource | For | Create it with |
|---|---|---|
| **API key** (Standard) | Your app's REST calls | Console → API keys, or `client.newKeys.create({ friendlyName })` |
| **Verify Service** | Onboarding OTPs; its name is the brand in the SMS | `client.verify.v2.services.create({ friendlyName: 'Acme AI', codeLength: 6, lookupEnabled: true, skipSmsToLandlines: true, doNotShareWarningEnabled: true })` |
| **TwiML App** | The AI's conference leg | `client.applications.create({ friendlyName: 'ai-conference-agent', voiceUrl: 'https://<your-domain>/conference/agent-twiml', voiceMethod: 'POST' })` |
| **A main number** | The AI participant's `from`, and inbound calls | Buy one, set its Voice URL to `https://<your-domain>/twiml` |
| **Pool numbers** | Scenarios 2 and 3 | Buy a few (e.g. 2 leased, 1 one-way), set each Voice URL to `/twiml`, and add them to your pool tables |

Ask the agent to write a provisioning script that creates these and saves the SIDs to your config. This repo's `npm run setup` (`src/scripts/setup.ts`) is a complete example.

**Costs money:** buying numbers (billed monthly), OTPs, Lookups and calls. Scenario 4 buys a number per user.

### Talk to your Twilio account team before launch

| Topic | Why |
|---|---|
| **Trust Hub Business Profile** | Bridging the user in needs it: without one, Twilio rejects the third leg (error 10004) |
| **Verified caller ID throughput (scenario 1)** | Voice verification calls are capped at 20 CPS on a shared Twilio account (raisable per account); SMS verification at 4 attempts a minute per subaccount, with the excess blocked. Agree limits for your expected sign-up volume ([details](twilio-approvals.md#verified-caller-id-throughput-scenario-1)) |
| **Outbound calls per second** | Accounts start at 1 CPS; calls beyond it queue. Size it for your peak |
| **Lookup packages** | SIM swap, identity match and national ID need approvals before they return data |
| **Lower-friction caller ID options** | Alternatives to verifying each user's number exist through Twilio sales |

## 6. Smoke test against the real account

1. Start your server, and point a tunnel at it, or deploy it.
2. Onboard yourself: your own mobile gets the OTP.
3. Place a scenario 3 call to a second phone you control, standing in for the business. Expect a `destination_is_mobile` warning if it's a mobile: that's the TCPA check working.
4. Answer it: the AI joins and speaks your greeting.
5. Call the leased number back from that phone (scenario 2) and check it reaches your agent.
6. Run a traceback on the call.

**Checking a call:** this repo's `npm run diagnose` shows a call's Twilio legs, webhooks and alerts. Ask your agent for the same in your project.

## Keeping up to date

- **Updates:** the skills change when this repo changes. Update the plugin from Claude Code's `/plugin` menu.
- **Feedback:** if a skill got something wrong for you, open an issue on this repo and quote the skill line. That's how the skills were hardened: two rounds of fresh agents building from them, each finding gaps that were folded back in.
