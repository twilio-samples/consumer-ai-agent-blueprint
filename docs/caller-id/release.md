# Caller-ID release

Hands the number(s) held for a customer back to their pools.

- Code: `src/custom-routes/caller-id/release/index.ts` (the route) and `caller-id/.utils/release-numbers.ts` (the logic, shared with user deletion)

## `POST /caller-id/release`

| Body | Releases |
|---|---|
| `{ "externalCustomerId": "c1" }` | Everything the customer holds |
| `{ …, "type": "business-with-proxy" }` | All their leases |
| `{ …, "businessNumber": "+1312…" }` | The lease to that business |
| `{ …, "leaseId": "LS…" }` | That one lease |
| `{ …, "type": "unique" }` | Their dedicated number |
| `{ …, "type": "on-behalf-of" }` | Their verified caller ID (removed from the Twilio account) |

- **Optional:** `reason`, stored on the audit record. Defaults to `released_by_request`.
- **A lease filter implies leases only:** `businessNumber` or `leaseId` restricts the release to `business-with-proxy`. Combining either with another `type` returns `400`.

## Response

```json
{
  "status": "released",
  "externalCustomerId": "c1",
  "released": [
    { "releaseId": "CS…", "type": "business-with-proxy", "phoneNumber": "+1559…", "leaseId": "LS…", "businessNumber": "+1312…" },
    { "releaseId": "CS…", "type": "unique", "phoneNumber": "+1555…" }
  ]
}
```

- **Releasing nothing isn't an error:** `200` with an empty `released` list.
- Each released number gets its own audit row (`outcome = released`), and its `releaseId` is that row's ID.

## Effect per scenario

| Scenario | Effect |
|---|---|
| `business-with-proxy` | The lease becomes `released`. Callbacks from that business stop routing immediately (they hear the shared-number message), and the number is free for a new lease to that business. Calls already selected for this lease are refused (`lease_not_active`). |
| `unique` | The number is **released from the Twilio account** and retired, so it stops being billed. `accountRemoval` is `released`, `already_absent` or `failed`; on `failed` the number stays assigned and you can retry. The customer's next `unique` request buys a new number. |
| `business-one-way` | Nothing to release; numbers are never held. |
| `on-behalf-of` | The verified caller ID is **removed from the Twilio account** now (kept only if another customer still relies on the same number). `accountRemoval` in the response says which: `removed`, `kept_in_use_by_other`, `already_absent`, `not_on_account` (was still pending), or `failed` (retried by the sweeper). Earlier selections can no longer place calls. |

## Not released automatically

- **Leases also end on their own** at `expires_at`. The sweeper handles that; see [scenarios.md](scenarios.md).
- **Dedicated numbers are kept** until they're released. Linking that to onboarding expiry is in [../todo.md](../todo.md).
- **Leased and one-way pool numbers stay on the Twilio account** after release; they go back into the pool. Retiring them is a separate TODO.
- **Dedicated numbers and verified caller IDs are removed from the account** on release.
