# TODO

## Onboarding checks

- **Device Intelligence**: get private beta access and a client SDK; implement `.utils/checks/device-intelligence.ts`.
- **Reassigned Number** (US only): run it when re-verifying, using `LastVerifiedDate` = the last possession approval.
- **Stronger possession methods**: Silent Network Auth, passkeys, TOTP.
- **Re-verification**: what happens at `expires_at`, and before high-risk actions.

## Caller ID

- **Scenario 1 (on-behalf-of)**:
  - add Reassigned Number and SIM Swap pre-checks before verifying
  - notify the platform when verification completes (today it has to ask again)
- **Pool overflow**: when a pool is exhausted, buy more automatically or fall back to another pool.
- **One-way selection**: use reputation, area-code matching, industry or tier pools (`setOneWayStrategy`).
- **Dedicated numbers**: release automatically when onboarding expires; cap how many a single account can buy.
- **Callback handling**: replace the shared-number message with voicemail and transcription, a human concierge, or in-app delivery.
- **Single-use selections**: optionally limit a selection to one call (today it can place several, each audited).
- **Unmatched lease callbacks**: handle a business calling back from a different caller ID (extra business numbers per lease, a lease-picker fallback, or voicemail to the user).
- **Callback continuity**: use Conversation Memory directly (profile keyed by lease or user and business) instead of the `purpose` text and `leases.context`.
- **Agent tools**: register `createAgentTools()` with an LLM once one is wired in, then delete the DEMO stand-ins: the bridge phrase match in `src/index.ts` (and `src/agent/bridge-intent.ts`), and the `leave_call` trigger in `conference/status.ts`.
- **Destination vetting** (from the PDF):
  - line type is done (mobile destinations are flagged or refused; see `caller-id/selection.md`). Still to do: confirm the number belongs to a business (e.g. business identity data), not just that it isn't a mobile
  - block N11, emergency, premium-rate and international numbers
  - cap calls per destination
  - business-hours scheduling
  - human approval before each call
- **Number trust**: SHAKEN/STIR registration, Voice Integrity, CNAM branding of leased numbers, Voice Reputation monitoring.
- **Scale**: size calls per second (default 1 per account; calls queue for up to 24 hours) and watch `queue_time`.
- **Scenario 1 verification throughput**: voice verification is capped at 20 CPS on a shared Twilio account, SMS verification at 4 attempts a minute per subaccount. Agree limits with the Twilio account team, and queue or spread first verifications ([twilio-approvals.md](twilio-approvals.md#verified-caller-id-throughput-scenario-1)).

## Access decisions

- A callback that decides whether a user has "suitably passed", based on the stored outcome.
- A "verified name required before sensitive calls" rule (doctors, banks), possibly using the Identity Match name levels.
- Gate inbound callbacks (leased and dedicated numbers) on onboarding status. Outbound calls are already gated: selection denies expired users, and place-outbound-call refuses deleted ones.

## Fraud and abuse

- **SMS pumping**: turn on Verify Fraud Guard; review geo-permissions.
- **Rate limiting**: per phone number and per IP on `new-user` and `resend-otp`.

## Integration

- Event Streams sink for Verify events (`verification.approved`), useful only if codes are ever checked outside this service.
- A webhook to notify the platform when checks complete.

## Dashboard

- Bundle React locally instead of loading it from a CDN, for offline or locked-down networks.
- Pagination and date filters on the audit views (each is currently capped at the latest 300 rows).
- A per-call timeline view that joins selections, attempts and events.

## Storage

- Replace SQLite with shared storage for multi-node deployments.
- Encrypt the database at rest.
- A retention job: purge audit rows (selections, call attempts, events) older than your traceback and privacy retention period ([traceback.md](concepts/traceback.md#retention)).
- Replace the in-memory call-context cache with a shared store (e.g. Redis).
- The lease expiry sweeper runs in-process; move it to a single scheduled job for multi-node deployments.
