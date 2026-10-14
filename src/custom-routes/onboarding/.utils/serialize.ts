/**
 * Shapes an OnboardingUser for API responses. One place, so every onboarding
 * endpoint returns the same structure.
 */
import type { OnboardingUser } from './types.js';

export function toResponse(user: OnboardingUser) {
  const d = user.checkDetails;
  return {
    externalCustomerId: user.externalCustomerId,
    phoneNumber: user.phoneNumber,
    tier: user.tier,
    lineType: user.lineType,
    lineTypeCarrier: user.lineTypeCarrier,
    checks: {
      possession: { status: user.possessionStatus, ...d.possession },
      ownership: { status: user.ownershipStatus, ...d.ownership },
      simSwap: { status: user.simSwapStatus, ...d.simSwap },
      deviceIntelligence: { status: user.deviceIntelStatus, ...d.deviceIntel },
    },
    termsVersion: user.termsVersion,
    termsAcceptedAt: user.termsAcceptedAt,
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
    expiresAt: user.expiresAt,
  };
}
