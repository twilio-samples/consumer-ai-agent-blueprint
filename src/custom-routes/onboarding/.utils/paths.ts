/** Onboarding route paths. All are API-key protected (called by the external AI, not Twilio). */
export const ONBOARDING_PATHS = {
  newUser: '/onboarding/new-user',
  verifyOtp: '/onboarding/verify-otp',
  resendOtp: '/onboarding/resend-otp',
  getUser: '/onboarding/users/:externalCustomerId',
  /** DELETE: remove the user and release every number they hold. */
  deleteUser: '/onboarding/users/:externalCustomerId',
} as const;
