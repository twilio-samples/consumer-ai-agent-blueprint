/**
 * Per-call context cache.
 *
 * Why this exists
 * ---------------
 * The caller's inbound `/twiml` webhook can carry arbitrary query parameters,
 * e.g. `/twiml?welcomeGreeting=Hi%20there&campaign=spring`. In conference mode
 * the AI agent does NOT run on the caller's call leg - it runs on a separate leg
 * (new CallSid) that Twilio creates when we add the TwiML App as a conference
 * participant. Those params therefore have to be carried across call legs.
 *
 * We key everything by the ORIGINAL caller CallSid, which is also the
 * conference friendly name, so every later step can find it:
 *
 *   step                                  key source                  action
 *   ------------------------------------  --------------------------  -------------------------
 *   POST /twiml   (customer leg, in/out)  CallSid                     create(params)
 *   POST /conference/status  join         FriendlyName                attach conferenceSid
 *   POST /conference/agent-twiml (AI leg) ?conferenceName= on URL     read params -> TwiML
 *   ConversationRelay WS `setup`          <Parameter conferenceName>  read -> session.metadata
 *   POST /conference/status  end          FriendlyName                delete
 *
 * Reusability
 * -----------
 * `params` is an opaque `Record<string, string>` - the cache doesn't know or care
 * what keys a framework user passes. Interpretation of well-known keys (like
 * `welcomeGreeting`) lives in `src/custom-routes/conference/.utils/call-params.ts`.
 * Swap the store via `setCallContextStore()` for multi-instance deployments.
 */
import { InMemoryTtlStore, type KeyValueStore } from './ttl-store.js';

/** Arbitrary string parameters supplied on the inbound `/twiml` query string. */
export type CallParams = Record<string, string>;

export type CallDirection = 'inbound' | 'outbound';

export interface CallContext {
  /** Original caller CallSid. Also the conference friendly name. */
  conferenceName: string;
  /** Query params from the inbound `/twiml` request (user-supplied, opaque). */
  params: CallParams;
  /** `inbound` (customer called us) or `outbound` (we called the customer). */
  direction: CallDirection;
  /**
   * The customer's phone number, whichever way the call went: `From` on
   * inbound calls, `To` on outbound calls. Use this instead of raw From/To.
   */
  externalPhoneNumber?: string;
  /** Our Twilio number on this call (the other side of `externalPhoneNumber`). */
  twilioPhoneNumber?: string;
  /** Conference SID (CF...), known once the conference starts. */
  conferenceSid?: string;
  /**
   * The AI joins as TWO call legs, with different CallSids:
   *   agentCallSid      - the conference participant (participants.create). Use it
   *                       for conference operations: participants(sid).update(...)
   *   agentRelayCallSid - the TwiML App leg that runs <ConversationRelay>. The
   *                       ConversationRelay session is keyed by this one:
   *                       voiceChannel.getConversationSessionByCallSid(sid)
   */
  agentCallSid?: string;
  agentRelayCallSid?: string;
  /** Number of times we've tried to add the AI participant (for retry on failure). */
  agentAttempts?: number;
  /**
   * Who the agent is acting FOR (the end user), when known: from a
   * /caller-id/selection (outbound) or the number dialled (inbound pool/dedicated).
   * Distinct from `externalPhoneNumber`, which is the other party on the line.
   */
  externalCustomerId?: string;
  /** Caller-ID scenario this call uses (business-with-proxy, unique, ...). */
  callerIdScenario?: string;
  /** Lease backing a business-with-proxy call or callback. */
  leaseId?: string;
  /**
   * What the call is for: the selection's purpose (outbound, any scenario), or
   * the lease's (scenario 2 callbacks), so the agent has the context.
   */
  purpose?: string | null;
  /** True when this inbound call is a business returning a leased-number call. */
  isLeaseCallback?: boolean;
  /** Audit link back to caller_id_selections. */
  selectionId?: string;
  /** When the primary user was dialled into this call (stops the demo bridging twice). */
  primaryUserBridgeRequestedAt?: string;
  /** CallSid of the bridged leg whose failure was already announced (dedupes the two signals). */
  bridgeFailureHandledFor?: string;
  createdAt: string;
}

// 4 hours - comfortably longer than any expected call; protects against leaks
// if the conference-end callback never arrives.
const DEFAULT_TTL_MS = 4 * 60 * 60 * 1000;

let store: KeyValueStore<CallContext> = new InMemoryTtlStore<CallContext>({
  name: 'call-context',
  ttlMs: DEFAULT_TTL_MS,
});

/** Replace the backing store (e.g. with a Redis implementation). Call before `start()`. */
export function setCallContextStore(next: KeyValueStore<CallContext>): void {
  store = next;
}

/** Typed facade over the store so routes never touch raw keys. */
export const callContextCache = {
  create(conferenceName: string, init: Omit<CallContext, 'conferenceName' | 'createdAt'>): Promise<void> {
    return store.set(conferenceName, { ...init, conferenceName, createdAt: new Date().toISOString() });
  },

  get(conferenceName: string): Promise<CallContext | undefined> {
    return store.get(conferenceName);
  },

  /**
   * Merge fields into an existing context. No-op (returns undefined) if the
   * context doesn't exist - we never want a late callback to resurrect an
   * entry with no params.
   */
  async patch(
    conferenceName: string,
    fields: Partial<Omit<CallContext, 'conferenceName' | 'createdAt'>>,
  ): Promise<CallContext | undefined> {
    const existing = await store.get(conferenceName);
    if (!existing) return undefined;
    const next = { ...existing, ...fields, params: { ...existing.params, ...fields.params } };
    await store.set(conferenceName, next);
    return next;
  },

  delete(conferenceName: string): Promise<boolean> {
    return store.delete(conferenceName);
  },
};
