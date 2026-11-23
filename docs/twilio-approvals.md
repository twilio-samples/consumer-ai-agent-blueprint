# Twilio approvals and onboarding

Until a package is approved, its check is stored as `unavailable` with the Twilio error code (usually **60606**).

| Capability | What's needed | Lead time | Without it |
|---|---|---|---|
| Identity Match | Carrier registration form + approval | Varies | `ownership_status = unavailable` |
| National ID match | Twilio KYC through **Trust Hub** (business verification) | Varies | `nationalIdMatch` returns `null` |
| SIM Swap | Private beta application + carrier approval | 2–4 weeks | `sim_swap_status = unavailable` |
| Device Intelligence | Private beta through your Twilio account team | Varies | `device_intel_status = skipped` |
| Line Type (Canada) | NPAC data access approval | Varies | Error 60601 for Canadian numbers |

## Voice concurrency: required for bridging

**Bridging the user into a call needs an approved Trust Hub Business Profile.**

- Until a Business **Primary Customer Profile** is approved in Trust Hub, Twilio limits the account's concurrent calls.
- A bridged call needs **three legs at once**: the business, the AI agent and the user. That exceeds the limit.
- **Without the profile:** the user is never dialled. Twilio rejects their leg with **10004** (call concurrency limit exceeded), and the business hears a busy tone. The agent then apologises that it couldn't connect them.
- **With an approved profile:** the limit is relaxed automatically, and bridging works with no code or config change.
- Everything else (two-leg calls: business + AI) works without it.
- Need more capacity than the approved profile gives? Contact Twilio Support or your account team.

## Verified caller ID throughput (scenario 1)

**Raise this with your Twilio account team before relying on scenario 1 at volume.** Verifying a user's own number as a caller ID has platform limits that a single account can hit quickly. Twilio's current guidance (November 2026):

| Verification method | Limit | Notes |
|---|---|---|
| **Voice call** (what this repo uses: `validationRequests.create`) | Validation calls go out through one shared internal Twilio account, capped at **20 calls per second (CPS)** | A single account can in principle reach 1,000 CPS, so there's room to scale once the volume is known. Twilio is preparing instructions for raising the limit per account: ask your account team |
| **SMS** (Verified Caller ID also supports verifying by SMS OTP) | **4 verification attempts per minute, per subaccount.** Anything over that is blocked | Twilio engineering is working on a fix. Until then, this is the limit high-volume consumer AI accounts are hitting |

- **What it means for your design:**
  - Verification is one-time per user per TTL (30 days by default, reset on each use), so the limit bites during **sign-up spikes and launches**, not steady state.
  - Spread first verifications out, queue them, or start them at onboarding rather than at the first call.
- **What you'll see when you hit it:** the selection returns `502 validation_request_failed:<code>`, and the Twilio error is in the logs. Retry later rather than immediately.
- **Lower-friction options** for presenting a user's own number exist through Twilio sales; see [caller-id/on-behalf-of.md](caller-id/on-behalf-of.md).

## KYC (Know Your Customer)

- Twilio verifies your business identity (registration documents and representatives) in Trust Hub.
- It unlocks sensitive data such as national ID matching.
- Start in the Console: Trust Hub.
