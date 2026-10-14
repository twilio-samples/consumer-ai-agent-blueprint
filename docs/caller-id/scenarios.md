# Scenarios

## 1. On behalf of (not implemented)

- **Idea:** the business sees the customer's own mobile number, through a Twilio Verified Caller ID.
- **Callbacks** go straight to the customer. The agent isn't involved.
- **Planned flow:**
  - Request validation. Twilio returns a 6-digit code.
  - The customer sees the code.
  - Twilio calls the customer from +1 415-723-4000 (English only), and the customer types the code on the keypad.
  - A status callback reports `success` or `failed`.
- **TTL:** Twilio has no auto-expiry, so we'd store `expires_at` and delete the caller ID with a background job.
- **Open questions:**
  - **Two caller IDs.** Use the customer's number for calls to businesses, but a Twilio number for escalation calls to the customer, who can't be called from their own number. That's why `target` exists.
  - **The PDF's scenario 3 text** has the agent *say* the customer's number aloud, which is different from presenting it as the caller ID. Both need confirming.
  - **B attestation by default** (Twilio vouches for the account, not the number). A attestation goes through Twilio sales.
  - **Pre-checks:** Reassigned Number and SIM Swap. SIM Swap isn't enabled on this account.
  - **"Calling from the business phone number"** is mentioned in the PDF, but the meaning is unclear.

## 2. Business with proxy (leased)

- **Lease key:** (customer, business). One number can serve many customers at once, as long as each is calling a *different* business.
- **Callback route:** (pool number dialled, caller's number) maps to the lease, and from there to the customer's agent.
- **Limitation:** a lease is only as good as the business's caller ID. A callback from **a different business number** than the one the agent called (another branch, a masked main line, an anonymous caller) won't match, and hears the shared-number message. See [routing.md](routing.md#known-limitation-callbacks-depend-on-the-businesss-caller-id).
- **Lease length** is set by the AI per request (`leaseTtlSeconds`), with a configured maximum.
- **Reuse:** requesting the same customer and business again returns the same lease, and extends it if the new TTL is longer.
- **Expiry:** checked when a lease is read, plus a sweeper every `CALLER_ID_LEASE_SWEEP_INTERVAL_MS`. After that the number is free for the next lease to that business.
- **Early end:** `POST /caller-id/release`, for all of a customer's leases, one business, or one lease. See [release.md](release.md).
- **Exhaustion:** `503 leased_pool_exhausted` means every pool number already has a lease to *that business*. Overflow is a TODO.
- **Bridge:** scenario 2 only. Uses the leased number as caller ID, which is expected to carry CNAM branding. See [bridge.md](bridge.md).

## 3. Business one-way

- **Shared:** a number is never blocked; many agents can use it at once.
- **Selection:** a pluggable strategy (`setOneWayStrategy`). The default is least recently used.
- **Reserved columns** for later selection logic: `reputation_score`, `tags` (industry or tier pools), `area_code`.
- **Callbacks** hear the shared-number message: "You've reached an AI Agent, this is a shared number, please call back the consumer's direct number if you have it."

## 4. Unique (dedicated)

- **One number per customer**, taken from a pre-bought reserve on first request. The same number is returned on every later request.
- **Inbound calls** to an assigned dedicated number route to the owner's agent.
- **An empty reserve** returns `503 dedicated_reserve_exhausted`. Buying on demand is a TODO.
- **Release:** `POST /caller-id/release` with `type: "unique"` returns the number to the reserve. See [release.md](release.md).
- **Not covered yet:** releasing automatically when the customer's onboarding record expires. It's in [../todo.md](../todo.md).
