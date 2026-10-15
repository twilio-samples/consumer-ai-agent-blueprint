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

**Bridging the customer into a call needs an approved Trust Hub Business Profile.**

- Until a Business **Primary Customer Profile** is approved in Trust Hub, Twilio limits the account's concurrent calls.
- A bridged call needs **three legs at once**: the business, the AI agent and the customer. That exceeds the limit.
- **Without the profile:** the customer is never dialled. Twilio rejects their leg with **10004** (call concurrency limit exceeded), and the business hears a busy tone. The agent then apologises that it couldn't connect them.
- **With an approved profile:** the limit is relaxed automatically, and bridging works with no code or config change.
- Everything else (two-leg calls: business + AI) works without it.
- Need more capacity than the approved profile gives? Contact Twilio Support or your account team.

## KYC (Know Your Customer)

- Twilio verifies your business identity (registration documents and representatives) in Trust Hub.
- It unlocks sensitive data such as national ID matching.
- Start in the Console: Trust Hub.
