/**
 * Line type + ownership (Identity Match) + SIM swap in ONE Lookup v2 request.
 *
 * Lookup reports a disabled/unapproved package inside that package's object
 * (e.g. `sim_swap.error_code: 60606`) without failing the whole request, so
 * combining fields is safe and saves round-trips.
 *
 * Status mapping:
 *   package returned data              -> completed
 *   package returned an error_code     -> unavailable (code stored)
 *   package not requested              -> skipped (reason stored)
 *
 * PII: identity inputs are sent to Twilio and discarded. Only match levels,
 * the summary score and the NAMES of supplied fields are kept.
 */
import type { Twilio } from 'twilio';
import { createChildLogger } from '../../../../logger/index.js';
import {
  runsFraudChecks,
  type CheckDetails,
  type CheckStatus,
  type IdentityInput,
  type OnboardingTier,
} from '../types.js';

const log = createChildLogger('onboarding-lookup');

export interface LookupOutcome {
  /** False if Twilio says the number itself is invalid. */
  valid: boolean;
  lineType: string | null;
  lineTypeCarrier: string | null;
  ownershipStatus: CheckStatus;
  simSwapStatus: CheckStatus;
  details: Pick<CheckDetails, 'ownership' | 'simSwap' | 'lineType' | 'lookup'>;
}

/** Lookup line types that can't have a SIM, so SIM swap is meaningless. */
const SIM_LINE_TYPES = new Set(['mobile']);

/** Map our identity input to Lookup's query params, dropping empty values. */
function identityParams(identity: IdentityInput | undefined): Record<string, string> {
  if (!identity) return {};
  const params: Record<string, string | undefined> = {
    firstName: identity.firstName,
    lastName: identity.lastName,
    addressLine1: identity.addressLine1,
    addressLine2: identity.addressLine2,
    city: identity.city,
    state: identity.state,
    postalCode: identity.postalCode,
    addressCountryCode: identity.countryCode,
    nationalId: identity.nationalId,
    dateOfBirth: identity.dateOfBirth?.replace(/-/g, ''),
  };
  return Object.fromEntries(Object.entries(params).filter(([, v]) => v?.trim())) as Record<string, string>;
}

export async function runLookupChecks(
  twilioClient: Twilio,
  phoneNumber: string,
  tier: OnboardingTier,
  identity: IdentityInput | undefined,
): Promise<LookupOutcome> {
  const idParams = identityParams(identity);
  const wantOwnership = runsFraudChecks(tier) && Object.keys(idParams).length > 0;
  const wantSimSwap = runsFraudChecks(tier);

  const fields = ['line_type_intelligence', ...(wantOwnership ? ['identity_match'] : []), ...(wantSimSwap ? ['sim_swap'] : [])];
  log.info(
    { phoneNumber, tier, fields, identityFieldsSupplied: Object.keys(idParams) },
    'Running Lookup checks',
  );

  const result = await twilioClient.lookups.v2.phoneNumbers(phoneNumber).fetch({
    fields: fields.join(','),
    ...(wantOwnership && idParams),
  });

  // The SDK converts nested package objects to camelCase (summaryScore, errorCode, ...).
  // --- Line type (every tier) ------------------------------------------------
  const lti = result.lineTypeIntelligence;
  const lineType = lti?.type ?? null;

  // --- Ownership --------------------------------------------------------------
  let ownershipStatus: CheckStatus;
  let ownership: CheckDetails['ownership'];
  if (!runsFraudChecks(tier)) {
    ownershipStatus = 'skipped';
    ownership = { skipReason: 'not_required_for_tier' };
  } else if (!wantOwnership) {
    ownershipStatus = 'skipped';
    ownership = { skipReason: 'no_identity_supplied' };
  } else {
    const { summaryScore, errorCode, errorMessage, ...matches } = result.identityMatch ?? {};
    ownershipStatus = errorCode ? 'unavailable' : 'completed';
    ownership = {
      summaryScore: summaryScore ?? null,
      // e.g. { firstNameMatch: 'exact_match', addressLinesMatch: 'no_data_available', ... }
      matches: matches as Record<string, string | null>,
      fieldsSupplied: Object.keys(idParams),
      errorCode: errorCode ?? null,
      errorMessage: errorMessage ?? null,
    };
  }

  // --- SIM swap ---------------------------------------------------------------
  let simSwapStatus: CheckStatus;
  let simSwap: CheckDetails['simSwap'];
  if (!runsFraudChecks(tier)) {
    simSwapStatus = 'skipped';
    simSwap = { skipReason: 'not_required_for_tier' };
  } else if (lineType && !SIM_LINE_TYPES.has(lineType)) {
    // Requested anyway (one round-trip), but a non-mobile result is meaningless.
    simSwapStatus = 'skipped';
    simSwap = { skipReason: 'not_mobile' };
  } else {
    const ss = result.simSwap;
    const errorCode = ss?.errorCode ?? null;
    simSwapStatus = errorCode ? 'unavailable' : 'completed';
    // twilio-node 5.x converts `sim_swap` but passes the nested `last_sim_swap`
    // through raw (snake_case), despite its typings. Read both spellings.
    const last = (ss?.lastSimSwap ?? {}) as Record<string, unknown>;
    const lastSwapDate = (last.lastSimSwapDate ?? last.last_sim_swap_date) as Date | string | null | undefined;
    simSwap = {
      lastSimSwapDate: lastSwapDate ? new Date(lastSwapDate).toISOString() : null,
      swappedPeriod: ((last.swappedPeriod ?? last.swapped_period) as string | undefined) ?? null,
      swappedInPeriod: ((last.swappedInPeriod ?? last.swapped_in_period) as boolean | undefined) ?? null,
      carrierName: ss?.carrierName ?? null,
      errorCode,
    };
  }

  const outcome: LookupOutcome = {
    valid: result.valid,
    lineType,
    lineTypeCarrier: lti?.carrierName ?? null,
    ownershipStatus,
    simSwapStatus,
    details: {
      lookup: {
        countryCode: result.countryCode,
        valid: result.valid,
        validationErrors: (result.validationErrors ?? []) as unknown as string[],
      },
      lineType: {
        errorCode: lti?.errorCode ?? null,
        mobileCountryCode: lti?.mobileCountryCode ?? null,
        mobileNetworkCode: lti?.mobileNetworkCode ?? null,
      },
      ownership,
      simSwap,
    },
  };

  log.info(
    {
      phoneNumber,
      valid: outcome.valid,
      lineType,
      ownershipStatus,
      summaryScore: ownership?.summaryScore,
      simSwapStatus,
      simSwapErrorCode: simSwap?.errorCode,
    },
    'Lookup checks complete',
  );
  return outcome;
}
