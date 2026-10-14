# TODO

## Onboarding checks

- **Device Intelligence**: get private beta access and a client SDK; implement `.utils/checks/device-intelligence.ts`.
- **Verified Caller ID**: let full-access users place calls showing their own number.
- **Reassigned Number** (US only): run it when re-verifying, using `LastVerifiedDate` = the last possession approval.
- **Stronger possession methods**: Silent Network Auth, passkeys, TOTP.
- **Re-verification**: what happens at `expires_at`, and before high-risk actions.

## Consumers / access decisions

- A callback that decides whether a user has "suitably passed", based on the stored outcome.
- A "verified name required before sensitive calls" rule (doctors, banks), possibly using the Identity Match name levels.
- Gate `place-outbound-call` and inbound `/twiml` on onboarding status.

## Fraud and abuse

- **SMS pumping**: turn on Verify Fraud Guard; review geo-permissions.
- **Rate limiting**: per phone number and per IP on `new-user` and `resend-otp`.

## Integration

- Event Streams sink for Verify events (`verification.approved`), useful only if codes are ever checked outside this service.
- A webhook to notify the platform when checks complete.

## Storage

- Replace SQLite with shared storage for multi-node deployments.
- Encrypt the database at rest.
- Replace the in-memory call-context cache with a shared store (e.g. Redis).
