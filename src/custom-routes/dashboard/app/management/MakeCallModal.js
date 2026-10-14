/**
 * Make a call for a user: pick the scenario, fill in its fields, then
 *   1. POST /caller-id/selection
 *   2. POST /functions/place-outbound-call (with the returned selectionId)
 *
 * Scenario 1 (on-behalf-of) may first return 202 pending_verification: we show
 * the code, the user answers Twilio's verification call, then "Continue" asks
 * for the selection again and places the call.
 */
import { useState } from 'react';
import { Modal } from '../components/Modal.js';
import { api } from '../lib/api.js';
import { SCENARIOS, errorText, scenarioLabel } from '../lib/format.js';
import { Badge, Button, Field, Notice, html } from '../lib/ui.js';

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
  const [welcomeGreeting, setWelcomeGreeting] = useState(`Hi, I'm an AI assistant calling on behalf of ${user.externalCustomerId}.`);
  const [leaseTtlSeconds, setLeaseTtlSeconds] = useState(7200);
  const [purpose, setPurpose] = useState('');
  const [extraParams, setExtraParams] = useState('');

  const [step, setStep] = useState('form'); // form | verifying | busy | done
  const [pending, setPending] = useState(null);
  const [result, setResult] = useState(null);
  const [error, setError] = useState(null);

  const fields = SCENARIO_FIELDS[type];
  const validTo = /^\+[1-9]\d{6,14}$/.test(to.trim());

  /** Extra ConversationRelay params as key=value lines. */
  function parseExtra() {
    const out = {};
    for (const line of extraParams.split('\n')) {
      const i = line.indexOf('=');
      if (i > 0) out[line.slice(0, i).trim()] = line.slice(i + 1).trim();
    }
    return out;
  }

  async function selectAndCall() {
    setError(null);
    setStep('busy');
    try {
      const sel = await api.selectCallerId({
        type,
        externalCustomerId: user.externalCustomerId,
        destination: to.trim(),
        ...(fields.lease && { leaseTtlSeconds: Number(leaseTtlSeconds) }),
        ...(fields.lease && purpose.trim() && { purpose: purpose.trim() }),
      });
      if (sel.status === 202) {
        setPending(sel.data);
        setStep('verifying');
        onDone();
        return;
      }
      const call = await api.placeCall({
        selectionId: sel.data.selectionId,
        to: to.trim(),
        params: { ...parseExtra(), ...(welcomeGreeting.trim() && { welcomeGreeting: welcomeGreeting.trim() }) },
      });
      setResult({ selection: sel.data, call: call.data });
      setStep('done');
      onDone();
    } catch (err) {
      setError(err);
      setStep(pending ? 'verifying' : 'form');
    }
  }

  const footer =
    step === 'done'
      ? html`<${Button} kind="primary" onClick=${onClose}>Close<//>`
      : step === 'verifying'
        ? html`<${Button} onClick=${onClose}>Cancel<//>
            <${Button} kind="primary" onClick=${selectAndCall}>I've completed the call — continue<//>`
        : html`<${Button} onClick=${onClose}>Cancel<//>
            <${Button} kind="primary" disabled=${!validTo || step === 'busy'} onClick=${selectAndCall}>
              ${step === 'busy' ? 'Working…' : 'Select caller ID & call'}
            <//>`;

  return html`
    <${Modal} title=${`Make a call for ${user.externalCustomerId}`} onClose=${onClose} footer=${footer} wide>
      ${step === 'done'
        ? html`<${Notice} tone="good">
              Call placed from <strong>${result.call.from}</strong> to <strong>${to}</strong>.
            <//>
            <dl class="kv">
              <dt>Scenario</dt><dd>${scenarioLabel(type)}</dd>
              <dt>Selection</dt><dd><code>${result.selection.selectionId}</code></dd>
              ${result.selection.leaseId && html`<dt>Lease</dt><dd><code>${result.selection.leaseId}</code> (expires ${new Date(result.selection.expiresAt).toLocaleString()})</dd>`}
              <dt>Call SID</dt><dd><code>${result.call.callSid}</code> <${Badge} value=${result.call.callStatus} /></dd>
              <dt>Attempt</dt><dd><code>${result.call.attemptId}</code></dd>
            </dl>
            <p class="muted small">When the business answers, the AI joins. Watch the Audit tab for the call's events.</p>`
        : step === 'verifying'
          ? html`<${Notice} tone="warn">
                <strong>Verification needed.</strong> Twilio is calling <strong>${pending.phoneNumber}</strong> from
                +1 415-723-4000. Answer it and enter this code on the keypad:
              <//>
              <div class="big-code">${pending.validationCode}</div>
              <p class="muted small">
                When the call has finished, press continue. If you get this screen again with a new code, the earlier
                attempt didn't complete.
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
                <${Field} label="Business phone number" hint="E.164. The number the AI will call.">
                  <input value=${to} onInput=${(e) => setTo(e.target.value)} placeholder="+1…" autofocus />
                <//>
                ${fields.lease &&
                html`<${Field} label="Lease length" hint="How long callbacks from this business reach the agent">
                    <select value=${leaseTtlSeconds} onChange=${(e) => setLeaseTtlSeconds(e.target.value)}>
                      ${LEASE_PRESETS.map(([l, v]) => html`<option key=${v} value=${v}>${l}</option>`)}
                    </select>
                  <//>
                  <${Field} label="Purpose" hint="Given to the agent if the business calls back">
                    <input value=${purpose} onInput=${(e) => setPurpose(e.target.value)} placeholder="e.g. quote for gutter cleaning" />
                  <//>`}
              </div>

              <h3 class="section-title">ConversationRelay parameters</h3>
              <${Field} label="Welcome greeting" hint="What the AI says when the call connects">
                <textarea rows="2" value=${welcomeGreeting} onInput=${(e) => setWelcomeGreeting(e.target.value)}></textarea>
              <//>
              <${Field} label="Other parameters" hint="One per line, key=value (e.g. language=es-ES, voice=…). Passed to the call context.">
                <textarea rows="2" value=${extraParams} onInput=${(e) => setExtraParams(e.target.value)} placeholder="language=en-US"></textarea>
              <//>
            `}
      ${error && html`<${Notice} tone="bad">${errorText(error)}<//>`}
    <//>
  `;
}
