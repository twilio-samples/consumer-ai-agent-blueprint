# Checks

All Lookup-based checks share **one** Lookup v2 request (`Fields=line_type_intelligence,identity_match,sim_swap`).

- A disabled or unapproved package returns its error inside its own object. The rest of the request still succeeds.
- Code: `src/custom-routes/onboarding/.utils/checks/`

## Line type (every tier)

- API: Lookup `line_type_intelligence`
- Stored in columns: `line_type` (`mobile`, `landline`, `fixedVoip`, `nonFixedVoip`, `tollFree`, …), `line_type_carrier`
- No status. It's a data point; your policy decides what's acceptable.
- Coverage: worldwide. Canadian numbers need NPAC approval (error 60601).

## Possession (OTP)

- API: Verify v2, `verifications.create` then `verificationChecks.create`
- Channels: `sms`, `call`
- Statuses:
  - `pending`: code sent, or a wrong code was submitted
  - `approved`: the correct code was returned
  - `expired`: the 10-minute window passed, or no verification was pending (20404)
  - `failed`: too many attempts (60202), or Verify ended the verification
  - `unavailable`: the destination can't receive a code (e.g. 60205 landline, 60410 blocked)
- Details: `verificationSid`, `channel`, `sendCount`, `lastSentAt`, `approvedAt`, `errorCode`

## Ownership (Identity Match), `caller-id-sim-swap` only, and only if `identity` is sent

- A signal of how well the supplied details match the carrier's records, not proof of identity.
- API: Lookup `identity_match`, with the `identity` fields as query params
- Statuses:
  - `completed`: Twilio returned match levels
  - `unavailable`: Twilio returned an `errorCode` (60606 not enabled, 60607 unsupported country, …)
  - `skipped`: `not_required_for_tier`, or `no_identity_supplied`
- Details:
  - `summaryScore` (0–100). It's built **only** from first name, last name and address line.
  - `matches`, e.g. `firstNameMatch: exact_match | high_partial_match | partial_match | no_match | no_data_available`
  - `fieldsSupplied`: field names only
- Gotchas:
  - Needs carrier registration and approval from Twilio.
  - Available in US, CA, GB, BR, NL, IT, ES, DE and FR.
  - `nationalIdMatch` is `null` unless your account has completed Twilio KYC.

## SIM swap, `caller-id-sim-swap` only

- API: Lookup `sim_swap`
- Statuses:
  - `completed`: the carrier answered
  - `unavailable`: `errorCode` set (60606 not enabled, 60620 carrier data incomplete, …)
  - `skipped`: `not_required_for_tier`, or `not_mobile` (landlines and VoIP have no SIM)
- Details:
  - `swappedInPeriod`: true means the SIM changed within `swappedPeriod`
  - `lastSimSwapDate` (not every carrier provides it), `swappedPeriod`, `carrierName`
- Gotchas:
  - Private beta, plus carrier approval (2–4 weeks).
  - `swappedPeriod` is fixed when Twilio onboards you to SIM Swap. To change it, contact Twilio Support.
  - Coverage: FR, DE, IT, NL, ES, GB, BR, CO, CA, US.

## Device intelligence, `caller-id-sim-swap` only (not implemented)

- Always `skipped` with reason `not_implemented`.
- Needs: private beta access and a client-side SDK producing `deviceIntelligenceToken`.
- Stub: `.utils/checks/device-intelligence.ts`

## Adding a check

1. Add `src/custom-routes/onboarding/.utils/checks/<name>.ts` returning `{ status, details }`.
2. Add a status column through a new migration in `src/db/migrations.ts`.
3. Call it from `new-user.ts` and add it to `serialize.ts`.
