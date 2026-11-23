# Dashboard

An operator UI at **`/dashboard`** for running the whole flow without curl: onboard a user, verify their OTP, make calls in any scenario, inspect what was recorded, release numbers, and delete users.

- **Open:** `https://<your-domain>/dashboard`. Sign in with `DASHBOARD_API_KEY`; it's kept for that browser tab only.
- **Code:** `src/custom-routes/dashboard/`
- **Refresh:** every 5 seconds while the tab is visible.

## What's on it

It opens on the **Guide** tab. Summary tiles sit above every tab.

### Tiles

| Tile | Shows |
|---|---|
| Verified caller IDs | Verified now; pending verification |
| Leased pool | Free numbers / total, numbers leased, active leases |
| One-way pool | Total; numbers used in the last 24h |
| Dedicated numbers | Numbers currently bought for users |
| Registered users | Total; Caller ID only / + SIM swap / expired / OTP approved |
| Peak concurrent leases (24h) | Highest number of simultaneous leases vs pool size: "how close to maxing out". Turns amber at 80%. A leased number holds one lease *per business*, so the pool can serve more leases than it has numbers; the number count is a simple ceiling |
| Active calls | Calls in progress right now (green when > 0) |
| Calls (24h) | Outbound placed, inbound, rejected, shared-number messages |

### Guide tab

Two sub-tabs:
- **How it works:** what the blueprint is for, and infographics of the flows (below).
- **Architecture:** the [interactive architecture page](diagrams/architecture-interactive.html), embedded. Pick a walk-through (onboarding, an outbound call, a callback, bridging, a traceback) and step through it. **Open full screen** opens it at `/dashboard/architecture`.

How it works:
- **Outbound:** onboard user → select caller ID → make call.
- **Callbacks, one per scenario:**
  - **1 · On behalf of:** goes straight to the user's own phone; Twilio isn't involved.
  - **2 · Leased:** forks on whether there's an active lease. A match goes to a conference with the agent; no match plays the shared-number notice.
  - **3 · One-way:** always the shared-number notice.
  - **4 · Dedicated:** always a conference with the agent.

### Management tab

Two sub-tabs: **Users** and **Pools**.

#### Users

| Action | Where | Calls |
|---|---|---|
| Onboard a user | **+ Onboard user** | `POST /onboarding/new-user`, then opens Verify |
| Enter / resend the OTP | **Verify** (only while OTP isn't approved) | `POST /onboarding/verify-otp`, `/resend-otp` |
| Make a call | **Call** → pick scenario → fields for that scenario | `POST /caller-id/selection` then `POST /functions/place-outbound-call` |
| Call again | Expand the row → **Call again** on a selection | `PATCH /caller-id/selection/:id/greetings` (if edited), then `POST /functions/place-outbound-call` |
| Update a user | **Edit** (prefilled) | `POST /onboarding/new-user` |
| Release a number | Expand the row → **Release** | `POST /caller-id/release` |
| Delete a user | **Delete** | `DELETE /onboarding/users/:id` |

- **Onboarding** defaults to **Caller ID only** (OTP + line type). The identity match fields only appear for the SIM swap tier, collapsed, and are optional.
- **Phone numbers** can be typed loosely: `(312) 555-0123` or `312-555-0123` is fine for US numbers. The field shows the E.164 number that will be sent.
- **Onboarding an existing ID** shows a warning, because it **updates** that user: a tier change or an expired record resets the expiry, and an approved OTP is kept only if the phone number is unchanged and the record hasn't expired.
- **Rows expand** to show the remaining check details, everything the user holds (leases, dedicated number, verified caller ID), and their still-usable selections. A selection's **Expires** is when it can no longer place calls: its number's expiry (one-way: 24h after it was made), capped at the user's onboarding expiry ([details](services/outbound-calls.md#selection-checks)).
- **Call again** reuses the selection (same caller ID, same business) and loads its stored greetings to edit. Other parameters aren't stored, so set them again if you need them. The server still checks the selection, so an expired selection or a released lease returns an error.
- **Twilio error codes** from the onboarding checks show as red `error NNNNN` badges. Hover for the meaning and a link to Twilio's error page. The meanings live in `app/lib/twilio-errors.js`; add new codes there.
- **Calls are disabled** for users whose onboarding has expired; re-onboard them first.

**Make-call fields:**

| Scenario | Fields |
|---|---|
| 1 · On behalf of | Business phone number, purpose |
| 2 · Business two-way with proxy | Business phone number, purpose, lease length |
| 3 · Business one-way | Business phone number, purpose |
| 4 · Unique | Business phone number, purpose |

**Purpose** is optional: what the call is for. It's shown on the selection's row, in Call again, in Audit and in Traceback ([selection.md](caller-id/selection.md#post-caller-idselection)).

Plus, for every scenario:
- **Outbound welcome greeting:** what the AI says when the call connects. Starts blank, and **blank means silent**: the AI waits for the other side to speak, which suits a queue or IVR that answers first.
- **Inbound welcome greeting** (scenarios 2 and 4): what the AI says when the business calls back. Pre-filled with "Hello, you've reached an AI Agent acting on behalf of a consumer, how can I help you?" (a dashboard default only; API callers that don't send one get TAC's default).
- **Other parameters:** `key=value` lines passed to the call context, e.g. `language=es-ES`.
- How greetings are stored and which one wins: [caller-id/selection.md](caller-id/selection.md#welcome-greetings).

**Mobile destinations:** if the business number is a mobile, the default `warn` mode stops **before dialling**: the modal shows a TCPA warning with **Don't call** or **Call anyway**. Not calling keeps the selection. Flagged selections carry an amber **mobile** pill next to **Call again** on the user's row; **Call again** on one shows the same warning, and its button reads **Call anyway**. In `deny` mode the selection is refused instead. See [destination line type](caller-id/selection.md#destination-line-type-tcpa).

**Scenario 1, first time:** the modal shows the verification code and waits. Answer Twilio's call, enter the code, then press **I've completed the call — continue**.

#### Pools

The leased pool and the one-way pool, side by side.

| Action | Where | Calls |
|---|---|---|
| Add numbers | **+ Add numbers** on a pool → how many (default 1), country (default US), optional area code, number contains, state, city → **Preview** or **Buy** | `POST /provisioning/pools/:pool/numbers` |
| Deactivate numbers | Tick free numbers → **Deactivate** → confirm | `POST /provisioning/pools/:pool/numbers/deactivate` |

- **Numbers in use can't be ticked.** They show **in use** and why (e.g. "1 active lease", "on a call", "1 usable selection"). The server checks again before releasing anything.
- **Deactivate** releases the number from your Twilio account, so billing stops. It can't be undone.
- Dedicated numbers (scenario 4) aren't pooled: release them from a user in **Users**.
- API details: [provisioning.md](provisioning.md#number-pools).

### Audit tab

| View | Source | Shows |
|---|---|---|
| Active calls | `events` | Calls received with no end event yet, including lease callbacks |
| Active leases | `leases` | Who holds which leased number, for which business, until when; **Release** button |
| Caller-ID selections | `caller_id_selections` | Every decision: granted, denied, error, pending verification, released. Click a row for the authority details. |
| Outbound attempts | `outbound_call_attempts` | Every place-call: placed, rejected or error, and its latest call status |
| Events | `events` | The lifecycle log. Filter by type, user or conference. Click a call ID to see that call's timeline. |
| Traceback | all of the above | Find a call by CallSid, or by numbers and a time; shows who it was for, what authorised it, the consent evidence and the timeline ([traceback.md](concepts/traceback.md)) |

## How it's built

```
src/custom-routes/dashboard/
  index.ts            registers the routes below
  page.ts             GET /dashboard, /dashboard/app/*   (public; allow-listed files only),
                      /dashboard/architecture            (public; serves docs/diagrams/architecture-interactive.html)
  stats.ts            GET /dashboard/api/stats           (tiles)
  users.ts            GET /dashboard/api/users           (management rows)
  audit.ts            GET /dashboard/api/audit/{selections,calls,leases,events}, /dashboard/api/calls/active,
                      /dashboard/api/traceback
  .utils/
    paths.ts          route paths
    queries.ts        read-only reporting SQL
    peak-leases.ts    peak-concurrent-leases calculation
    traceback.ts      traceback search and join (also used by npm run traceback)
  app/                the React app: plain ES modules, no build
    index.html, main.js, styles.css
    lib/              api.js (client), hooks.js (polling, actions), ui.js (htm + primitives), format.js
    components/       AuthGate, Tiles, Modal
    tabs/             GuideTab, ManagementTab, AuditTab, TracebackView
    management/       UsersView (Users sub-tab), UserRow, AddUserModal, VerifyOtpModal, MakeCallModal,
                      CallAgainModal, CallParamsFields, DestinationWarning; PoolsView (Pools sub-tab), PoolList,
                      AddPoolNumbersModal
```

- **No build step:** React 18 and [htm](https://github.com/developit/htm) (JSX-like tagged templates) load from `esm.sh` through an import map. Editing a file and refreshing the browser is enough.
- **Reads** go through `/dashboard/api/*`, read-only and API-key protected.
- **Writes** go through the **real product endpoints**, so the dashboard exercises exactly what an AI integration would.
- **The page and asset files are public** but contain no data. Only files listed in `page.ts` (`ALLOWED`) are served; **add new app files there**.
- **`npm run build`** copies `app/` into `dist/`, so `npm start` serves it too.

## Limits

- **Needs internet access** in the browser, to load React from the CDN.
- **Single process:** like the rest of the demo, the numbers come from the local SQLite database.
- **Active calls** are derived from events. A call whose `conference-end` webhook never arrived (e.g. the server was killed mid-call) stays "active" for up to 4 hours, unless reconciled: the server checks these against Twilio at startup, and `npm run reconcile` does it on demand.
