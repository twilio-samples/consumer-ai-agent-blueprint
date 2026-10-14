# Caller-ID release

Hands the number(s) held for a customer back to their pools.

- Code: `src/custom-routes/caller-id/release/index.ts`

## `POST /caller-id/release`

| Body | Releases |
|---|---|
| `{ "externalCustomerId": "c1" }` | Everything the customer holds |
| `{ …, "type": "business-with-proxy" }` | All their leases |
| `{ …, "businessNumber": "+1312…" }` | The lease to that business |
| `{ …, "leaseId": "LS…" }` | That one lease |
| `{ …, "type": "unique" }` | Their dedicated number |

- **Optional:** `reason`, stored on the audit record. Defaults to `released_by_request`.
- **A lease filter implies leases only:** `businessNumber` or `leaseId` restricts the release to `business-with-proxy`. Combining either with `type: "unique"` returns `400`.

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
| `unique` | The number goes back to `reserved` and is unassigned. Inbound calls to it reach the default agent; the next customer to request `unique` can get it. |
| `business-one-way` | Nothing to release; numbers are never held. |
| `on-behalf-of` | Not implemented. |

## Not released automatically

- **Leases also end on their own** at `expires_at`. The sweeper handles that; see [scenarios.md](scenarios.md).
- **Dedicated numbers are kept** until they're released. Linking that to onboarding expiry is in [../todo.md](../todo.md).
- **Release doesn't touch Twilio:** the number stays on your account. Retiring a number is a separate TODO.
