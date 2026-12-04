# Reference code

TypeScript with the `twilio` Node SDK, framework-neutral (adapt `req`/`reply` to Express, Fastify, etc.). Every function is server-side; the AI platform calls your HTTP routes, never Twilio directly. Uses [schema.sql](schema.sql).

**Assumed helpers** (write these for your stack):

```ts
db.get(sql, ...args) / db.all(...) / db.run(...)   // your database layer
db.tx(fn)                                          // a transaction (SQLite: BEGIN IMMEDIATE)
id('CS')                                           // prefixed unique ID, e.g. 'CS' + uuid without dashes
const allow = (...reasons: string[]) => ({ allowed: true, reasons });
const deny  = (...reasons: string[]) => ({ allowed: false, reasons });
const ttlFromNow = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();
recordSelection(row) -> selectionId                // INSERT into caller_id_selections (authority as JSON); returns the ID
recordAttempt(row)                                 // INSERT into outbound_call_attempts
getOnboardedUser(userId) -> OnboardedUser | undefined   // your onboarding record (shape below)
```

**Assumed user record** (from your onboarding; this skill doesn't build it):
`{ id, phoneNumber, tier, possessionStatus ('approved' | ...), otpApprovedAt, otpChannel, otpVerificationSid, termsVersion, termsAcceptedAt, createdAt, expiresAt }`.

**Suggested settings:** `MAX_LEASE_TTL` 90 days (in seconds), `ONE_WAY_MAX_AGE_MS` 24 h, `VERIFIED_TTL_DAYS` 30, line-type `MODE` `'warn'`, `PUBLIC_DOMAIN` = the host Twilio calls (it must match exactly, for signatures).

Full working version: https://github.com/twilio-samples/consumer-ai-agent-blueprint (`src/custom-routes/caller-id/`, `src/db/caller-id-inventory.ts`).

## 1. Selection orchestrator

```ts
type CallerIdType = 'on-behalf-of' | 'business-with-proxy' | 'business-one-way' | 'unique';

async function selectCallerId(req: {
  type: CallerIdType; userId: string; destination: string; target?: 'business' | 'primary-user';
  purpose?: string; leaseTtlSeconds?: number; outboundGreeting?: string; inboundGreeting?: string;
}) {
  const target = req.target ?? 'business';
  // Validate first (use your schema library): known type and target, E.164 destination, short purpose.
  if (!TYPES.includes(req.type) || !/^\+[1-9]\d{6,14}$/.test(req.destination)) return { status: 400, body: { error: 'invalid_request' } };
  if (req.type === 'business-with-proxy' &&
      (!Number.isInteger(req.leaseTtlSeconds) || req.leaseTtlSeconds! <= 0 || req.leaseTtlSeconds! > MAX_LEASE_TTL)) {
    return { status: 400, body: { error: 'leaseTtlSeconds required (positive integer), max ' + MAX_LEASE_TTL } };
  }
  if (req.type === 'on-behalf-of' && target !== 'business') return { status: 400, body: { error: 'on_behalf_of_requires_target_business' } };
  if (req.inboundGreeting !== undefined && !['business-with-proxy', 'unique'].includes(req.type)) {
    return { status: 400, body: { error: 'inboundGreeting only applies to business-with-proxy and unique' } };
  }
  const user = getOnboardedUser(req.userId);
  // Don't pay for a Lookup on a request the policy would deny anyway (never onboarded / expired).
  const doomed = !user || new Date(user.expiresAt) <= new Date();
  const destinationCheck = doomed ? { mode: MODE, source: 'skipped' } : await checkDestinationLineType(req.destination, target); // section 7
  const authority = await authorityPolicy({ ...req, target, user, destinationCheck }); // pluggable, fail closed
  const audit = { userId: req.userId, type: req.type, target, destination: req.destination, purpose: req.purpose || null,
                  outboundGreeting: req.outboundGreeting ?? null, inboundGreeting: req.inboundGreeting ?? null,
                  authority: { ...authority, signals: {
                    onboarded: !!user, tier: user?.tier, possession: user?.possessionStatus, expiresAt: user?.expiresAt,
                    destination: destinationCheck, consent: consentSnapshot(user) } } };

  if (!authority.allowed) return { status: 403, body: { status: 'denied', reasons: authority.reasons,
    selectionId: recordSelection({ ...audit, outcome: 'denied', reason: authority.reasons.join(',') }) } };

  let result;
  try {
    result =
      req.type === 'on-behalf-of'       ? await onceAtATime(`obo:${req.userId}`, () => selectOnBehalfOf(user, target)) :
      req.type === 'business-with-proxy' ? allocateLease(req.userId, req.destination, req.leaseTtlSeconds!, req.purpose) :
      req.type === 'business-one-way'    ? selectOneWay() :
                                           await selectDedicated(req.userId);
  } catch {
    return { status: 500, body: { status: 'failed', error: 'selector_error', selectionId: recordSelection({ ...audit, outcome: 'error', reason: 'selector_error' }) } };
  }

  if (result.pending) return { status: 202, body: { status: 'pending_verification', selectionId: recordSelection({ ...audit, outcome: 'pending_verification' }), validationCode: result.validationCode } };
  if (!result.ok) return { status: result.status, body: { status: 'failed', selectionId: recordSelection({ ...audit, outcome: 'error', reason: result.reason }), error: result.reason } };

  const selectionId = recordSelection({ ...audit, outcome: 'granted', callerId: result.callerId, leaseId: result.leaseId });
  // Callbacks are routed by number, not selection: copy the inbound greeting where they read it (latest wins).
  if (req.inboundGreeting !== undefined) {
    if (result.leaseId) db.run(`UPDATE leases SET inbound_greeting=? WHERE lease_id=?`, req.inboundGreeting, result.leaseId);
    if (req.type === 'unique') db.run(`UPDATE dedicated_numbers SET inbound_greeting=? WHERE user_id=? AND status='assigned'`, req.inboundGreeting, req.userId);
  }
  return { status: 201, body: {
    status: 'granted', selectionId, callerId: result.callerId, leaseId: result.leaseId, authority: { reasons: authority.reasons },
    // A number the business can call back on: the caller ID itself, except one-way numbers (callbacks only hear a message).
    callbackNumber: req.type === 'business-one-way' ? null : result.callerId,
    // When this selection stops placing calls: its number's expiry (one-way: the max age), capped at onboarding expiry.
    expiresAt: earliest(result.expiresAt ?? (req.type === 'business-one-way' ? new Date(Date.now() + ONE_WAY_MAX_AGE_MS).toISOString() : undefined), user.expiresAt),
  } };
}

const earliest = (...isos: (string | undefined)[]) => isos.filter(Boolean).sort()[0] ?? null;

/** Kept on the selection so a traceback still has it after the user is deleted. No raw PII. */
const consentSnapshot = (u?: OnboardedUser) => u && {
  termsVersion: u.termsVersion, termsAcceptedAt: u.termsAcceptedAt, onboardedAt: u.createdAt,
  possessionApprovedAt: u.otpApprovedAt, possessionChannel: u.otpChannel, verificationSid: u.otpVerificationSid,
};

/** Simultaneous identical requests share one run (scenario 1 verification, scenario 4 purchase). */
const inFlightRuns = new Map<string, Promise<any>>();
function onceAtATime<T>(key: string, run: () => Promise<T>): Promise<T> {
  if (!inFlightRuns.has(key)) inFlightRuns.set(key, run().finally(() => inFlightRuns.delete(key)));
  return inFlightRuns.get(key)!;
}

/** Default policy. Replaceable; wrap calls so a throw denies with 'policy_error' (also deny a result without a boolean `allowed`). */
function defaultPolicy({ type, user, destinationCheck }) {
  if (!user) return deny('no_onboarding_record');
  if (new Date(user.expiresAt) <= new Date()) return deny('onboarding_expired');
  if (type === 'on-behalf-of' && user.possessionStatus !== 'approved') return deny('possession_not_approved');
  const notes: string[] = [];
  const issue = destinationCheck.restricted ? 'destination_is_mobile' : destinationCheck.error ? 'destination_line_type_unavailable' : null;
  if (issue && destinationCheck.mode === 'deny') return deny(issue);
  if (issue) notes.push(issue);
  if (user.possessionStatus !== 'approved') notes.push('possession_not_approved');   // allowed, but visible in the audit
  return allow(...notes);
}
```

## 2. Lease allocation (scenario 2): one transaction

```ts
function allocateLease(userId: string, business: string, ttlSeconds: number, purpose?: string) {
  return db.tx(() => {
    const now = new Date().toISOString();
    const expiresAt = new Date(Date.now() + ttlSeconds * 1000).toISOString();
    db.run(`UPDATE leases SET status='expired', ended_at=? WHERE status='active' AND expires_at <= ?`, now, now);

    const existing = db.get(`SELECT l.* FROM leases l JOIN leased_pool_numbers n ON n.phone_number = l.pool_number
                             WHERE l.user_id=? AND l.business_number=? AND l.status='active' AND n.status='active'`, userId, business);
    if (existing) {                                   // reuse; extend only if longer
      const newExpiry = expiresAt > existing.expires_at ? expiresAt : existing.expires_at;
      db.run(`UPDATE leases SET expires_at=?, purpose=COALESCE(?, purpose) WHERE lease_id=?`, newExpiry, purpose ?? null, existing.lease_id);
      return { ok: true, callerId: existing.pool_number, leaseId: existing.lease_id, expiresAt: newExpiry };
    }
    const pick = db.get(`
      SELECT n.phone_number,
             (SELECT COUNT(*) FROM leases l WHERE l.pool_number = n.phone_number AND l.status='active') AS load
      FROM leased_pool_numbers n
      WHERE n.status='active'
        AND NOT EXISTS (SELECT 1 FROM leases l WHERE l.pool_number=n.phone_number AND l.business_number=? AND l.status='active')
      ORDER BY load ASC, n.phone_number ASC LIMIT 1`, business);
    if (!pick) return { ok: false, status: 503, reason: 'leased_pool_exhausted' };

    const leaseId = id('LS');
    db.run(`INSERT INTO leases (lease_id, pool_number, user_id, business_number, status, purpose, leased_at, expires_at)
            VALUES (?, ?, ?, ?, 'active', ?, ?, ?)`, leaseId, pick.phone_number, userId, business, purpose ?? null, now, expiresAt);
    return { ok: true, callerId: pick.phone_number, leaseId, expiresAt };
  });
}
```

In SQLite, use `BEGIN IMMEDIATE` so two requests can't both pass the `NOT EXISTS`. In Postgres, rely on the partial unique index and retry on conflict.

## 3. On behalf of (scenario 1): verification

```ts
const ALREADY_VALIDATED = 21450;

async function selectOnBehalfOf(user: OnboardedUser, target: string) {
  let rec = db.get(`SELECT * FROM verified_caller_ids WHERE user_id=?`, user.id);
  // The user's number changed since their last verification: take the OLD one off the account first.
  if (rec && rec.phone_number !== user.phoneNumber && rec.status === 'verified') {
    if ((await removeVerifiedCallerId(user.id, 'phone_number_changed')) === 'failed') return { ok: false, status: 502, reason: 'old_caller_id_removal_failed' };
    rec = db.get(`SELECT * FROM verified_caller_ids WHERE user_id=?`, user.id);
  }
  const same = rec?.phone_number === user.phoneNumber;
  if (same && rec.status === 'verified' && new Date(rec.expires_at) > new Date()) {
    const expiresAt = ttlFromNow(VERIFIED_TTL_DAYS);              // reset the TTL on use
    db.run(`UPDATE verified_caller_ids SET expires_at=? WHERE user_id=?`, expiresAt, user.id);
    return { ok: true, callerId: user.phoneNumber, expiresAt };
  }
  if (same && rec.status === 'pending' && Date.now() - Date.parse(rec.requested_at) < 10 * 60_000) {
    return { pending: true, validationCode: rec.validation_code };  // don't start a second call
  }
  try {
    const v = await twilio.validationRequests.create({
      phoneNumber: user.phoneNumber,
      friendlyName: `on-behalf-of:${user.id}`.slice(0, 64),
      statusCallback: `https://${PUBLIC_DOMAIN}/caller-id/verification-status`,
      statusCallbackMethod: 'POST',
    });
    upsertVerified(user.id, { phone_number: user.phoneNumber, status: 'pending', validation_call_sid: v.callSid,
                              validation_code: v.validationCode, requested_at: new Date().toISOString() });
    return { pending: true, validationCode: v.validationCode };
  } catch (err: any) {
    if (err.code !== ALREADY_VALIDATED) return { ok: false, status: 502, reason: `validation_request_failed:${err.code}` };
    const [existing] = await twilio.outgoingCallerIds.list({ phoneNumber: user.phoneNumber, limit: 1 });
    const expiresAt = ttlFromNow(VERIFIED_TTL_DAYS);              // adopt it
    upsertVerified(user.id, { phone_number: user.phoneNumber, status: 'verified', outgoing_caller_id_sid: existing?.sid ?? null, expires_at: expiresAt });
    return { ok: true, callerId: user.phoneNumber, expiresAt };
  }
}

/** Insert or REPLACE the user's verification record: a re-verification must not keep stale SIDs or dates. */
function upsertVerified(userId: string, row: Record<string, unknown>) {
  const blank = { status: 'pending', outgoing_caller_id_sid: null, validation_call_sid: null, validation_code: null,
                  requested_at: new Date().toISOString(), verified_at: null, expires_at: null, removed_at: null };
  const r = { ...blank, ...row };
  db.run(`INSERT INTO verified_caller_ids (user_id, phone_number, status, outgoing_caller_id_sid, validation_call_sid, validation_code,
            requested_at, verified_at, expires_at, removed_at) VALUES (?,?,?,?,?,?,?,?,?,?)
          ON CONFLICT(user_id) DO UPDATE SET phone_number=excluded.phone_number, status=excluded.status,
            outgoing_caller_id_sid=excluded.outgoing_caller_id_sid, validation_call_sid=excluded.validation_call_sid,
            validation_code=excluded.validation_code, requested_at=excluded.requested_at, verified_at=excluded.verified_at,
            expires_at=excluded.expires_at, removed_at=excluded.removed_at`,
         userId, r.phone_number, r.status, r.outgoing_caller_id_sid, r.validation_call_sid, r.validation_code,
         r.requested_at, r.verified_at, r.expires_at, r.removed_at);
}

const isNotFound = (err: any) => err?.status === 404 || err?.code === 20404;

// POST /caller-id/verification-status (validate the Twilio signature first)
function onVerificationStatus(form: { CallSid: string; VerificationStatus: 'success' | 'failed'; OutgoingCallerIdSid?: string }) {
  const rec = db.get(`SELECT * FROM verified_caller_ids WHERE validation_call_sid=?`, form.CallSid);
  if (!rec || rec.status !== 'pending') return;                    // released meanwhile: ignore late results
  if (form.VerificationStatus === 'success') {
    db.run(`UPDATE verified_caller_ids SET status='verified', outgoing_caller_id_sid=?, verified_at=?, expires_at=?, validation_code=NULL WHERE user_id=?`,
           form.OutgoingCallerIdSid, new Date().toISOString(), ttlFromNow(VERIFIED_TTL_DAYS), rec.user_id);
  } else {
    db.run(`UPDATE verified_caller_ids SET status='failed', validation_code=NULL WHERE user_id=?`, rec.user_id);
  }
}

/** Remove one user's verified caller ID from the account. Used by the sweeper and by release. */
async function removeVerifiedCallerId(userId: string, reason: string): Promise<'removed' | 'kept_in_use_by_other' | 'already_absent' | 'not_on_account' | 'failed' | 'none'> {
  const r = db.get(`SELECT * FROM verified_caller_ids WHERE user_id=?`, userId);
  if (!r || r.status === 'removed' || r.status === 'failed') return 'none';
  const now = new Date().toISOString();
  if (r.status === 'pending') {                                    // close it, so a late "success" is ignored
    db.run(`UPDATE verified_caller_ids SET status='removed', removed_at=?, validation_code=NULL WHERE user_id=?`, now, userId);
    auditRelease(userId, 'on-behalf-of', r.phone_number, r.phone_number, undefined, `${reason}:released_while_pending`);
    return 'not_on_account';
  }
  const stillNeeded = db.get(`SELECT 1 FROM verified_caller_ids WHERE phone_number=? AND user_id<>? AND status='verified' AND expires_at > ?`,
                             r.phone_number, userId, now);
  let outcome: 'removed' | 'kept_in_use_by_other' | 'already_absent' = 'kept_in_use_by_other';
  if (!stillNeeded) {
    try {
      const sid = r.outgoing_caller_id_sid ?? (await twilio.outgoingCallerIds.list({ phoneNumber: r.phone_number, limit: 1 }))[0]?.sid;
      if (sid) await twilio.outgoingCallerIds(sid).remove();
      outcome = sid ? 'removed' : 'already_absent';
    } catch (err: any) {
      if (!isNotFound(err)) {
        // Leave it 'verified' but due now, so the next sweep retries (release failures included).
        db.run(`UPDATE verified_caller_ids SET expires_at=? WHERE user_id=?`, now, userId);
        return 'failed';
      }
      outcome = 'already_absent';
    }
  }
  db.run(`UPDATE verified_caller_ids SET status='removed', removed_at=? WHERE user_id=?`, now, userId);
  auditRelease(userId, 'on-behalf-of', r.phone_number, r.phone_number, undefined, reason);
  return outcome;
}

// Sweeper (every minute; never overlap runs): Twilio never expires caller IDs, so remove them yourself.
async function sweep() {
  const now = new Date().toISOString();
  for (const r of db.all(`SELECT user_id FROM verified_caller_ids WHERE status='verified' AND expires_at <= ?`, now)) {
    try { await removeVerifiedCallerId(r.user_id, 'verification_expired'); } catch { /* log; keep sweeping */ }
  }
  // Housekeeping: routing already checks lease expiry at lookup; this keeps the table honest.
  db.run(`UPDATE leases SET status='expired', ended_at=? WHERE status='active' AND expires_at <= ?`, now, now);
  // Pending verifications nobody completed.
  db.run(`UPDATE verified_caller_ids SET status='failed', validation_code=NULL WHERE status='pending' AND requested_at <= ?`,
         new Date(Date.now() - 10 * 60_000).toISOString());
}
```

## 4. Dedicated number (scenario 4): buy once, even under a race

```ts
function selectDedicated(userId: string) {
  const owned = db.get(`SELECT phone_number FROM dedicated_numbers WHERE user_id=? AND status='assigned'`, userId);
  if (owned) return Promise.resolve({ ok: true, callerId: owned.phone_number });
  return onceAtATime(`dedicated:${userId}`, () => buyDedicated(userId));   // simultaneous first requests share one purchase
}

async function buyDedicated(userId: string) {
  let candidate, bought;
  try {
    [candidate] = await twilio.availablePhoneNumbers('US').local.list({
      voiceEnabled: true, excludeAllAddressRequired: true, limit: 1, ...(AREA_CODE && { areaCode: Number(AREA_CODE) }),
    });
  } catch { return { ok: false, status: 502, reason: 'number_search_failed' }; }
  if (!candidate) return { ok: false, status: 502, reason: 'no_numbers_available' };
  try {
    bought = await twilio.incomingPhoneNumbers.create({
      phoneNumber: candidate.phoneNumber, voiceUrl: `https://${PUBLIC_DOMAIN}/twiml`, voiceMethod: 'POST',
    });
  } catch { return { ok: false, status: 502, reason: 'number_purchase_failed' }; }
  try {
    db.run(`INSERT INTO dedicated_numbers (phone_number, phone_sid, status, user_id, assigned_at) VALUES (?, ?, 'assigned', ?, ?)`,
           bought.phoneNumber, bought.sid, userId, new Date().toISOString());
  } catch (err) {
    // Give ours back FIRST, either way: we bought it but couldn't record it. (Log if this remove fails: it's still billed.)
    await twilio.incomingPhoneNumbers(bought.sid).remove().catch((e) => log.error({ e, sid: bought.sid }, 'orphaned number'));
    let winner;
    try { winner = db.get(`SELECT phone_number FROM dedicated_numbers WHERE user_id=? AND status='assigned'`, userId); } catch { /* DB down */ }
    if (!winner) throw err;                                        // not a lost race: a real DB error (-> selector_error)
    return { ok: true, callerId: winner.phone_number };            // UNIQUE(user_id): another request won
  }
  return { ok: true, callerId: bought.phoneNumber };
}
```

## 5. One-way (scenario 3)

```ts
function selectOneWay() {
  const n = db.get(`SELECT phone_number FROM one_way_pool_numbers WHERE status='active' ORDER BY last_used_at IS NOT NULL, last_used_at ASC, use_count ASC LIMIT 1`);
  if (!n) return { ok: false, status: 503, reason: 'one_way_pool_empty' };
  db.run(`UPDATE one_way_pool_numbers SET use_count = use_count + 1, last_used_at = ? WHERE phone_number = ?`, new Date().toISOString(), n.phone_number);
  return { ok: true, callerId: n.phone_number };
}
```

## 6. Place the call: call-time checks and lifetime

```ts
async function placeCall({ selectionId, to, params = {} }) {
  if (!/^CS[0-9a-f]{32}$/i.test(selectionId)) return { status: 400, body: { status: 'failed', error: 'invalid_selection_id' } };
  const { selectionId: _s, conferenceName: _c, ...callOptions } = params;   // reserved: the server sets these
  const s = db.get(`SELECT * FROM caller_id_selections WHERE selection_id=?`, selectionId);
  const reject = (status: number, reason: string) => {
    recordAttempt({ selectionId, userId: s?.user_id, callerId: s?.caller_id, to, outcome: 'rejected', reason });
    return { status, body: { status: 'rejected', reason } };
  };
  if (!s) return reject(404, 'selection_not_found');
  if (s.outcome !== 'granted' || !s.caller_id) return reject(409, `selection_not_granted:${s.outcome}`);
  if (s.revoked_at) return reject(409, `selection_revoked:${s.revoked_reason}`);
  if (s.destination !== to) return reject(409, 'destination_mismatch');
  const usable = selectionUsability(s);
  if (!usable.ok) return reject(409, usable.reason);

  let call;
  try {
    call = await twilio.calls.create({
      from: s.caller_id, to,
      // Only an ID (plus any non-sensitive call options) in the URL, never user data. selectionId last, so it wins.
      url: `https://${PUBLIC_DOMAIN}/twiml?${new URLSearchParams({ ...callOptions, selectionId })}`,
      statusCallback: `https://${PUBLIC_DOMAIN}/place-call/status`, statusCallbackEvent: ['initiated', 'ringing', 'answered', 'completed'],
    });
  } catch (err: any) {
    recordAttempt({ selectionId, userId: s.user_id, callerId: s.caller_id, to, outcome: 'error', reason: err.message });
    const status = err.status >= 400 && err.status < 500 ? 400 : 502;   // Twilio 4xx = a bad request; else upstream
    return { status, body: { status: 'failed', error: 'twilio_error', code: err.code } };
  }
  try {
    recordAttempt({ selectionId, userId: s.user_id, callerId: s.caller_id, to, outcome: 'placed', callSid: call.sid });
  } catch (e) {
    log.error({ e, callSid: call.sid }, 'call placed but audit write failed');   // still "placed": the call is live
  }
  return { status: 201, body: { status: 'placed', callSid: call.sid, from: s.caller_id } };
}

/** As long as the reserved number, capped at onboarding expiry. Read live, so extensions carry over. */
function selectionUsability(s) {
  const user = getOnboardedUser(s.user_id);
  if (!user) return { ok: false, reason: 'user_not_onboarded' };
  if (new Date(user.expiresAt) <= new Date()) return { ok: false, reason: 'onboarding_expired' };
  const now = new Date();
  switch (s.type) {
    case 'business-with-proxy': {
      const l = db.get(`SELECT * FROM leases WHERE lease_id=?`, s.lease_id);
      return l?.status === 'active' && new Date(l.expires_at) > now ? { ok: true } : { ok: false, reason: 'lease_not_active' };
    }
    case 'on-behalf-of': {
      const v = db.get(`SELECT * FROM verified_caller_ids WHERE user_id=?`, s.user_id);
      return v?.status === 'verified' && v.phone_number === s.caller_id && new Date(v.expires_at) > now ? { ok: true } : { ok: false, reason: 'caller_id_not_verified' };
    }
    case 'unique': {
      const d = db.get(`SELECT phone_number FROM dedicated_numbers WHERE user_id=? AND status='assigned'`, s.user_id);
      return d?.phone_number === s.caller_id ? { ok: true } : { ok: false, reason: 'dedicated_number_not_assigned' };
    }
    default: {                                                     // one-way reserves nothing: fixed max age
      const n = db.get(`SELECT status FROM one_way_pool_numbers WHERE phone_number=?`, s.caller_id);
      if (n?.status !== 'active') return { ok: false, reason: 'pool_number_retired' };
      return Date.parse(s.created_at) + ONE_WAY_MAX_AGE_MS > Date.now() ? { ok: true } : { ok: false, reason: 'selection_expired' };
    }
  }
}
```

## 7. Destination line type (TCPA)

```ts
async function checkDestinationLineType(destination: string, target: string) {
  if (MODE === 'off') return { mode: MODE, source: 'skipped' };
  if (target !== 'business') return { mode: MODE, source: 'skipped' };
  // Reuse a recent SUCCESSFUL result: e.g. json_extract(authority, '$.signals.destination') from the latest selection to
  // this destination with no error and checkedAt within 30 days (keep the original checkedAt), or a line_type_cache table.
  const cached = recentLineType(destination, 30 /* days */);
  if (cached) return { mode: MODE, source: 'reused', ...cached, restricted: cached.lineType === 'mobile' };
  try {
    const r = await twilio.lookups.v2.phoneNumbers(destination).fetch({ fields: 'line_type_intelligence' });
    const lti = r.lineTypeIntelligence;                            // twilio-node v6 camelCases these fields
    if (lti?.errorCode) return { mode: MODE, source: 'lookup', error: `lookup_error_${lti.errorCode}` };
    if (!r.valid) return { mode: MODE, source: 'lookup', error: 'invalid_number' };
    if (!lti?.type) return { mode: MODE, source: 'lookup', error: 'line_type_unknown' };  // "couldn't check", never "not mobile"
    return { mode: MODE, source: 'lookup', lineType: lti.type, checkedAt: new Date().toISOString(), restricted: lti.type === 'mobile' };
  } catch (e: any) {
    return { mode: MODE, source: 'lookup', error: e.code ? `lookup_error_${e.code}` : 'lookup_failed' };
  }
}
```

In `warn` mode the platform must check `reasons` for `destination_is_mobile` **before** calling place-call.

## 8. Answer webhook: bind outbound calls, route inbound ones

```ts
// POST /twiml (each number's Voice URL, and the url for calls.create). Validate the signature first.
function resolveRoute({ Direction, To, From }: TwilioForm, selectionId?: string) {
  if (Direction?.startsWith('outbound')) {
    const s = selectionId && db.get(`SELECT * FROM caller_id_selections WHERE selection_id=?`, selectionId);
    // Never bind a call to a user on a selection that doesn't match. Either hang up (strictest) or let it proceed
    // UNBOUND (no user context), and log it. The reference implementation proceeds unbound.
    if (!s || s.outcome !== 'granted' || s.revoked_at || s.caller_id !== From) return { kind: 'agent' };
    return { kind: 'agent', userId: s.user_id, scenario: s.type, leaseId: s.lease_id, purpose: s.purpose };
  }
  const lease = db.get(`SELECT * FROM leases WHERE pool_number=? AND business_number=? AND status='active' AND expires_at > ?`,
                       To, From, new Date().toISOString());                                       // expiry checked at lookup
  if (lease) return { kind: 'agent', userId: lease.user_id, scenario: 'business-with-proxy', leaseId: lease.lease_id, purpose: lease.purpose, isCallback: true };
  if (isLeasedPoolNumber(To) || isOneWayPoolNumber(To)) return { kind: 'message', say: SHARED_NUMBER_MESSAGE };
  const owner = db.get(`SELECT user_id FROM dedicated_numbers WHERE phone_number=? AND status='assigned'`, To);
  if (owner) return { kind: 'agent', userId: owner.user_id, scenario: 'unique' };
  return { kind: 'agent' };                                                                       // main number: no user binding
}
```

Then connect the AI (e.g. ConversationRelay, or a conference the AI joins) with the resolved context, kept **server-side** and keyed by CallSid. Only an ID goes in TwiML.

## 9. Release and revoke

```ts
async function release(userId: string, scope: { type?: CallerIdType; businessNumber?: string; leaseId?: string; reason?: string } = {}) {
  const now = new Date().toISOString();
  const reason = scope.reason ?? 'released_by_request';             // or 'user_deleted'
  const leaseOnly = !!(scope.businessNumber || scope.leaseId);      // a lease filter means leases only
  if (scope.type === 'business-one-way') throw new Error('one-way holds nothing to release');   // -> 400
  if (leaseOnly && scope.type && scope.type !== 'business-with-proxy') throw new Error('businessNumber/leaseId only apply to business-with-proxy');
  const failed: string[] = [];
  const revoke = (where: string, ...args: unknown[]) =>
    db.run(`UPDATE caller_id_selections SET revoked_at=?, revoked_reason=?
            WHERE user_id=? AND outcome='granted' AND revoked_at IS NULL AND ${where}`, now, reason, userId, ...args);

  if (!scope.type || scope.type === 'business-with-proxy' || leaseOnly) {
    const leases = db.all(`SELECT * FROM leases WHERE user_id=? AND status='active'
                           AND (? IS NULL OR business_number=?) AND (? IS NULL OR lease_id=?)`,
                          userId, scope.businessNumber ?? null, scope.businessNumber ?? null, scope.leaseId ?? null, scope.leaseId ?? null);
    for (const l of leases) {
      db.run(`UPDATE leases SET status='released', ended_at=? WHERE lease_id=?`, now, l.lease_id);
      revoke(`lease_id=?`, l.lease_id);                             // only the selections on the leases actually released
      auditRelease(userId, 'business-with-proxy', l.business_number, l.pool_number, l.lease_id, reason);
    }
  }
  if (!leaseOnly && (!scope.type || scope.type === 'unique')) {
    const d = db.get(`SELECT * FROM dedicated_numbers WHERE user_id=? AND status='assigned'`, userId);
    if (d) {
      let removed = true;
      try {
        await twilio.incomingPhoneNumbers(d.phone_sid).remove();     // billing stops
      } catch (err: any) {
        if (!isNotFound(err)) { removed = false; failed.push(d.phone_number); }   // keep it assigned (still billed): retry
      }
      if (removed) {
        db.run(`UPDATE dedicated_numbers SET status='retired', user_id=NULL WHERE phone_number=?`, d.phone_number);
        auditRelease(userId, 'unique', d.phone_number, d.phone_number, undefined, reason);
      }
    }
  }
  if (!leaseOnly && (!scope.type || scope.type === 'on-behalf-of')) {
    if ((await removeVerifiedCallerId(userId, reason)) === 'failed') failed.push('verified_caller_id');   // marked due: the sweeper retries
  }
  // Whole-scenario or everything: revoke what can still place calls, incl. one-way (nothing is held, but a live selection can still call).
  if (!leaseOnly) scope.type ? revoke(`type=?`, scope.type) : revoke(`1=1`);
  return { failed };       // non-empty: report it; when deleting a user, KEEP the user so the delete can be retried
}

/** One audit row per released number: outcome 'released', so it shows in the same trail as grants. */
function auditRelease(userId: string, type: CallerIdType, destination: string, callerId: string, leaseId: string | undefined, reason: string) {
  // For a lease, destination = the BUSINESS number (so a traceback by business finds it); callerId = the pool number.
  recordSelection({ userId, type, target: 'business', destination, outcome: 'released', callerId,
                    leaseId: leaseId ?? null, reason, authority: {} });
}
```

## Webhook signature validation

```ts
import twilio from 'twilio';
// Twilio signs the FULL URL it called (scheme, host, path AND query) plus the POST params.
// raw request target, encoding untouched: Express `req.originalUrl`, Fastify `req.raw.url`, Node `req.url`
const url = `https://${PUBLIC_DOMAIN}${rawRequestTarget}`;
const ok = twilio.validateRequest(AUTH_TOKEN, req.headers['x-twilio-signature'], url, formBody /* parsed POST params only */);
if (!ok) /* respond 403 */;
```
