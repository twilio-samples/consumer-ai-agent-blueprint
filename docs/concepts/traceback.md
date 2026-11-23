# Traceback

A traceback request (from a carrier or the industry traceback group) asks you to show who originated a call, and on whose behalf. It usually gives you the **calling number, the called number and a time**, and sometimes a CallSid. This app keeps enough to answer it: who the AI was acting for, what authorised the call, the user's consent evidence, and what happened on the call.

- **Dashboard:** **Audit → Traceback**. Search by CallSid, or by numbers plus a time (in your local time).
- **CLI:** `npm run traceback -- --from <number> --to <number> --at <time> [--window <minutes>] [--json]`, or `npm run traceback -- CA…`.
- **API:** `GET /dashboard/api/traceback?from=&to=&at=&window=` or `?callSid=` (API key required).
- **Code:** `src/custom-routes/dashboard/.utils/traceback.ts`. Read-only; it only reads the local database.

## Finding the call

| Search by | Matches |
|---|---|
| A CallSid | Any leg: the business leg, the AI leg, or a bridge leg. All lead to the same call |
| `from` / `to` / `at` | Outbound dials (caller ID → business), inbound calls, and bridge legs (our number → the user's phone), within `window` minutes of `at` (default 30). Either number can be left out. Loose formats such as `(312) 555-0123` are fine |

- **Give `--at` a timezone** (e.g. `2026-11-20T15:04:00Z`). The dashboard converts its local-time input for you.
- **Twilio's own records** for the same call (legs, durations, webhooks, alerts): `npm run diagnose -- <CallSid>`.

## What a traceback answer contains

| Section | From | Shows |
|---|---|---|
| The call | `outbound_call_attempts`, `events` | Direction, from → to, start time, final status, the attempt, and its **purpose** (what it was for: the selection's, or the lease's for a callback) |
| Authorised by | `caller_id_selections` | The selection: scenario, caller ID, the authority decision and its reasons, the [destination line type](../caller-id/selection.md#destination-line-type-tcpa), and any revocation |
| Acting for | Selection snapshot, else `onboarding_users` | The user (`externalCustomerId`, which maps to your own customer record) and their consent evidence: terms version and acceptance time, when and how OTP possession was approved (with the Verify SID), and when they onboarded |
| Lease | `leases` | Scenario 2: the lease |
| Timeline | `events` | Every event on the call, including the bridge and agent tools. The `call.received` event also carries the destination line type and flags (e.g. `destination_is_mobile`) |

**Inbound calls** (a business calling back) have no selection of their own. For a scenario 2 callback, the consent snapshot comes from the selection that granted the lease (`leases.selection_id`); calls to a dedicated or main number fall back to the current record.

## Consent evidence survives user deletion

Deleting a user removes their onboarding record, but traceback requests can arrive months later. So every selection **snapshots the consent evidence** in its authority signals (`authority.signals.consent`) when the call is authorised:

- `termsVersion`, `termsAcceptedAt`, `onboardedAt`
- `possessionApprovedAt`, `possessionChannel`, `verificationSid`

There's no raw personal data: the user's phone number isn't copied. `consentSource` in the answer says where the evidence came from:

| `consentSource` | Meaning |
|---|---|
| `selection_snapshot` | Taken when the call was authorised (every selection made since snapshots were added) |
| `current_record` | No snapshot to read (an older selection, or a callback on a lease granted before migration 11); read from the user's current onboarding record instead |
| `none` | An older selection, and the user has since been deleted |

## Retention

- **Nothing is deleted automatically.** Selections, call attempts and events stay when numbers are released or users are deleted.
- **Set a retention period** that meets your traceback and privacy obligations, and purge older rows yourself. Production storage should be shared and encrypted at rest ([storage.md](storage.md#going-to-production)).
- **Not covered here:** call recordings and transcripts. The app doesn't record calls; if you add recording, see [security.md](security.md#call-recording-and-transcription).
