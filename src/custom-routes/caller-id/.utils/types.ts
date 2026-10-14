/**
 * Caller-ID selection scenarios (see docs/caller-id/README.md):
 *   1 on-behalf-of        - customer's own verified number      (NOT IMPLEMENTED yet)
 *   2 business-with-proxy - number LEASED per (customer, business); callbacks reach the agent
 *   3 business-one-way    - shared pool number, never blocked; callbacks get a static message
 *   4 unique              - a dedicated number owned by the customer's agent
 */
export const CALLER_ID_TYPES = ['on-behalf-of', 'business-with-proxy', 'business-one-way', 'unique'] as const;
export type CallerIdType = (typeof CALLER_ID_TYPES)[number];

/**
 * Who the call is going to. Matters because some numbers can't be used for
 * some targets (e.g. never call a primary user from their own verified number).
 */
export const CALLER_ID_TARGETS = ['business', 'primary-user'] as const;
export type CallerIdTarget = (typeof CALLER_ID_TARGETS)[number];
