/** Provisioning route paths. All API-key protected. */
export const PROVISIONING_PATHS = {
  /** GET: both pools, each number with whether (and why) it's in use. */
  pools: '/provisioning/pools',
  /** POST: buy numbers into a pool. */
  addNumbers: '/provisioning/pools/:pool/numbers',
  /** POST: release numbers from a pool and from the Twilio account. */
  deactivateNumbers: '/provisioning/pools/:pool/numbers/deactivate',
} as const;
