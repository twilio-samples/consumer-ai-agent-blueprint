# consumer-ai-agent-blueprint

A blueprint for a **consumer AI agent that makes and takes phone calls on behalf of a person**. It's built on [Twilio Agent Connect](https://github.com/twilio/twilio-agent-connect-typescript) (TAC 2.4.0, TypeScript).

The AI's "brain" is a placeholder: it replies with a fixed message saying it isn't connected to an LLM, and you replace it with your LLM. Everything around it is real: phone calls, confirming the user holds their phone number, choosing which number to call from, and routing callbacks.

**Terms used throughout the docs:**

| Term | Means |
|---|---|
| **User** | The consumer the AI acts for, identified by `externalCustomerId`. Called the **primary user** once bridged into a call (conference label `primary-user`) |
| **Business** | Whoever the AI calls, or who calls back. Its conference leg is the first one on the call, labelled `customer` |
| **AI platform** | Your system: it calls this app's APIs and supplies the LLM |

## What it provides

| Service | In one line |
|---|---|
| **Conference calls** | Every call, inbound or outbound, runs in a conference. The AI joins as a participant, so humans can be added later. |
| **Outbound calls** | Places a call, tied to a caller-ID selection, that behaves exactly like an inbound one. Optional answering-machine detection, and every attempt is audited. |
| **Onboarding** | Confirms the user holds their phone (OTP) and records its line type; optionally adds a SIM swap check and identity match. Stores the results. |
| **Caller-ID selection** | Picks the number the AI calls from (the user's own verified number, leased, shared or dedicated), and records every decision. |
| **Caller-ID release** | Hands a user's numbers back to the pools. |
| **Bridge primary user** | Lets the AI pull the user into a live call with a business. |
| **Agent tools** | Tools for an LLM: bridge the user in, end the call, or leave so the user and business keep talking. |
| **Provisioning** | Grows and shrinks the leased and one-way number pools (`/provisioning/*`): buy numbers, or release unused ones from the Twilio account. |
| **Dashboard** | A web UI at `/dashboard` for onboarding users, placing calls, managing number pools, releasing numbers and reading the audit trail without curl. |

## How the pieces fit together

[![Architecture: the business and consumer on the phone, Twilio (Verify, Lookup, numbers, conference, ConversationRelay), this app (platform API, call routing, agent tools, state) and your AI platform](docs/diagrams/architecture-overview.png)](docs/diagrams/architecture-interactive.html)

**Interactive version:** [docs/diagrams/architecture-interactive.html](docs/diagrams/architecture-interactive.html) walks through onboarding a user, an outbound call (including the destination line-type check), a business calling back, bridging the user in, and answering a traceback, one step at a time: what lights up, what's sent, and what changes. Open it in a browser from your clone (GitHub only shows the HTML source).

1. **Onboard:** your platform onboards the user once, and the check results are stored against an `externalCustomerId`.
2. **Pick a caller ID:** before a call, the AI asks `/caller-id/selection`.
   - `validate-authority` decides whether that user is allowed. Users who were never onboarded, or whose onboarding has expired, are denied.
   - A number then comes from the right pool, and the decision is written to the audit trail.
3. **Call:** the AI calls `place-outbound-call` with the `selectionId`. The caller ID comes from the selection, and every attempt is audited. When the business answers, `/twiml` works out which user the call is for. The call goes into a conference and the AI joins.
4. **During and after the call:**
   - The AI can bridge the user into the conference.
   - If the business calls the leased number back later, from the same number, the call reaches the same user's agent. Unmatched calls to shared numbers hear the [shared-number message](docs/caller-id/routing.md#the-shared-number-message).
   - When the work is done, `/caller-id/release` frees the numbers.

## Quick start

All you need is a Twilio **Account SID and Auth Token**, Node 22.13+, and a tunnel to port 8000 (e.g. `ngrok http 8000`).

```bash
npm install
npm run setup      # asks for your SID + token, provisions everything, writes .env
npm run dev        # then open the dashboard URL setup printed
```

| Command | Does |
|---|---|
| `npm run setup` | Creates the API key, dashboard key, TwiML App, Verify Service, main number and pools; writes `.env`. Safe to re-run |
| `npm run doctor` | Checks the whole setup (read-only) |
| `npm run update-domain` | Re-points every webhook after your tunnel's host changes |
| `npm run diagnose` | Explains the last call: events, call legs, webhooks, Twilio alerts |
| `npm run reconcile` | Clears calls stuck as "active" after the server was killed mid-call (also runs at startup) |
| `npm run traceback` | Answers a traceback request: finds a call by its numbers and time, and shows who it was for, what authorised it and the consent evidence |

Using Claude Code? The repo ships skills for setup, domain updates, call diagnosis, tracebacks and a smoke test (`.claude/skills/`), plus a `CLAUDE.md`.

**Building this into your own product with a coding agent?** The repo also ships a Claude Code plugin of *build* skills ([plugin/](plugin/README.md)): onboarding, caller ID, conference calls, bridging, guard rails and traceback. **[docs/building-with-skills.md](docs/building-with-skills.md)** walks through building a fresh repo with them:

```
/plugin install consumer-ai-agent --marketplace twilio-samples/consumer-ai-agent-blueprint
```

**[docs/quickstart.md](docs/quickstart.md)** has the full walkthrough, including the curl steps an AI platform would use.

## Documentation

**Dashboard:** [docs/dashboard.md](docs/dashboard.md)

**Services** (how each one works):
- [Conference calls](docs/services/conference-calls.md): the call flow, the AI leg, retries, answering machines
- [Outbound calls](docs/services/outbound-calls.md): placing calls, AMD, status callbacks
- [Agent tools](docs/services/agent-tools.md): `bridge_primary_user`, `end_call`, `leave_call` for an LLM
- [Onboarding](docs/onboarding/README.md): API · [checks](docs/onboarding/checks.md) · [data model](docs/onboarding/data-model.md)
- [Caller ID](docs/caller-id/README.md) (the four scenarios): [selection](docs/caller-id/selection.md) · [on behalf of](docs/caller-id/on-behalf-of.md) · [release](docs/caller-id/release.md) · [routing](docs/caller-id/routing.md) · [bridge](docs/caller-id/bridge.md) · [data model](docs/caller-id/data-model.md)

**Concepts** (the shared mechanics):
- [Security](docs/concepts/security.md): Twilio signatures, API keys, personal data
- [Call context](docs/concepts/call-context.md): how per-call data reaches the AI
- [Storage](docs/concepts/storage.md): SQLite, migrations, the in-memory cache
- [Logging](docs/concepts/logging.md)
- [Traceback](docs/concepts/traceback.md): answering "who originated this call?", and what's kept to do it
- [Extending](docs/concepts/extending.md): every hook and how to add routes

**Reference:**
- [Quickstart](docs/quickstart.md) · [Build your own app with the skills](docs/building-with-skills.md) · [Configuration](docs/configuration.md) · [Provisioning](docs/provisioning.md) · [Twilio approvals](docs/twilio-approvals.md) · [TODO](docs/todo.md)

## Demo limits

- Single process: SQLite, the in-memory call cache and the lease sweeper don't share state across nodes.
- No LLM: the agent replies with a fixed placeholder message (and can bridge the user in on request). Replace it in `src/index.ts`.
- Device Intelligence isn't implemented.
- Bridging the user into a call needs an approved Trust Hub Business Profile; see [Twilio approvals](docs/twilio-approvals.md#voice-concurrency-required-for-bridging).
- Scenario 1 (the user's own number) has verification throughput limits (voice 20 CPS shared; SMS 4 a minute per subaccount): talk to your Twilio account team before relying on it at volume. See [Twilio approvals](docs/twilio-approvals.md#verified-caller-id-throughput-scenario-1).

## License

[MIT](LICENSE), Copyright 2026 Twilio Inc. See [CONTRIBUTING.md](CONTRIBUTING.md) to contribute, [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) for the code of conduct and [SECURITY.md](SECURITY.md) to report a security problem.

The dashboard loads React, React DOM and htm (all MIT) from esm.sh at runtime; they aren't copied into this repository.
