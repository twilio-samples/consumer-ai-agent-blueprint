---
name: consumer-ai-onboarding
description: Onboard the person a consumer AI agent acts for, with Twilio Verify and Lookup. Confirms they hold their phone number with an OTP (the possession check), records its line type, and optionally adds a SIM swap check and an identity match signal. Stores what happened and leaves access decisions to policy. Covers tiers, check statuses, re-onboarding, expiry, deletion and personal-data rules. Use when building sign-up or verification for a consumer AI agent that will call or message businesses on a user's behalf.
---

# Onboard a consumer AI agent's user

Before an AI agent acts for someone, confirm that **they hold the phone number** they'll be represented by. That's what placing calls on their behalf needs, and it's all most products need. Onboarding **stores what happened**; it doesn't decide access. Your caller-ID policy (see the `consumer-ai-caller-id` skill) reads the record later.

Reference implementation: https://github.com/twilio-samples/consumer-ai-agent-blueprint (`src/custom-routes/onboarding/`).

## Say the right thing about it

- **The OTP is a possession check:** it proves the user holds the phone, **not who they are**. Never call the result "identity verified".
- An **identity match** (name, address, date of birth against carrier records) is an optional **signal**, not proof of identity.
- **Keep it low friction:** default to OTP only. Every extra field (address, national ID) costs sign-ups and suggests rules that may not apply. Vetting identity before sharing privileged information is the business's job, not yours.

## Tiers

| Tier | Runs | Use |
|---|---|---|
| `caller-id-only` (**default**) | Line type + OTP | Enough to place calls for the user |
| `caller-id-sim-swap` | Line type + OTP + SIM swap check, plus an identity match **only if identity details are sent** | Higher-risk products; needs Twilio approvals (below) |

Name tiers by what they run. Labels like "trial" and "full" read as "not production" and "required", and push developers to the heavier tier. Make `tier` a required field (or default it to `caller-id-only`). Identity details sent on the default tier are ignored, never forwarded to Twilio.

## Flow

```
POST /onboarding/new-user { userId, phoneNumber, tier, termsVersion, termsAcceptedAt, otpChannel?, identity? }
  1. Lookup v2 in ONE request: line_type_intelligence (+ sim_swap, + identity_match if identity sent, on the higher tier)
     invalid number -> 400, nothing stored | Lookup unreachable, 5xx, auth or rate-limit error -> 502, nothing stored
  2. send the OTP: Verify verifications.create({ to, channel: 'sms' | 'call' })
     undeliverable destination -> stored as possession 'unavailable' | send limit (60203, 20429) -> 429
     any other send error -> 502, nothing stored (on an update, the existing record stays untouched)
  3. store the record and every check result      -> 201 { user } (new) | 200 { user } (updated)
POST /onboarding/verify-otp  { userId, code }  -> only while possession is `pending`: verificationChecks.create
                                                  -> 200 with the new status (approved | pending | expired | failed)
                                                  200 unchanged if already approved (no Verify call)
                                                  409 if unavailable/expired/failed with nothing pending (resend first)
                                                  404 unknown user
POST /onboarding/resend-otp  { userId, otpChannel? }  -> 409 only once possession is approved; otherwise it's how
                                                  a user recovers from expired / failed / unavailable (switch channel)
GET  /onboarding/users/:userId                -> the stored record + expired: true|false
DELETE /onboarding/users/:userId              -> release their numbers and revoke selections FIRST, then delete
                                                  404 unknown user | 502 release_failed (user kept) | 200 deleted

All of these are platform routes: protect them with your own API auth (they send paid OTPs), and cap resends per user (e.g. 5 an hour) on top of Verify's own limits.
```

## Verify (the OTP)

- **One Verify Service** per brand. Suggested settings: `friendlyName` = your brand (it appears in the SMS text, "Your <brand> verification code is …"), `codeLength: 6`, `lookupEnabled: true` with `skipSmsToLandlines: true`, `doNotShareWarningEnabled: true`.
- **Statuses to store:**
  - `pending`: code sent, or a wrong code was submitted.
  - `approved`: record `approvedAt` and the Verify SID; both are consent evidence later.
  - `expired`: the 10-minute window passed, or error **20404** (no pending verification) on check.
  - `failed`: too many attempts (**60202**), or Verify ended it.
  - `unavailable`: the destination can't receive a code (e.g. **60205** landline for SMS, **60410** blocked, 60600, 60605). Offer the `call` channel through resend. Don't put request errors here: **60200 is "invalid parameter"** (a bug in your request), so surface it as an error.
- **A wrong code is not an error:** return 200 with status still `pending`. Verify enforces the attempt limits.
- **Never log the code.**

## Lookup (one request, several packages)

Request `fields` as a comma list (`line_type_intelligence,sim_swap,identity_match`). A package your account isn't approved for returns its own `error_code` (usually **60606**) **inside its object**, and the rest of the response still succeeds. So combine them in one call, and map each package separately:

| Package returned | Store |
|---|---|
| data | `completed` (plus the details) |
| an `error_code` | `unavailable` (plus the code) |
| not requested, or not applicable | `skipped`, with a reason: `not_required_for_tier`, `no_identity_supplied`, `not_mobile`, `not_implemented` |

**`not_mobile`:** you can't know the line type before the single request, so on the SIM swap tier `sim_swap` is requested anyway, and its result is **discarded** when the line type comes back as a known non-mobile type. If the line type is unknown (null, the string `unknown`, or an error such as 60601), keep the SIM swap result as returned. A package that was requested but came back with no object (SIM swap or identity match) is `unavailable`. The line type's error code is at `lineTypeIntelligence.errorCode`.

- **Line type** (`mobile`, `landline`, `fixedVoip`, `nonFixedVoip`, `tollFree`…) is a **data point with no status**: your policy decides what's acceptable. Canadian numbers need NPAC approval (60601).
- **SIM swap:** store `swappedInPeriod`, `lastSimSwapDate`, `swappedPeriod`, `carrierName`. If it was requested but no `sim_swap` object came back, store `unavailable`. twilio-node converts `sim_swap` to camelCase, but **passes the nested `last_sim_swap` through in snake_case** despite its typings: read both spellings.
- **Identity match:** record the **names** of the fields supplied in your own terms (e.g. `countryCode`). Send the fields as query params (`firstName`, `lastName`, `addressLine1`, `addressLine2`, `city`, `state`, `postalCode`, `addressCountryCode` (from your `countryCode`), `nationalId`, `dateOfBirth` as `YYYYMMDD`). It runs whatever the line type. Store **only** the match levels (`exact_match`, `high_partial_match`, `partial_match`, `no_match`, `no_data_available`), the `summaryScore` (0–100; built from names and address only), and the **names** of the fields supplied. `nationalIdMatch` stays null unless your account has completed Twilio KYC.

## Record, expiry and re-onboarding

- **One record per user** (your platform's ID), with `phone_number` (E.164; the same number can belong to several users), `tier`, a status per check, `line_type`, a JSON `check_details` (scores, error codes, skip reasons, and the OTP's Verify SID, channel, send count, last sent and `approvedAt`; **no raw personal data**), `terms_version`, `terms_accepted_at`, `created_at`, `expires_at`.
- **OTP expiry** is Verify's (10 minutes): learn it from a check (20404) or a resend, rather than deriving it locally.
- **Expiry:** one TTL (e.g. 90 days), set on creation, reset on a tier change, and reset when an expired record is re-onboarded. Onboarding still accepts an expired record; **the caller-ID policy enforces it** (deny `onboarding_expired`).
- **Re-posting the same user updates the record (200); it never duplicates it.** Keep an approved OTP only if the phone number is unchanged **and** the record hasn't expired; otherwise send a new code. A phone-number change alone doesn't reset the TTL.
- **A changed phone number should also release the user's verified caller ID and revoke their on-behalf-of selections** (see the `consumer-ai-caller-id` skill): call the caller-ID release with scope `on-behalf-of` once the new record is stored. Its failures don't block the update (log them; the caller-ID sweeper removes the old number when its TTL ends). Otherwise the old number stays usable as caller ID.
- **Deleting:** call your caller-ID release for the user (everything: leases, dedicated number, verified caller ID; it also revokes their usable selections), e.g. `release(userId, { reason: 'user_deleted' }) -> { released: [...], failed: [...] }`, then delete the record. **If any number failed** (Twilio refused), **keep the user** and return `502 release_failed` with the list, so the delete can be retried. Otherwise a dedicated number keeps billing and routing to a deleted user's agent. Keep selections, call attempts and events for tracebacks; each selection already holds a consent snapshot.

## Personal data

- Identity inputs (name, address, national ID, date of birth) are **sent to Twilio and never stored or logged**.
- Mask phone numbers in logs (`+1***1234`), and redact `identity`, `nationalId`, `dateOfBirth` and address lines.
- `externalCustomerId`-style IDs, statuses, scores and SIDs are fine to store and log.

## Twilio approvals (until approved, the check is `unavailable` with the error code)

| Check | Needs |
|---|---|
| Identity Match | Carrier registration and approval |
| National ID match | Twilio KYC through Trust Hub |
| SIM Swap | Private beta and carrier approval (2–4 weeks); `swappedPeriod` is fixed at onboarding |
| Line type for Canada | NPAC approval |

The OTP and line type need no approvals, which is another reason they're the default.

## Code

```ts
// Send (and resend) the OTP
const UNDELIVERABLE = new Set([60205, 60410, 60600, 60605]);   // the destination can't get a code: a data point, not an error
try {
  const v = await twilio.verify.v2.services(VERIFY_SERVICE_SID).verifications.create({ to: phoneNumber, channel });
  possession = { status: 'pending', verificationSid: v.sid, channel, sendCount: n + 1, lastSentAt: now };
} catch (e: any) {
  if (!UNDELIVERABLE.has(e.code)) throw e;                     // -> 502 otp_send_failed; store nothing (on create)
  possession = { status: 'unavailable', channel, errorCode: e.code, sendCount: n + 1, lastSentAt: now };
}

// Check the code
try {
  const c = await twilio.verify.v2.services(VERIFY_SERVICE_SID).verificationChecks.create({ to: phoneNumber, code });
  status = c.status === 'approved' ? 'approved' : c.status === 'pending' ? 'pending' : c.status === 'expired' ? 'expired' : 'failed';
} catch (e: any) {
  if (e.code === 20404) status = 'expired';        // nothing pending
  else if (e.code === 60202) status = 'failed';    // max attempts
  else throw e;
}

// Lookup: one request; each package reports its own error
const r = await twilio.lookups.v2.phoneNumbers(phoneNumber).fetch({
  fields: ['line_type_intelligence', ...(simSwapTier ? ['sim_swap'] : []), ...(simSwapTier && identity ? ['identity_match'] : [])].join(','),
  ...(simSwapTier && identity ? identityParams(identity) : {}),   // firstName, lastName, addressLine1, city, state, postalCode, addressCountryCode, dateOfBirth (YYYYMMDD), nationalId
});
if (!r.valid) return badRequest('invalid_phone_number');
const lineType = r.lineTypeIntelligence?.type ?? null;      // error, if any: r.lineTypeIntelligence?.errorCode
const simSwap =
  !simSwapTier                     ? { status: 'skipped', skipReason: 'not_required_for_tier' } :
  lineType && !['mobile', 'unknown'].includes(lineType) ? { status: 'skipped', skipReason: 'not_mobile' } :   // requested, discarded
  !r.simSwap                       ? { status: 'unavailable' } :
  r.simSwap.errorCode              ? { status: 'unavailable', errorCode: r.simSwap.errorCode } :
                                     { status: 'completed', ...readSimSwap(r.simSwap) };

function readSimSwap(ss: any) {
  const last = ss?.lastSimSwap ?? {};                // nested object arrives snake_case
  return { swappedInPeriod: last.swappedInPeriod ?? last.swapped_in_period ?? null,
           lastSimSwapDate: last.lastSimSwapDate ?? last.last_sim_swap_date ?? null,
           swappedPeriod: last.swappedPeriod ?? last.swapped_period ?? null, carrierName: ss?.carrierName ?? null };
}
```
