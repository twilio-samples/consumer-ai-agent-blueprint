/**
 * Device Intelligence check - NOT IMPLEMENTED (stub).
 *
 * Twilio's Device Intelligence is a private beta (work with your Twilio
 * account team for access). It scores browser / hardware / network signals,
 * so it needs a client-side SDK on the sign-up surface to produce a token the
 * caller passes in as `deviceIntelligenceToken`.
 *
 * TODO (see docs/todo.md):
 *   - get beta access + SDK
 *   - send `deviceIntelligenceToken` to the Device Intelligence API here
 *   - map its recommendation (e.g. BLOCK / HEADLESS_BROWSER_AUTOMATION) into
 *     status `completed` + details, mirroring the Lookup checks
 */
import { runsFraudChecks, type CheckDetails, type CheckStatus, type OnboardingTier } from '../types.js';

export function runDeviceIntelligenceCheck(
  tier: OnboardingTier,
  _deviceIntelligenceToken?: string,
): { status: CheckStatus; details: NonNullable<CheckDetails['deviceIntel']> } {
  return {
    status: 'skipped',
    details: { skipReason: runsFraudChecks(tier) ? 'not_implemented' : 'not_required_for_tier' },
  };
}
