/**
 * Buy numbers into a pool. "How many" is required (default 1); everything else
 * narrows the search. "Preview" searches without buying.
 */
import { useState } from 'react';
import { Modal } from '../components/Modal.js';
import { api } from '../lib/api.js';
import { errorText } from '../lib/format.js';
import { Button, Field, Notice, html } from '../lib/ui.js';

export function AddPoolNumbersModal({ pool, label, onClose, onDone }) {
  const [count, setCount] = useState(1);
  const [country, setCountry] = useState('US');
  const [areaCode, setAreaCode] = useState('');
  const [region, setRegion] = useState('');
  const [locality, setLocality] = useState('');
  const [contains, setContains] = useState('');
  const [busy, setBusy] = useState(null); // 'preview' | 'buy'
  const [preview, setPreview] = useState(null);
  const [error, setError] = useState(null);

  const n = Number(count);
  const validCount = Number.isInteger(n) && n >= 1 && n <= 20;
  const body = (dryRun) => ({ count: n, country, areaCode, region, locality, contains, ...(dryRun && { dryRun: true }) });

  async function run(dryRun) {
    setError(null);
    setBusy(dryRun ? 'preview' : 'buy');
    try {
      const { data } = await api.addPoolNumbers(pool, body(dryRun));
      if (dryRun) setPreview(data.available);
      else onDone(data);
    } catch (err) {
      setError(err);
    }
    setBusy(null);
  }

  const footer = html`
    <${Button} onClick=${onClose}>Cancel<//>
    <${Button} disabled=${!validCount || !!busy} onClick=${() => run(true)}>${busy === 'preview' ? 'Searching…' : 'Preview'}<//>
    <${Button} kind="primary" disabled=${!validCount || !!busy} onClick=${() => run(false)}>
      ${busy === 'buy' ? 'Buying…' : `Buy ${validCount ? n : ''} number${n === 1 ? '' : 's'}`}
    <//>
  `;

  return html`
    <${Modal} title=${`Add numbers to the ${label.toLowerCase()}`} onClose=${onClose} footer=${footer}>
      <div class="form-grid">
        <${Field} label="How many (required)" hint="1-20">
          <input type="number" min="1" max="20" value=${count} onInput=${(e) => setCount(e.target.value)} autofocus />
        <//>
        <${Field} label="Country" hint="ISO code, e.g. US, CA, GB">
          <input value=${country} maxlength="2" onInput=${(e) => setCountry(e.target.value.toUpperCase())} />
        <//>
        <${Field} label="Area code" hint="Optional, e.g. 312">
          <input value=${areaCode} maxlength="3" inputmode="numeric" onInput=${(e) => setAreaCode(e.target.value.replace(/\D/g, ''))} placeholder="any" />
        <//>
        <${Field} label="Number contains" hint="Optional digits, e.g. 555">
          <input value=${contains} onInput=${(e) => setContains(e.target.value)} placeholder="any" />
        <//>
        <${Field} label="State / region" hint="Optional (US/CA), e.g. IL">
          <input value=${region} onInput=${(e) => setRegion(e.target.value)} placeholder="any" />
        <//>
        <${Field} label="City" hint="Optional (US/CA)">
          <input value=${locality} onInput=${(e) => setLocality(e.target.value)} placeholder="any" />
        <//>
      </div>
      <${Notice} tone="warn">Each number is billed monthly by Twilio until it's deactivated.<//>
      ${preview &&
      html`<${Notice} tone=${preview.length >= n ? 'info' : 'warn'}>
        ${preview.length
          ? html`${preview.length >= n ? 'Available' : `Only ${preview.length} available`}:
              ${preview.map((p) => html`<code key=${p.phoneNumber}>${p.phoneNumber}</code> `)}
              <div class="small">The actual numbers bought may differ if these are taken first.</div>`
          : 'No numbers match these criteria.'}
      <//>`}
      ${error && html`<${Notice} tone="bad">${errorText(error)}<//>`}
    <//>
  `;
}
