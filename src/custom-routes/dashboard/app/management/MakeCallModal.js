/**
 * Make a call for a user: pick the scenario, fill in its fields, then
 *   1. POST /caller-id/selection (stores the outbound + inbound greetings on it)
 *   2. POST /functions/place-outbound-call (with the returned selectionId)
 *
 * Scenario 1 (on-behalf-of) may first return 202 pending_verification: we show
 * the code, the user answers Twilio's verification call, then "Continue" asks
 * for the selection again and places the call.
 *
 * If validate-authority flags the destination (e.g. a mobile, in warn mode), we
 * stop after step 1 and ask before dialling. Cancelling keeps the selection;
 * Call again on the user's row can still use it.
 */
import { useState } from 'react';
import { Modal } from '../components/Modal.js';
import { api } from '../lib/api.js';
import { SCENARIOS, errorText, phoneHint, scenarioLabel, toE164 } from '../lib/format.js';
import { Badge, Button, Field, Notice, html } from '../lib/ui.js';
import { CallParamsFields, useCallParams } from './CallParamsFields.js';
import { DestinationWarning, destinationFlagged } from './DestinationWarning.js';

/** Which extra fields each scenario needs. */
const SCENARIO_FIELDS = {
  'on-behalf-of': { lease: false, note: "The business sees the user's own number. It must be verified on the account first (one-time call to the user)." },
  'business-with-proxy': { lease: true, note: 'A leased number. If the business calls it back, the call reaches this user\'s agent.' },
  'business-one-way': { lease: false, note: 'A shared number. Callbacks hear the shared-number message.' },
  unique: { lease: false, note: "The user's dedicated number. The first request buys one (billed monthly)." },
};

const LEASE_PRESETS = [
  ['1 hour', 3600],
  ['2 hours', 7200],
  ['1 day', 86400],
  ['7 days', 604800],
  ['30 days', 2592000],
];

export function MakeCallModal({ user, onClose, onDone, initialType }) {
  const [type, setType] = useState(initialType ?? 'business-one-way');
  const [to, setTo] = useState('');
  const [leaseTtlSeconds, setLeaseTtlSeconds] = useState(7200);
  const [purpose, setPurpose] = useState('');
  const callParams = useCallParams();

  const [step, setStep] = useState('form'); // form | verifying | confirm | busy | done
  const [pending, setPending] = useState(null);
  const [flagged, setFlagged] = useState(null); // granted selection awaiting confirmation
  const [result, setResult] = useState(null);
  const [error, setError] = useState(null);

  const fields = SCENARIO_FIELDS[type];
  const dest = toE164(to);
  const validTo = !!dest;

  async function selectAndCall() {
    setError(null);
    setStep('busy');
    try {
      const sel = await api.selectCallerId({
        type,
        externalCustomerId: user.externalCustomerId,
        destination: dest,
        ...(fields.lease && { leaseTtlSeconds: Number(leaseTtlSeconds) }),
        ...(purpose.trim() && { purpose: purpose.trim() }),
        ...callParams.greetings(type),
      });
      if (sel.status === 202) {
        setPending(sel.data);
        setStep('verifying');
        onDone();
        return;
      }
      if (destinationFlagged(sel.data.authority?.reasons)) {
        setFlagged(sel.data);
        setStep('confirm');
        onDone();
        return;
      }
      await placeCall(sel.data);
    } catch (err) {
      setError(err);
      setStep(pending ? 'verifying' : 'form');
    }
  }

  async function placeCall(selection) {
    setError(null);
    setStep('busy');
    try {
      const call = await api.placeCall({ selectionId: selection.selectionId, to: dest, params: callParams.params() });
      setResult({ selection, call: call.data });
      setStep('done');
      onDone();
    } catch (err) {
      setError(err);
      setStep(flagged ? 'confirm' : pending ? 'verifying' : 'form');
    }
  }

  const footer =
    step === 'done'
      ? html`<${Button} kind="primary" onClick=${onClose}>Close<//>`
      : step === 'verifying'
        ? html`<${Button} onClick=${onClose}>Cancel<//>
            <${Button} kind="primary" onClick=${selectAndCall}>I've completed the call — continue<//>`
        : step === 'confirm'
          ? html`<${Button} onClick=${onClose}>Don't call<//>
              <${Button} kind="danger" onClick=${() => placeCall(flagged)}>Call anyway<//>`
        : html`<${Button} onClick=${onClose}>Cancel<//>
            <${Button} kind="primary" disabled=${!validTo || step === 'busy'} onClick=${selectAndCall}>
              ${step === 'busy' ? 'Working…' : 'Select caller ID & call'}
            <//>`;

  return html`
    <${Modal} title=${`Make a call for ${user.externalCustomerId}`} onClose=${onClose} footer=${footer} wide>
      ${step === 'done'
        ? html`<${Notice} tone="good">
              Call placed from <strong>${result.call.from}</strong> to <strong>${dest}</strong>.
            <//>
            <dl class="kv">
              <dt>Scenario</dt><dd>${scenarioLabel(type)}</dd>
              <dt>Selection</dt><dd><code>${result.selection.selectionId}</code></dd>
              ${result.selection.leaseId && html`<dt>Lease</dt><dd><code>${result.selection.leaseId}</code> (expires ${new Date(result.selection.expiresAt).toLocaleString()})</dd>`}
              <dt>Call SID</dt><dd><code>${result.call.callSid}</code> <${Badge} value=${result.call.callStatus} /></dd>
              <dt>Attempt</dt><dd><code>${result.call.attemptId}</code></dd>
            </dl>
            <p class="muted small">When the business answers, the AI joins. Watch the Audit tab for the call's events.</p>`
        : step === 'confirm'
          ? html`<${DestinationWarning} reasons=${flagged.authority?.reasons} />
              <dl class="kv">
                <dt>Business</dt><dd><code>${dest}</code></dd>
                <dt>Caller ID</dt><dd><code>${flagged.callerId}</code> (${scenarioLabel(type)})</dd>
                <dt>Selection</dt><dd><code>${flagged.selectionId}</code></dd>
              </dl>
              <p class="muted small">Nothing has been dialled yet. If you don't call now, the selection is kept: Call again on the user's row can use it later.</p>`
        : step === 'verifying'
          ? html`<${Notice} tone="warn">
                <strong>One-time verification.</strong> To show the user's own number as the caller ID, Twilio has to
                confirm they own it. Twilio is calling <strong>${pending.phoneNumber}</strong> from +1 415-723-4000:
                answer it and enter this code on the keypad.
              <//>
              <div class="big-code">${pending.validationCode}</div>
              <p class="muted small">
                When the call has finished, press continue. After this, calls skip this step until the verification
                expires (30 days by default). If you get this screen again with a new code, the earlier attempt didn't
                complete.
              </p>`
          : html`
              <div class="scenario-picker" role="radiogroup">
                ${Object.entries(SCENARIOS).map(
                  ([key, s]) => html`<button
                    key=${key}
                    role="radio"
                    aria-checked=${key === type}
                    class=${`scenario${key === type ? ' scenario-active' : ''}`}
                    onClick=${() => setType(key)}
                  >
                    <span class="scenario-n">${s.n}</span>${s.label}
                  </button>`,
                )}
              </div>
              <p class="muted small">${fields.note}</p>

              <div class="form-grid">
                <${Field} label="Business phone number" hint=${phoneHint(to, 'The number the AI will call (US numbers can skip the +1)')}>
                  <input value=${to} onInput=${(e) => setTo(e.target.value)} placeholder="+1…" autofocus />
                <//>
                <${Field}
                  label="Purpose (optional)"
                  hint=${fields.lease ? 'What the call is for. Given to the agent, kept for tracebacks, and used again if the business calls back' : 'What the call is for. Given to the agent and kept for tracebacks'}
                >
                  <input value=${purpose} onInput=${(e) => setPurpose(e.target.value)} placeholder="e.g. quote for gutter cleaning" />
                <//>
                ${fields.lease &&
                html`<${Field} label="Lease length" hint="How long callbacks from this business reach the agent">
                    <select value=${leaseTtlSeconds} onChange=${(e) => setLeaseTtlSeconds(e.target.value)}>
                      ${LEASE_PRESETS.map(([l, v]) => html`<option key=${v} value=${v}>${l}</option>`)}
                    </select>
                  <//>`}
              </div>

              <${CallParamsFields} state=${callParams} type=${type} />
            `}
      ${error && html`<${Notice} tone="bad">${errorText(error)}<//>`}
    <//>
  `;
}
