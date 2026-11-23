/**
 * Destination line type: is the business the AI is about to call on a mobile?
 *
 * TCPA treats AI-generated voices as an "artificial voice", and calls with one
 * to a wireless number need the called party's prior consent. Public business
 * numbers are usually landline or VoIP, but a sole trader's "business line" may
 * be their mobile. This looks the destination up (Lookup v2 Line Type
 * Intelligence) so the authority policy can flag or refuse it.
 *
 * Mode (CALLER_ID_DESTINATION_LINE_TYPE_CHECK): off | warn (default) | deny.
 * Only runs for `target: business`; calling the onboarded user themselves is a
 * different consent question.
 *
 * Cost: one paid Lookup per destination, reused for REUSE_DAYS from the last
 * selection that checked it (stored in the selection's authority signals).
 *
 * This is a guard rail, not legal advice: check your obligations with counsel.
 */
import type { Twilio } from 'twilio';
import type { DestinationLineTypeCheck } from '../../../../config.js';
import { selections } from '../../../../db/caller-id-inventory.js';
import { createChildLogger } from '../../../../logger/index.js';
import type { CallerIdTarget } from '../../.utils/types.js';

const log = createChildLogger('destination-line-type');

/** Lookup line types treated as wireless. Extend if your counsel says so. */
export const RESTRICTED_DESTINATION_LINE_TYPES = new Set(['mobile']);

const REUSE_DAYS = 30;

export interface DestinationLineType {
  mode: DestinationLineTypeCheck;
  /** `lookup` = fetched now, `reused` = from a recent selection, `skipped` = not checked. */
  source: 'lookup' | 'reused' | 'skipped';
  /** Why it wasn't checked, when `source` is `skipped`. */
  skipReason?: 'check_off' | 'target_not_business' | 'not_authorised';
  lineType?: string | null;
  carrier?: string | null;
  checkedAt?: string;
  /** Set when Lookup failed; `lineType` is then unknown. */
  error?: string;
  /** True when `lineType` is one of RESTRICTED_DESTINATION_LINE_TYPES. */
  restricted?: boolean;
}

/** A restricted (mobile) destination is logged as a warning so it stands out. */
function logResult(destination: string, lineType: string | null, restricted: boolean, mode: DestinationLineTypeCheck, source: string): void {
  if (restricted) {
    log.warn({ destination, lineType, mode, source }, `Business destination is a ${lineType} number (TCPA: AI voice may need prior consent)`);
  } else {
    log.info({ destination, lineType, source }, 'Destination line type checked');
  }
}

export async function checkDestinationLineType(
  twilioClient: Twilio,
  destination: string,
  target: CallerIdTarget,
  mode: DestinationLineTypeCheck,
): Promise<DestinationLineType> {
  if (mode === 'off') return { mode, source: 'skipped', skipReason: 'check_off' };
  if (target !== 'business') return { mode, source: 'skipped', skipReason: 'target_not_business' };

  const since = new Date(Date.now() - REUSE_DAYS * 24 * 60 * 60 * 1000).toISOString();
  const recent = selections.recentDestinationLineType(destination, since);
  if (recent) {
    const restricted = RESTRICTED_DESTINATION_LINE_TYPES.has(recent.lineType ?? '');
    logResult(destination, recent.lineType, restricted, mode, 'reused');
    return { mode, source: 'reused', ...recent, restricted };
  }

  try {
    const result = await twilioClient.lookups.v2.phoneNumbers(destination).fetch({ fields: 'line_type_intelligence' });
    // The SDK converts nested package objects to camelCase (see onboarding/.utils/checks/lookup.ts).
    const lti = result.lineTypeIntelligence;
    const errorCode = lti?.errorCode ?? null;
    if (errorCode) throw Object.assign(new Error(`Line type intelligence error ${errorCode}`), { code: errorCode });
    // No line type (e.g. an invalid number) is "couldn't check", never "not a mobile":
    // deny mode must fail closed. Errors aren't reused, so it's looked up again next time.
    if (!result.valid) return { mode, source: 'lookup', lineType: null, error: 'invalid_number' };
    if (!lti?.type) return { mode, source: 'lookup', lineType: null, error: 'line_type_unknown' };
    const lineType = lti.type;
    const restricted = RESTRICTED_DESTINATION_LINE_TYPES.has(lineType ?? '');
    logResult(destination, lineType, restricted, mode, 'lookup');
    return {
      mode,
      source: 'lookup',
      lineType,
      carrier: lti?.carrierName ?? null,
      checkedAt: new Date().toISOString(),
      restricted,
    };
  } catch (err) {
    const code = (err as { code?: number | string }).code;
    log.warn({ err, destination }, 'Destination line type lookup failed');
    return { mode, source: 'lookup', lineType: null, error: code ? `lookup_error_${code}` : 'lookup_failed' };
  }
}
