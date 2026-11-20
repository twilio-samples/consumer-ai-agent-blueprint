# Dashboard

An operator UI at **`/dashboard`** for running the whole flow without curl: onboard a user, verify their OTP, make calls in any scenario, inspect what was recorded, release numbers, and delete users.

- **Open:** `https://<your-domain>/dashboard`. Sign in with `DASHBOARD_API_KEY`; it's kept for that browser tab only.
- **Code:** `src/custom-routes/dashboard/`
- **Refresh:** every 5 seconds while the tab is visible.

## What's on it

### Tiles

| Tile | Shows |
|---|---|
| Registered users | Total; Caller ID only / + SIM swap / expired / OTP approved |
| Leased pool | Free numbers / total, numbers leased, active leases |
| Peak concurrent leases (24h) | Highest number of simultaneous leases vs pool size: "how close to maxing out". Turns amber at 80%. |
| One-way pool | Total; numbers used in the last 24h |
| Dedicated numbers | Numbers currently bought for users |
| Verified caller IDs | Verified now; pending verification |
| Active calls | Calls in progress right now (green when > 0) |
| Calls (24h) | Outbound placed, inbound, rejected, shared-number messages |

- **Capacity:** a leased number can hold one lease *per business*, so the pool can serve more leases than it has numbers. The peak tile compares against the number count as a simple ceiling.

### Guide tab

Infographics of the flows:
- **Outbound:** onboard user → select caller ID → make call.
- **Inbound, one per scenario except 1:**
  - **2 · Leased:** the call forks on whether there's an active lease. A match goes to a conference with the agent; no match plays the shared-number notice.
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
| Update a user | **Edit** (prefilled) | `POST /onboarding/new-user` |
| Release a number | Expand the row → **Release** | `POST /caller-id/release` |
| Delete a user | **Delete** | `DELETE /onboarding/users/:id` |

- **Rows expand** to show the remaining check details, plus sub-rows for everything the user currently holds (leases, dedicated number, verified caller ID) and their still-usable caller-ID selections. A selection's **Expires** is when it can no longer place calls (`CALLER_ID_SELECTION_MAX_AGE_SECONDS` after it was made). Each selection has a **Call again** button: it places another call on that selection (same caller ID, same business) via `POST /functions/place-outbound-call`, without making a new selection. The selection's outbound and inbound greetings are loaded for you to edit; changes are saved back to the selection (and the inbound one to its lease or dedicated number) before the call is placed. Other parameters aren't stored, so set them again if you need them. The server still checks the selection, so an expired selection or a released lease returns an error instead of calling.
- **Twilio error codes** returned by the onboarding checks (OTP, identity match, SIM swap) show as red `error NNNNN` badges. Hover over one for what it means and a link to Twilio's error page. The meanings live in `app/lib/twilio-errors.js`; add a code there if a new one turns up.
- **Calls are disabled** for users whose onboarding has expired; re-onboard them first.
- **Existing IDs:** onboarding one that already exists shows a warning, because it **updates** that user:
  - a tier change or an expired record resets the expiry
  - an approved OTP is kept only if the phone number is unchanged and the record hasn't expired

#### Make-call fields per scenario

| Scenario | Fields |
|---|---|
| 1 · On behalf of | Business phone number |
| 2 · Business with proxy | Business phone number, lease length, purpose |
| 3 · Business one-way | Business phone number |
| 4 · Unique | Business phone number |

#### Pools

The leased pool and the one-way pool, side by side.

| Action | Where | Calls |
|---|---|---|
| Add numbers | **+ Add numbers** on a pool → how many (default 1), country (default US), optional area code, number contains, state, city → **Preview** or **Buy** | `POST /provisioning/pools/:pool/numbers` |
| Deactivate numbers | Tick free numbers → **Deactivate** → confirm | `POST /provisioning/pools/:pool/numbers/deactivate` |

- **Numbers in use can't be ticked.** They show **in use** and why (e.g. "1 active lease", "on a call", "1 usable selection"). The server checks again before releasing anything.
- **Deactivate** releases the number from your Twilio account, so billing stops. It can't be undone.
- Dedicated numbers (scenario 4) aren't pooled: release them from a user in **Users**.
- See [provisioning.md](provisioning.md#api-provisioning) for the API.

- **Every scenario also has:**
  - **Outbound welcome greeting:** what the AI says when this call connects
  - **Inbound welcome greeting** (scenarios 2 and 4 only): what the AI says when the business calls this number back. Pre-filled with "Hello, you've reached an AI Agent acting on behalf of a consumer, how can I help you?" (dashboard only; API callers that don't send one get TAC's default)
  - The outbound one starts blank, and **blank means silent**: the AI waits for the other side to speak first. That's useful when a queue or IVR answers before a person does. Blank is sent as `""`, which overrides TAC's default greeting. Both are stored on the selection; see [caller-id/selection.md](caller-id/selection.md#welcome-greetings)
  - **Other parameters:** `key=value` lines passed to the call context, e.g. `language=es-ES`
- **Scenario 1, first time:** the modal shows the verification code and waits. Answer Twilio's call, enter the code, then press **I've completed the call — continue**.

### Audit tab

| View | Source | Shows |
|---|---|---|
| Active calls | `events` | Calls received with no end event yet, including lease callbacks |
| Active leases | `leases` | Who holds which leased number, for which business, until when; **Release** button |
| Caller-ID selections | `caller_id_selections` | Every decision: granted, denied, error, pending verification, released. Click a row for the authority details. |
| Outbound attempts | `outbound_call_attempts` | Every place-call: placed, rejected or error, and its latest call status |
| Events | `events` | The lifecycle log. Filter by type, customer or conference. Click a call ID to see that call's timeline. |

## How it's built

```
src/custom-routes/dashboard/
  index.ts            registers the routes below
  page.ts             GET /dashboard, /dashboard/app/*   (public; allow-listed files only)
  stats.ts            GET /dashboard/api/stats           (tiles)
  users.ts            GET /dashboard/api/users           (management rows)
  audit.ts            GET /dashboard/api/audit/{selections,calls,leases,events}, /dashboard/api/calls/active
  .utils/
    paths.ts          route paths
    queries.ts        read-only reporting SQL
    peak-leases.ts    peak-concurrent-leases calculation
  app/                the React app: plain ES modules, no build
    index.html, main.js, styles.css
    lib/              api.js (client), hooks.js (polling, actions), ui.js (htm + primitives), format.js
    components/       AuthGate, Tiles, Modal
    tabs/             GuideTab, ManagementTab, AuditTab
    management/       UsersView (Users sub-tab), UserRow, AddUserModal, VerifyOtpModal, MakeCallModal,
                      CallAgainModal, CallParamsFields; PoolsView (Pools sub-tab), PoolList, AddPoolNumbersModal
```

- **No build step:** React 18 and [htm](https://github.com/developit/htm) (JSX-like tagged templates) load from `esm.sh` through an import map. Editing a file and refreshing the browser is enough.
- **Reads** go through `/dashboard/api/*`, read-only and API-key protected.
- **Writes** go through the **real product endpoints**, so the dashboard exercises exactly what an AI integration would.
- **The page and asset files are public** but contain no data. Only files listed in `page.ts` (`ALLOWED`) are served; **add new app files there**.
- **`npm run build`** copies `app/` into `dist/`, so `npm start` serves it too.

## Limits

- **Needs internet access** in the browser, to load React from the CDN.
- **Single process:** like the rest of the demo, the numbers come from the local SQLite database.
- **Active calls** are derived from events. A call whose `conference-end` webhook never arrived (e.g. the server was killed mid-call) would stay "active" for up to 4 hours. The server checks these against Twilio at startup and closes the finished ones; `npm run reconcile` does the same on demand.
