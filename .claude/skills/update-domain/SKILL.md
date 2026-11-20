---
name: update-domain
description: Re-point every Twilio webhook (TwiML App, main number, pool and dedicated numbers) at a new public domain after the tunnel restarts. Use when calls stop reaching the app, Twilio shows 404/502 webhook errors, or the user says their ngrok URL changed.
---

# Update the public domain

Free ngrok tunnels get a new hostname on every restart. Twilio keeps calling the old one, so calls fail until every webhook is re-pointed.

1. Make sure the new tunnel is running: `curl -s http://127.0.0.1:4040/api/tunnels` (or ask the user for the new host).
2. Run `npm run update-domain -- --yes`. It uses the running tunnel's host. If the user gave you a different host, have them run `npm run update-domain` themselves and type it.
   It updates the TwiML App, the main number, and every active pool and dedicated number, then saves `TWILIO_VOICE_PUBLIC_DOMAIN` to `.env`.
3. **Restart the server** (it reads `.env` at startup).
4. `npm run doctor` to confirm everything points at the new domain.

This makes no purchases; it only updates URLs on numbers the app already owns.
