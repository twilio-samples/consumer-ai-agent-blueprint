# Scenarios

## 1. On behalf of

- **Idea:** the business sees the customer's own number, so callbacks go straight to the customer.
- **Security model:** maximum security:
  - possession must be approved
  - the number is verified on the Twilio account by a call to the customer
  - the verification lasts a limited time and is removed when it expires
- **Friction:** this adds friction for consumers. Alternative approaches are available through your Twilio sales team.
- **Only for calling businesses** (`target: business`).
- Full detail: [on-behalf-of.md](on-behalf-of.md)

## 2. Business with proxy (leased)

- **Lease key:** (customer, business). One number can serve many customers at once, as long as each is calling a *different* business.
- **Callback route:** (pool number dialled, caller's number) maps to the lease, and from there to the customer's agent.
- **Limitation:** a lease is only as good as the business's caller ID. A callback from **a different business number** than the one the agent called (another branch, a masked main line, an anonymous caller) won't match, and hears the shared-number message. See [routing.md](routing.md#known-limitation-callbacks-depend-on-the-businesss-caller-id).
- **Lease length** is set by the AI per request (`leaseTtlSeconds`), with a configured maximum.
- **Reuse:** requesting the same customer and business again returns the same lease, and extends it if the new TTL is longer.
- **Expiry:** checked when a lease is read, plus a sweeper every `CALLER_ID_LEASE_SWEEP_INTERVAL_MS`. After that the number is free for the next lease to that business.
- **Early end:** `POST /caller-id/release`, for all of a customer's leases, one business, or one lease. See [release.md](release.md).
- **Exhaustion:** `503 leased_pool_exhausted` means every pool number already has a lease to *that business*. Overflow is a TODO.
- **Bridge:** uses the leased number as caller ID, which is expected to carry CNAM branding. Every scenario can bridge; see [bridge.md](bridge.md#caller-id-per-scenario) for the caller ID each one uses.

## 3. Business one-way

- **Shared:** a number is never blocked; many agents can use it at once.
- **Selection:** a pluggable strategy (`setOneWayStrategy`). The default is least recently used.
- **Reserved columns** for later selection logic: `reputation_score`, `tags` (industry or tier pools), `area_code`.
- **Callbacks** hear the shared-number message: "You've reached an AI Agent, this is a shared number, please call back the consumer's direct number if you have it."

## 4. Unique (dedicated)

- **One number per customer, bought on demand.** There's no pre-bought pool; it starts at 0 and grows with customers.
  - First request: buy a US local voice number, point its Voice URL at `/twiml`, and assign it to the customer.
  - Every later request returns the same number.
- **Simultaneous first requests** for the same customer share one purchase, so they never buy two numbers.
- **Area code:** set `CALLER_ID_DEDICATED_AREA_CODE` to prefer one. If unset, any US number.
- **Inbound calls** to the customer's number route to their agent.
- **Cost:** each customer's number is billed monthly until released.
- **Release:** `POST /caller-id/release` with `type: "unique"` **releases the number from the Twilio account** and retires it. The customer's next request buys a new number. See [release.md](release.md).
- **Failures:** the request returns `502` with one of:
  - `no_numbers_available`
  - `number_search_failed`
  - `number_purchase_failed`
- **Not covered yet:** releasing automatically when onboarding expires. See [../todo.md](../todo.md).
