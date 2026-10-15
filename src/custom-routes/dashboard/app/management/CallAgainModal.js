/**
 * Call again on an existing caller-ID selection: same caller ID, same business,
 * no new selection. Only POST /functions/place-outbound-call.
 *
 * The server still checks the selection (not expired, lease still active,
 * on-behalf-of still verified), so a stale one returns a clear error here.
 */
import { useState } from 'react';
import { Modal } from '../components/Modal.js';
import { api } from '../lib/api.js';
import { errorText, relative, scenarioLabel } from '../lib/format.js';
import { Badge, Button, Notice, html } from '../lib/ui.js';
import { CallParamsFields, useCallParams } from './CallParamsFields.js';

export function CallAgainModal({ user, selection, onClose, onDone }) {
  const callParams = useCallParams(user);
  const [busy, setBusy] = useState(false);
  const [call, setCall] = useState(null);
  const [error, setError] = useState(null);

  async function placeCall() {
    setError(null);
    setBusy(true);
    try {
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
        <${Button} kind="primary" disabled=${busy} onClick=${placeCall}>${busy ? 'Calling…' : 'Call again'}<//>`;

  return html`
    <${Modal} title=${`Call again for ${user.externalCustomerId}`} onClose=${onClose} footer=${footer} wide>
      <dl class="kv">
        <dt>Scenario</dt><dd>${scenarioLabel(selection.type)}</dd>
        <dt>From</dt><dd><code>${selection.caller_id}</code></dd>
        <dt>Business</dt><dd><code>${selection.destination}</code></dd>
        <dt>Selection</dt><dd><code>${selection.selection_id}</code> · ${selection.calls_placed} call(s) so far · expires ${relative(selection.expires_at)}</dd>
      </dl>
      ${call
        ? html`<${Notice} tone="good">
            Call placed from <strong>${call.from}</strong> to <strong>${selection.destination}</strong>.
            <code>${call.callSid}</code> <${Badge} value=${call.callStatus} />
          <//>`
        : html`<${CallParamsFields} state=${callParams} />`}
      ${error && html`<${Notice} tone="bad">${errorText(error)}<//>`}
    <//>
  `;
}
