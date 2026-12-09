# consumer-ai-agent (Claude Code plugin)

Skills that teach a coding agent to **build** the pieces of a consumer AI agent on Twilio inside *your* codebase. They're drawn from this repo, which stays the working reference implementation they're tested against.

| Skill | Builds |
|---|---|
| `consumer-ai-onboarding` | The OTP possession check, line type, the optional SIM swap tier and identity match signal, check statuses, expiry, re-onboarding, deletion, personal-data rules |
| `consumer-ai-caller-id` | Caller-ID selection across four scenarios (the user's own verified number, leased, shared one-way, dedicated), callback routing, call-time checks, release and revocation, the TCPA destination check |
| `consumer-ai-conference-calls` | Every call in a conference with the AI as a ConversationRelay participant: legs, context across legs, the two CallSids, retries, AMD, greetings, `end_call` and `leave_call` |
| `consumer-ai-bridge-user` | Bringing the user into a live call: the tool contract, caller ID per scenario, both failure signals, Trust Hub concurrency (10004), the hand-over |
| `consumer-ai-calling-guardrails` | A review checklist: AI disclosure, recording consent, TCPA, authority, destination vetting, AMD, number trust, abuse controls, audit |
| `consumer-ai-traceback` | What to store to answer a traceback request, how to find a call, what the answer contains, retention |

They reference each other by name: onboarding feeds caller ID; caller ID's selection drives the conference call; bridging needs a conference call; guard rails and traceback cut across all of them.

**Before you rely on scenario 1 (the user's own number) at volume,** talk to your Twilio account team: verification throughput is limited (voice 20 CPS on a shared account; SMS 4 attempts a minute per subaccount). See [the guide's account-team checklist](../docs/building-with-skills.md#talk-to-your-twilio-account-team-before-launch).

**Building a fresh repo with these?** Follow [docs/building-with-skills.md](../docs/building-with-skills.md): install, the build order with a prompt for each step, testing without spending money, the Twilio resources to create, and a real smoke test.

## Install

```
/plugin install consumer-ai-agent --marketplace twilio-samples/consumer-ai-agent-blueprint
```

Older Claude Code: `/plugin marketplace add twilio-samples/consumer-ai-agent-blueprint`, then `/plugin install consumer-ai-agent@consumer-ai-agent-blueprint`.

## Try it locally

```bash
claude --plugin-dir ./plugin          # from a clone of this repo
claude plugin validate ./plugin
```

Skills load when relevant, or invoke one directly: `/consumer-ai-agent:consumer-ai-caller-id`.

## Writing a skill here

- **Self-contained:** it must work in an empty project. Put the patterns, rules and code it needs in the skill folder (`SKILL.md`, plus supporting files the agent opens on demand), and link to this repo on GitHub only as the full example.
- **Keep it in step with the code:** when a change here alters a rule or a gotcha a skill teaches, update the skill in the same commit.
- **Not to be confused with `.claude/skills/`:** those are *operating* skills for running this repo (setup, diagnose, traceback). These are *build* skills for other codebases.
