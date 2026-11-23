/**
 * The destination line-type flag from validate-authority (warn mode), shown
 * before a call is placed so the operator can decide. See
 * docs/caller-id/selection.md#destination-line-type-tcpa.
 */
import { Notice, html } from '../lib/ui.js';

const FLAGS = ['destination_is_mobile', 'destination_line_type_unavailable'];

/** True if the selection's authority reasons flag the destination. */
export const destinationFlagged = (reasons = []) => reasons.some((r) => FLAGS.includes(r));

/** Small amber pill marking a selection whose business number is a mobile. */
export function MobileBadge({ reasons = [] }) {
  if (!reasons.includes('destination_is_mobile')) return null;
  return html`<span
    class="badge badge-warn badge-icon"
    title="The business number is a mobile: an AI voice call may need the called party's prior consent (TCPA)"
  >
    <svg viewBox="0 0 24 24" width="11" height="11" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
      <rect x="6" y="2" width="12" height="20" rx="2.5" /><line x1="11" y1="18" x2="13" y2="18" />
    </svg>
    mobile
  </span>`;
}

export function DestinationWarning({ reasons = [] }) {
  if (reasons.includes('destination_is_mobile'))
    return html`<${Notice} tone="warn">
      <strong>This business number is a mobile.</strong> Calls with an AI voice to a mobile number may need the called
      party's prior consent (TCPA). Only call if you have it. The check is in <code>warn</code> mode, so the call isn't
      blocked; set <code>CALLER_ID_DESTINATION_LINE_TYPE_CHECK=deny</code> to refuse these.
    <//>`;
  if (reasons.includes('destination_line_type_unavailable'))
    return html`<${Notice} tone="warn">
      <strong>Couldn't check whether this number is a mobile</strong> (Lookup failed). If it is, an AI voice call may
      need the called party's prior consent (TCPA).
    <//>`;
  return null;
}
