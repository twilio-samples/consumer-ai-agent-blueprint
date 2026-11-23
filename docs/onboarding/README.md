# Onboarding

Confirms a user holds their phone number (OTP), records its line type, and optionally runs fraud checks (SIM swap, identity match). It **stores what happened**.

- **The OTP is a possession check:** it proves the user holds the phone, not who they are. Identity match is an optional signal on top; nothing here is identity verification.
- It does **not** decide access. Your AI platform, or the caller-ID authority policy, reads the stored record and decides later.
- Callers: the external AI (or any backend). All routes need `Authorization: Bearer <DASHBOARD_API_KEY>`.
- Detail: [checks.md](checks.md) · [data-model.md](data-model.md)

## Tiers

| Tier (`tier`) | Label | Checks run | Skipped |
|---|---|---|---|
| `caller-id-only` | Caller ID only | line type, possession (OTP) | ownership, SIM swap, device intel |
| `caller-id-sim-swap` | Caller ID + SIM swap check | line type, possession, SIM swap, plus ownership (identity match) **only if `identity` is sent** | device intel (not implemented) |

- **Start with `caller-id-only`.** The OTP proves the user holds the phone, which is what placing calls on their behalf needs. Nothing else is required.
- **Identity details are optional,** even on `caller-id-sim-swap`. Leave them out unless you want the identity match signal.
- **Old names still work:** `trial` and `full` are accepted on input and stored as `caller-id-only` / `caller-id-sim-swap`. Responses always use the new names.

## Flow

1. `POST /onboarding/new-user`: stores the record, runs Lookup, sends the OTP. Returns `201`.
2. The user receives a code (SMS or voice call).
3. `POST /onboarding/verify-otp`: possession becomes `approved`, or stays `pending` if the code was wrong.
4. Optional: `POST /onboarding/resend-otp` if the user didn't get the code.
5. Any time: `GET /onboarding/users/:externalCustomerId` reads the outcome.
6. To remove: `DELETE /onboarding/users/:externalCustomerId`.

## Endpoints

### `POST /onboarding/new-user`

```json
{
  "externalCustomerId": "cust_123",
  "phoneNumber": "+13125550123",
  "tier": "caller-id-only",
  "termsVersion": "2026-10-01",
  "termsAcceptedAt": "2026-10-13T17:00:00Z",
  "otpChannel": "sms"
}
```

With the SIM swap tier and the optional identity match:

```json
{
  "externalCustomerId": "cust_123",
  "phoneNumber": "+13125550123",
  "tier": "caller-id-sim-swap",
  "termsVersion": "2026-10-01",
  "termsAcceptedAt": "2026-10-13T17:00:00Z",
  "identity": {
    "firstName": "Sam", "lastName": "Lee",
    "addressLine1": "1 Main St", "addressLine2": "Apt 2",
    "city": "Chicago", "state": "IL", "postalCode": "60610", "countryCode": "US",
    "nationalId": "…", "dateOfBirth": "1990-01-02"
  }
}
```

- Required: `externalCustomerId`, `phoneNumber` (E.164), `tier`, `termsVersion`, `termsAcceptedAt`.
- Optional:
  - `otpChannel` (`sms` | `call`, default `sms`)
  - `identity`, where every field is optional
  - `deviceIntelligenceToken`, reserved for later
- Responses:
  - `201` created / `200` updated: `{ "status": "accepted", "user": { … } }`
  - `400` invalid input or invalid number: `{ "status": "failed", … }`
  - `429 otp_rate_limited`: Verify refused to send because of a limit (60203 or rate limiting); wait before retrying
  - `502` Twilio error / `500` storage error / `503` not configured: `{ "status": "failed", … }`

### `POST /onboarding/verify-otp`

```json
{ "externalCustomerId": "cust_123", "code": "123456" }
```

- `200` returns the updated user. Check `user.checks.possession.status`.
- A wrong code returns `200` with status still `pending`. Twilio Verify enforces the attempt limits.
- `404` unknown user.

### `POST /onboarding/resend-otp`

```json
{ "externalCustomerId": "cust_123", "otpChannel": "call" }
```

- `otpChannel` is optional; it defaults to the last channel used.
- `409` if possession is already approved. `429 otp_rate_limited` if Verify's send limit is hit.

### `GET /onboarding/users/:externalCustomerId`

- Returns the stored record, plus `expired: true|false`.

### `DELETE /onboarding/users/:externalCustomerId`

- **Releases every number the user holds first** (leases, dedicated number, verified caller ID), using the same logic as `/caller-id/release`. Each release is audited with reason `user_deleted`.
- **Revokes all their usable selections**, including one-way ones, so no call can be placed for them afterwards. The response lists them in `revokedSelections`.
- **Then deletes the onboarding record.** Past selections, call attempts and events stay in the audit trail, and each selection keeps a snapshot of the user's consent evidence for [tracebacks](../concepts/traceback.md).
- `200 { "status": "deleted", "released": [...] }`.
- `404` unknown user.
- `502 release_failed`: Twilio refused to release a number (e.g. the dedicated number). The user is **kept**, still holding it, so you can retry; their selections are already revoked. `500 release_failed` if the release itself errored.

## Re-posting the same user

- Updates the existing row. It never creates a duplicate.
- A tier change (e.g. `caller-id-only` → `caller-id-sim-swap`) resets `expiresAt`.
- **An expired record** is re-onboarded from scratch: `expiresAt` resets and a **new OTP is sent**, even if possession was approved before.
- A possession check that's already `approved` is kept if the phone number is unchanged. Otherwise a new OTP is sent.
- **A new phone number** releases the user's verified caller ID (scenario 1) and revokes their on-behalf-of selections, so the old number stops being presented. The response lists them under `phoneNumberChanged`. Leases and a dedicated number stay.
- The same phone number under different `externalCustomerId`s is allowed.

## Personal data

`identity` is sent to Twilio and never stored or logged; see [../concepts/security.md](../concepts/security.md#personal-data).

## Setup

- `npm run setup` creates the Verify Service and sets `TWILIO_VERIFY_SERVICE_SID`. `ONBOARDING_TTL_DAYS` and `DB_PATH` are optional ([configuration.md](../configuration.md)).
- What Twilio must approve per check: [../twilio-approvals.md](../twilio-approvals.md).
