/** Caller-ID route paths. All API-key protected, except the Twilio verification callback. */
export const CALLER_ID_PATHS = {
  selection: '/caller-id/selection',
  release: '/caller-id/release',
  /** PATCH: change a selection's stored greetings (and the callback greeting on its number). */
  selectionGreetings: '/caller-id/selection/:selectionId/greetings',
  /** Twilio posts the on-behalf-of verification result here (signature validated). */
  verificationStatus: '/caller-id/verification-status',
} as const;
