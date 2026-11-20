---
name: setup
description: Set up this repo from scratch (or repair a setup) - checks Node and the tunnel, runs npm run setup to provision every Twilio resource and write .env, then verifies with npm run doctor. Use when someone clones the repo, asks to "get this running", or the server fails to start with a missing environment variable.
---

# Set up the Consumer AI Agent blueprint

The only things the user has to provide are their **Twilio Account SID and Auth Token** (Console > Account info). `npm run setup` does everything else: API key, dashboard key, TwiML App, Verify Service, main number, number pools, webhooks, and `.env`.

## 1. Prerequisites (check, don't install silently)

- `node --version` must be **22.13 or newer**. If not, stop and tell the user.
- `npm install` if `node_modules/` is missing.
- **A public HTTPS tunnel to port 8000.** The app never starts or manages it. Check whether one is running: `curl -s http://127.0.0.1:4040/api/tunnels`. If nothing answers, ask the user to start one in their own terminal (e.g. `ngrok http 8000`) and wait for them.

## 2. Run setup

`npm run setup` is interactive (Enter accepts each default), and you can't type into its prompts. Choose:

- **Default: the user runs it.** Ask them to run `npm run setup` in their terminal. It asks for the SID and Auth Token (hidden as they type), the tunnel domain (pre-filled from the running tunnel), a brand name, which number to use, and how many pool numbers to buy.
- **Unattended (only if the user agrees):** if `TWILIO_ACCOUNT_SID` and `TWILIO_AUTH_TOKEN` are already in `.env`, you can run `npm run setup -- --yes`. That accepts every default, which **buys numbers**: a main number if none is free, and pools topped up to 2 leased + 1 one-way (about $1.15/month each in the US). **Confirm the cost with the user before running it.** Never ask the user to paste their Auth Token into the chat.

Setup is safe to re-run: it reuses what exists and never re-points a number another app uses (e.g. a Flex/Studio number) without asking.

## 3. Verify

- `npm run doctor` - every line should be ✓. "Server reachable via tunnel" is a warning until the server runs.
- Start the server: `npm run dev` (in the background, or ask the user to run it). It reads `.env` at startup, so restart it after setup.
- `npm run doctor` again: "Server reachable via tunnel" should now be ✓.
- Tell the user: open `https://<TWILIO_VOICE_PUBLIC_DOMAIN>/dashboard` and sign in with `DASHBOARD_API_KEY` from `.env`. The setup output also prints both.

## If something fails

| Symptom | Fix |
|---|---|
| "Twilio rejected those credentials" | Wrong SID or Auth Token; re-run setup |
| A number "currently goes to a Studio Flow / another app" | Setup asks before re-pointing it. Pick another number or buy one |
| Pool purchase fails on a trial account | Trial accounts can only own one number; upgrade the account, then add numbers on the dashboard Pools tab |
| Doctor: webhooks point at an old domain | The tunnel restarted: use the `update-domain` skill |

Full walkthrough for humans: `docs/quickstart.md`.
