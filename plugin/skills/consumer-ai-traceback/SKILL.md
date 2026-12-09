---
name: consumer-ai-traceback
description: Make a consumer AI calling product traceback-ready - store what's needed to answer "who originated this call, for whom, on what authority, and why?" when a carrier or the industry traceback group asks, usually months later and with only the calling number, called number and time. Covers the events table and event names, the consent snapshot that survives user deletion, the call's purpose, finding a call from a request (numbers plus time window, or any leg's CallSid), the answer's shape, and retention. Use when building audit storage for AI calls placed on users' behalf, or answering a traceback request.
---

# Traceback readiness for AI calls

A **traceback request** asks you to show who originated a call and on whose behalf. It usually gives you the **calling number, the called number and a time**, sometimes a CallSid, and it can arrive months after the call, after the user has left. Answering it well comes down to what you stored at the time.

Reference implementation: https://github.com/twilio-samples/consumer-ai-agent-blueprint (`src/custom-routes/dashboard/.utils/traceback.ts`, `src/scripts/traceback.ts`). The tables for decisions and dial attempts are in the `consumer-ai-caller-id` skill's `schema.sql` (`caller_id_selections`, `outbound_call_attempts`, `leases`); this skill adds `events`.

## Store this at the time (it can't be rebuilt later)

| Record | When | Must hold |
|---|---|---|
| **Caller-ID decision** (`caller_id_selections`) | Every request, **denials included** | Your user ID, scenario, destination, the caller ID handed out, `purpose`, and `authority` JSON (below) |
| **Dial attempt** (`outbound_call_attempts`) | Every place-call, including rejections and errors | The selection, caller ID, destination, outcome, CallSid, final status |
| **Call events** (`events`) | Each step of the call | Type, time, **the leg's CallSid**, **the conference name** (one ID per call: the business leg's CallSid), the numbers **on that leg**, and the user, lease and selection when known |

```sql
CREATE TABLE events (
  event_id        TEXT PRIMARY KEY,
  type            TEXT NOT NULL,
  occurred_at     TEXT NOT NULL,             -- ISO-8601 UTC in ONE format everywhere (e.g. 2026-11-20T15:04:05.123Z):
                                             -- the window queries compare strings (attempts' created_at too)
  call_sid        TEXT,                      -- the leg this event is about
  conference_name TEXT,                      -- groups one call's events
  user_id TEXT, direction TEXT, from_number TEXT, to_number TEXT, lease_id TEXT, selection_id TEXT,
  data            TEXT NOT NULL DEFAULT '{}' -- JSON: status, reason, label, destination flags...
);
CREATE INDEX events_conference ON events (conference_name, occurred_at);
CREATE INDEX events_call_sid   ON events (call_sid);
CREATE INDEX events_legs       ON events (type, occurred_at);
CREATE INDEX attempts_created  ON outbound_call_attempts (created_at);   -- after the caller-ID schema
-- leases.selection_id (in the caller-ID schema): the selection that last granted the lease, so a callback reaches its consent snapshot
```

**Event names** (the reference's set): `call.received` (the answer webhook ran for the business leg; store the user, lease and selection on it, and the destination line type for outbound calls; for a lease callback, the lease's `selection_id`), `call.status` (each outbound status callback), `call.static_message`, `call.answering_machine`, `conference.started`, `conference.participant_joined`, `conference.participant_left`, `conference.ended`, `agent.add_attempted`, `agent.add_failed`, `agent.connected`, `agent.ended_call`, `agent.left_call`, `bridge.requested` (with the **bridge leg's own** CallSid and from/to: your number → the user's phone), `bridge.failed`.

**`authority` JSON on each selection:**

```json
{ "allowed": true, "reasons": ["destination_is_mobile"],
  "signals": {
    "tier": "caller-id-only", "possession": "approved",
    "destination": { "mode": "warn", "source": "lookup", "lineType": "mobile", "checkedAt": "…" },
    "consent": { "termsVersion": "2026-10-01", "termsAcceptedAt": "…", "onboardedAt": "…",
                 "possessionApprovedAt": "…", "possessionChannel": "sms", "verificationSid": "VE…" } } }
```

**The consent snapshot** is copied from onboarding when the call is authorised. It contains no raw personal data: the user's phone number isn't needed, since your user ID maps to your own customer record. (The `bridge.requested` event does hold the user's phone number, as the bridge leg's `to_number`; it survives deletion with the other events, so cover it in your retention policy.) The **current record** used as a fallback is your onboarding record (see the `consumer-ai-onboarding` skill), read with the same keys as the snapshot. **Why a snapshot:** deleting a user removes their onboarding record, so without a copy the evidence goes with them. Keep selections, attempts and events when users are deleted or numbers are released, and record the user ID on `call.received`, since a dedicated number's owner is cleared when it's retired.

## Find the call from what the request gives you

| Request gives | Search |
|---|---|
| A CallSid | `events.call_sid` or `events.conference_name` (any leg: business, AI or bridged user), or `outbound_call_attempts.call_sid` (a dial that failed before any event) → the conference name → the whole call |
| Calling and/or called number + time | Calls that **started** within a window (default ± 30 min) across all three kinds of leg: **outbound dials** (caller ID → destination), **inbound calls** (business → your number) and **bridge legs** (your number → the user's phone). One number may be omitted, **but not both**. Keep the matches closest to the requested time, capped (e.g. 20), and say when results were cut |

- **Normalise numbers** (`(312) 555-0123` → `+13125550123`).
- **Be explicit about time zones:** requests often use local time, and your records are UTC. Refuse a time without an offset or zone, rather than guessing.
- **Attempt times are when you dialled,** a second or so before Twilio's start time. That's well inside the window.

```sql
-- Outbound dials near the time
SELECT call_sid FROM outbound_call_attempts
WHERE call_sid IS NOT NULL AND created_at BETWEEN :since AND :until
  AND (:from IS NULL OR caller_id = :from) AND (:to IS NULL OR destination = :to);
-- Inbound calls and bridge legs, by the numbers on the leg
SELECT DISTINCT conference_name FROM events
WHERE type IN ('call.received', 'bridge.requested') AND occurred_at BETWEEN :since AND :until
  AND (:from IS NULL OR from_number = :from) AND (:to IS NULL OR to_number = :to);
-- From any leg's CallSid
SELECT DISTINCT conference_name FROM events WHERE call_sid = :sid OR conference_name = :sid;
```

Then, per conference name: the attempt (`call_sid` = conference name), then the selection (the attempt's `selection_id`, else `call.received.selection_id`), then the user (the selection's, else `call.received.user_id`), then the lease (the selection's `lease_id`, else `call.received.lease_id` for a callback), then the events ordered by `occurred_at`.

## The answer, per matching call

```json
{ "callSid": "CA…", "direction": "outbound", "from": "+1…", "to": "+1…", "startedAt": "…", "finalStatus": "completed",
  "purpose": "quote for gutter cleaning",
  "attempt":   { "attemptId": "OC…", "outcome": "placed" },
  "selection": { "selectionId": "CS…", "type": "business-with-proxy", "createdAt": "…", "callerId": "+1…",
                 "allowed": true, "reasons": [], "destinationCheck": { "lineType": "tollFree" }, "revokedAt": null },
  "user":      { "userId": "u_123", "stillOnboarded": false, "consent": { … }, "consentSource": "selection_snapshot" },
  "lease":     { "leaseId": "LS…", "businessNumber": "+1…" },
  "timeline":  [ { "occurredAt": "…", "type": "call.received", "callSid": "CA…", "data": { … } } ] }
```

- **`purpose`:** the selection's, or the lease's for a business calling back. Absent for calls to a dedicated or main number.
- **`consentSource`:** `selection_snapshot`; `current_record` (no snapshot: an old selection, or an **inbound** call, which has no selection; mark this as "as it is now", not "as it was then"); or `none` (no snapshot, and the user has since been deleted).
- **`startedAt`:** the attempt time for outbound calls, else the first event.
- **`finalStatus`:** the attempt's latest status for outbound calls; for inbound calls, `completed` once the timeline has `conference.ended` (or `call.static_message` / `call.answering_machine` for calls that never reached a conference), else `in-progress`.
- **A lease callback's consent:** reach the snapshot through the lease's `selection_id`; without it, it falls back to `current_record`.

Offer it as JSON (to attach to a response) and as a readable view (CLI or dashboard). Keep it **read-only** (open the database read-only if you can), behind your own auth: it names users and their consent records.

## Retention

- **Nothing in these tables should be deleted automatically** by releases or account deletion. Set a retention period that meets your traceback and privacy obligations (see the `consumer-ai-calling-guardrails` skill on deletion rights), and purge older rows with a scheduled job.
- **For production,** use shared storage, encrypted at rest.
