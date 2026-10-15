# Twilio approvals and onboarding

Until a package is approved, its check is stored as `unavailable` with the Twilio error code (usually **60606**).

| Capability | What's needed | Lead time | Without it |
|---|---|---|---|
| Identity Match | Carrier registration form + approval | Varies | `ownership_status = unavailable` |
| National ID match | Twilio KYC through **Trust Hub** (business verification) | Varies | `nationalIdMatch` returns `null` |
| SIM Swap | Private beta application + carrier approval | 2–4 weeks | `sim_swap_status = unavailable` |
| Device Intelligence | Private beta through your Twilio account team | Varies | `device_intel_status = skipped` |
| Line Type (Canada) | NPAC data access approval | Varies | Error 60601 for Canadian numbers |

## Voice concurrency (Primary Customer Profile)

- A bridged call has **three legs at once**: the business, the AI agent and the customer. Every leg counts toward the account's concurrent call limit.
- Trial accounts, and upgraded accounts **without an approved Primary Customer Profile**, have reduced concurrency. The bridged leg then fails immediately with **10004** (call concurrency limit exceeded) and the customer's phone never rings.
- Fix: submit a Business **Primary Customer Profile** in Trust Hub. For more capacity than that, contact Twilio Support or your account team.
- Seen on this account on 2026-10-15: bridge leg failed with 10004.

## KYC (Know Your Customer)

- Twilio verifies your business identity (registration documents and representatives) in Trust Hub.
- It unlocks sensitive data such as national ID matching.
- Start in the Console: Trust Hub.

## Current account status (checked 2026-10-13)

- Identity Match: **enabled**. It returned match levels.
- SIM Swap: **not enabled** (60606).
- Line Type: enabled.
