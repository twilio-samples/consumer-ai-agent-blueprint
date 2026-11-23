# Consumer AI Agent blueprint

A Twilio Agent Connect (TAC, ConversationRelay) app for consumer AI agents that call businesses on a person's behalf: user onboarding (OTP + optional Lookup checks), caller-ID selection across four scenarios, conference-based calls, bridging the user in, and an operator dashboard. No LLM is connected; `onMessageReady` in `src/index.ts` is a placeholder with clearly fenced DEMO stand-ins.

## Commands

| Command | Does |
|---|---|
| `npm run setup` | Interactive one-time setup: only needs Account SID + Auth Token. Creates the API key, dashboard key, TwiML App, Verify Service, main number, pools, writes `.env`. Re-runnable. `-- --yes` accepts defaults (buys numbers) |
| `npm run doctor` | Read-only health check of `.env`, Twilio resources and the tunnel |
| `npm run update-domain` | Re-point every webhook after the tunnel's host changes |
| `npm run diagnose [-- CA...]` | Explain a call: app events + Twilio legs, webhooks, alerts |
| `npm run traceback -- --from … --to … --at …` (or `-- CA...`) | Answer a traceback request: who the call was for, what authorised it, consent evidence, timeline. Local database only |
| `npm run reconcile [-- --dry-run]` | Close calls still shown as active that Twilio says are over (also runs at server startup) |
| `npm run dev` | Run with tsx watch (restart after `.env` changes: it's read at startup) |
| `npm run build` / `npm start` | Compile to `dist/` (copies the dashboard app) and run it |
| `npx tsc --noEmit -p tsconfig.json` | Typecheck. There's no unit-test suite |

Skills in `.claude/skills/`: `setup`, `update-domain`, `diagnose-call`, `reconcile-calls`, `smoke-test`, `traceback`. These *operate* this repo.

`plugin/` is a Claude Code plugin (`consumer-ai-agent`, marketplace in `.claude-plugin/marketplace.json`) of *build* skills that teach a coding agent to rebuild these pieces in another codebase. They must stand alone (no repo-relative paths as if present). When a change alters a rule or gotcha a skill teaches, update the skill in the same commit. Check with `claude plugin validate ./plugin`.

## Layout and conventions

- `src/index.ts` wires TAC, Fastify, route auth, custom routes, the agent handler and the sweeper.
- `src/custom-routes/<feature>/` - one module per feature, registered in `src/custom-routes/index.ts`. One route per file; shared helpers in a `.utils/` folder next to them; route paths in `.utils/paths.ts`.
- **Route auth is declarative:** `config: { twilioWebhook: true }` (X-Twilio-Signature, query string included) or `config: { requireApiKey: true }` (`Authorization: Bearer $DASHBOARD_API_KEY`). Never add a route with neither.
- Agent tools (`bridge_primary_user`, `end_call`, `leave_call`) live in `custom-routes/functions/<name>/` and are listed in `src/agent/tools.ts`. Tools take only `conferenceName`; everything else is looked up server-side.
- The AI has **two CallSids**: `agentCallSid` (conference participant - use for participant updates) and `agentRelayCallSid` (TwiML App leg - the ConversationRelay session is keyed by it).
- Storage: SQLite (`node:sqlite`), **append-only migrations** in `src/db/migrations.ts` (never edit a shipped one). Per-call state in `src/cache/call-context-cache.ts`. Call lifecycle events via `recordEvent()` in `src/db/events.ts` (never throws).
- Dashboard: `src/custom-routes/dashboard/app/` - plain ES modules + htm, React from a CDN, no build. New files must be added to the allow-list in `dashboard/page.ts`.
- Scripts: `src/scripts/`, shared helpers in `src/scripts/.utils/` (prompts, `.env` merge, Twilio resources, webhooks, checks).
- Docs: `README.md` (overview) and `docs/` (one topic per file). Keep them in step with code changes. Use the README's terms: **user** (the consumer, `externalCustomerId`), **business** (its leg is labelled `customer`), **AI platform**. State each fact once and link to it rather than repeating it.
- Architecture diagram: `docs/diagrams/architecture-interactive.html` is the source (layout in `NODES`/`EDGES`, walk-throughs in `FLOWS`). `docs/diagrams/architecture-overview.png` is a 2x screenshot of its `#diagram` element opened with `#static`; regenerate it after changing the layout. The dashboard serves the same file at `/dashboard/architecture` (Guide > Architecture, opened with `?embed`), so there's nothing to copy.

## Safety

- **Don't spend money or touch real phones without asking:** buying/releasing numbers, placing calls, sending OTPs, `npm run setup -- --yes`.
- Never print or paste secrets (`TWILIO_AUTH_TOKEN`, `TWILIO_API_SECRET`). `.env` and its backups are owner-only and gitignored.
- Read-only Twilio queries (calls, conferences, Insights, alerts) are fine for diagnosis.
- Test against a copy of the database (`DB_PATH=/tmp/...`) or a fake Twilio client rather than the real account.
