/**
 * Call again on an existing caller-ID selection: same caller ID, same business,
 * no new selection. The greetings stored on the selection are loaded for editing;
 * edits are saved back (PATCH .../greetings, which also updates the callback
 * greeting on the lease / dedicated number), then POST /functions/place-outbound-call.
 *
 * The server still checks the selection (not expired, lease still active,
 * on-behalf-of still verified), so a stale one returns a clear error here.
 *
 * A selection flagged by validate-authority (e.g. the business is on a mobile)
 * shows the warning, and the button asks for a deliberate "Call anyway".
 */
import { useState } from 'react';
import { Modal } from '../components/Modal.js';
import { api } from '../lib/api.js';
import { errorText, relative, scenarioLabel } from '../lib/format.js';
import { Badge, Button, Notice, html } from '../lib/ui.js';
import { CallParamsFields, useCallParams } from './CallParamsFields.js';
import { DestinationWarning, destinationFlagged } from './DestinationWarning.js';

export function CallAgainModal({ user, selection, onClose, onDone }) {
  const callParams = useCallParams({
    outboundGreeting: selection.outbound_greeting,
    inboundGreeting: selection.inbound_greeting,
  });
  const [busy, setBusy] = useState(false);
  const [call, setCall] = useState(null);
  const [error, setError] = useState(null);
  const flagged = destinationFlagged(selection.reasons);

  async function placeCall() {
    setError(null);
    setBusy(true);
    try {
      const greetings = callParams.greetings(selection.type);
      const changed =
        greetings.outboundGreeting !== (selection.outbound_greeting ?? '') ||
        (greetings.inboundGreeting !== undefined && greetings.inboundGreeting !== (selection.inbound_greeting ?? ''));
      if (changed) await api.setSelectionGreetings(selection.selection_id, greetings);
      const res = await api.placeCall({ selectionId: selection.selection_id, to: selection.destination, params: callParams.params() });
      setCall(res.data);
      onDone();
    } catch (err) {
      setError(err);
    }
    setBusy(false);
  }

  const footer = call
    ? html`<${Button} kind="primary" onClick=${onClose}>Close<//>`
    : html`<${Button} onClick=${onClose}>Cancel<//>
        <${Button} kind=${flagged ? 'danger' : 'primary'} disabled=${busy} onClick=${placeCall}>
          ${busy ? 'Calling…' : flagged ? 'Call anyway' : 'Call again'}
        <//>`;

  return html`
    <${Modal} title=${`Call again for ${user.externalCustomerId}`} onClose=${onClose} footer=${footer} wide>
      <dl class="kv">
        <dt>Scenario</dt><dd>${scenarioLabel(selection.type)}</dd>
        <dt>From</dt><dd><code>${selection.caller_id}</code></dd>
        <dt>Business</dt><dd><code>${selection.destination}</code></dd>
        ${selection.purpose && html`<dt>Purpose</dt><dd>${selection.purpose}</dd>`}
        <dt>Selection</dt><dd><code>${selection.selection_id}</code> · ${selection.calls_placed} call(s) so far · expires ${relative(selection.expires_at)}</dd>
      </dl>
      ${call
        ? html`<${Notice} tone="good">
            Call placed from <strong>${call.from}</strong> to <strong>${selection.destination}</strong>.
            <code>${call.callSid}</code> <${Badge} value=${call.callStatus} />
          <//>`
        : html`<${DestinationWarning} reasons=${selection.reasons} />
            <${CallParamsFields} state=${callParams} type=${selection.type} />`}
      ${error && html`<${Notice} tone="bad">${errorText(error)}<//>`}
    <//>
  `;
}
