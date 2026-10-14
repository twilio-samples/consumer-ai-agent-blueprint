/** Caller-ID route paths. All API-key protected, except the Twilio verification callback. */
export const CALLER_ID_PATHS = {
  selection: '/caller-id/selection',
  release: '/caller-id/release',
  /** Twilio posts the on-behalf-of verification result here (signature validated). */
  verificationStatus: '/caller-id/verification-status',
} as const;
