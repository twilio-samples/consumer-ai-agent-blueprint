---
name: reconcile-calls
description: Clear calls that still show as active (dashboard tile, Audit > Active calls) after they've really ended - usually because the server was killed or crashed mid-call and never got the conference-end event. Use when the user says a call is "stuck", "still active", or the active-calls count looks wrong.
---

# Clear stuck "active" calls

The app counts a call as active from `call.received` until `conference.ended`. If the server dies mid-call, the end event never arrives.

1. See what would change (read-only): `npm run reconcile -- --dry-run`. It asks Twilio for each active call's real status.
2. Fix it: `npm run reconcile`.
   - Calls Twilio says are still live are **left alone**.
   - Finished calls (or ones Twilio doesn't know) get a closing `conference.ended` event with `data.source = "reconcile"`. Nothing is deleted; the events table is the audit trail.
   - Outbound call attempts get their final `call_status`.
3. Tell the user the dashboard updates on its next refresh.

The server also runs this automatically every time it starts, so a restart usually fixes it on its own. This only writes to the local database; it doesn't touch Twilio.

If a call is still live on Twilio but shouldn't be (e.g. the app dialled one of its own numbers and the two legs are stuck talking to each other), it won't be closed here: end it in the Twilio Console (Monitor > Calls > the call > Hang up) or ask the user before hanging it up through the API.
