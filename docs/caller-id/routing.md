# Call routing (`/twiml`)

Before a call enters a conference, `/twiml` works out **who the agent is acting for**.

- Code: `src/custom-routes/conference/.utils/number-routing.ts`
- Called from `src/custom-routes/conference/twiml.ts`

## Inbound: by the number dialled (`To`)

| `To` | Condition | Result |
|---|---|---|
| Leased pool number | Active, unexpired lease for (`To`, `From`) | Agent. Context gets `externalCustomerId`, `leaseId`, `leasePurpose`, `isLeaseCallback: true` |
| Leased pool number | No matching lease (expired, released, or a different caller) | Static message, hang up |
| One-way pool number | always | Static message, hang up |
| Assigned dedicated number | always | Owner's agent (`externalCustomerId`, scenario `unique`) |
| Anything else (main number, released dedicated number) | | Default agent, no customer binding |

- **Lease expiry is checked when the lease is looked up**, so a callback is refused on time even before the sweeper runs.

## Outbound: by `params.selectionId`

- `place-outbound-call` passes `params.selectionId` through to `/twiml?selectionId=…`.
- **Accepted only if:**
  - the selection exists
  - its outcome is `granted`
  - its `caller_id` equals the call's `From`
- **Valid:** context gets `externalCustomerId`, `callerIdScenario`, `leaseId`, `leasePurpose`, `selectionId`.
- **Otherwise:** ignored and logged (`selectionId caller ID mismatch` and similar). The call proceeds unbound.

## Static messages

| Reason | Message |
|---|---|
| `lease_not_found` | "This number is used by an automated assistant and is no longer active for your call." |
| `one_way_number` | "This number does not accept incoming calls." |

- **Defined in** `STATIC_MESSAGES` in `number-routing.ts`.
- **To extend:** replace the `static-message` branch in `conference/twiml.ts` with voicemail (`<Record>` plus transcription), a human concierge hand-off, or in-app delivery to the customer.

## Known limitation: callbacks depend on the business's caller ID

- **The route** is (leased number dialled, **the caller ID the business calls back from**).
- **It only works** if the business calls back from the same number the agent called.
- **These won't match**, and get the static message:
  - a different branch line or a direct dial
  - a main number that masks outbound calls
  - a blocked or anonymous caller ID
- **Why it's inherent:** it comes from keying leases on (customer, business), which is what lets one leased number serve many customers at once.
- **Possible fixes** ([../todo.md](../todo.md)):
  - extra business numbers per lease
  - a lease-picker fallback
  - voicemail to the customer

## Call context fields set here

Read them with `getCallContext(session)`; see [../concepts/call-context.md](../concepts/call-context.md).

- `externalCustomerId`, `callerIdScenario`, `leaseId`, `leasePurpose`, `isLeaseCallback`, `selectionId`
- `externalPhoneNumber` is still the *other party* (the business).
