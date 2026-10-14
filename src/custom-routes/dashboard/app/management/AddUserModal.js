/**
 * Onboard a new user (POST /onboarding/new-user).
 *
 * The external customer ID is entered by the operator. If it already exists we
 * warn: re-posting UPDATES that user (it does not create a second one):
 *   - tier change or an expired record resets the expiry
 *   - an approved OTP is kept only if the phone number is unchanged and the
 *     record hasn't expired; otherwise a new OTP is sent
 */
import { useState } from 'react';
import { Modal } from '../components/Modal.js';
import { api } from '../lib/api.js';
import { errorText } from '../lib/format.js';
import { useAction } from '../lib/hooks.js';
import { Button, Field, Notice, html } from '../lib/ui.js';

const IDENTITY_FIELDS = [
  ['firstName', 'First name'],
  ['lastName', 'Last name'],
  ['addressLine1', 'Address line 1'],
  ['addressLine2', 'Address line 2'],
  ['city', 'City'],
  ['state', 'State'],
  ['postalCode', 'Postal code'],
  ['countryCode', 'Country code (e.g. US)'],
  ['dateOfBirth', 'Date of birth (YYYY-MM-DD)'],
  ['nationalId', 'National ID'],
];

export function AddUserModal({ existingIds, onClose, onDone, initial }) {
  const [form, setForm] = useState({
    externalCustomerId: initial?.externalCustomerId ?? '',
    phoneNumber: initial?.phoneNumber ?? '',
    tier: initial?.tier ?? 'full',
    termsVersion: initial?.termsVersion ?? 'v1',
    otpChannel: 'sms',
  });
  const [identity, setIdentity] = useState({});
  const [showIdentity, setShowIdentity] = useState(false);
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });

  const id = form.externalCustomerId.trim();
  const isUpdate = existingIds.has(id);

  const submit = useAction(async () => {
    const cleanIdentity = Object.fromEntries(Object.entries(identity).filter(([, v]) => v?.trim()));
    const res = await api.onboard({
      ...form,
      externalCustomerId: id,
      phoneNumber: form.phoneNumber.trim(),
      termsAcceptedAt: new Date().toISOString(),
      ...(Object.keys(cleanIdentity).length && { identity: cleanIdentity }),
    });
    onDone(res.data.user);
    return res.data.user;
  });

  const valid = id && /^\+[1-9]\d{6,14}$/.test(form.phoneNumber.trim());

  return html`
    <${Modal}
      title=${isUpdate ? `Update user ${id}` : 'Onboard a new user'}
      onClose=${onClose}
      footer=${html`
        <${Button} onClick=${onClose}>Cancel<//>
        <${Button} kind="primary" disabled=${!valid || submit.busy} onClick=${() => submit.run()}>
          ${submit.busy ? 'Submitting…' : isUpdate ? 'Update user' : 'Onboard & send OTP'}
        <//>
      `}
    >
      <div class="form-grid">
        <${Field} label="External customer ID" hint="Your platform's ID for this user. Must be unique.">
          <input value=${form.externalCustomerId} onInput=${set('externalCustomerId')} autofocus />
        <//>
        <${Field} label="Phone number" hint="E.164, e.g. +13125550123">
          <input value=${form.phoneNumber} onInput=${set('phoneNumber')} placeholder="+1…" />
        <//>
        <${Field} label="Tier" hint="trial: OTP + line type · full: adds identity match + SIM swap">
          <select value=${form.tier} onChange=${set('tier')}>
            <option value="full">full</option>
            <option value="trial">trial</option>
          </select>
        <//>
        <${Field} label="OTP channel">
          <select value=${form.otpChannel} onChange=${set('otpChannel')}>
            <option value="sms">SMS</option>
            <option value="call">Voice call</option>
          </select>
        <//>
        <${Field} label="Terms version" hint="Terms are recorded as accepted now">
          <input value=${form.termsVersion} onInput=${set('termsVersion')} />
        <//>
      </div>

      ${isUpdate &&
      html`<${Notice} tone="warn">
        <strong>${id} already exists — this will update that user</strong>, not create a new one. Changing the tier, or
        re-onboarding an expired user, resets the expiry. An approved OTP is kept only if the phone number is unchanged
        and the record hasn't expired; otherwise a new code is sent.
      <//>`}

      <button class="link" onClick=${() => setShowIdentity(!showIdentity)}>
        ${showIdentity ? '▾' : '▸'} Identity details (optional — used for identity match on the full tier)
      </button>
      ${showIdentity &&
      html`<div class="form-grid">
        ${IDENTITY_FIELDS.map(
          ([k, label]) => html`<${Field} key=${k} label=${label}>
            <input value=${identity[k] ?? ''} onInput=${(e) => setIdentity({ ...identity, [k]: e.target.value })} />
          <//>`,
        )}
      </div>
      <p class="muted small">Identity details are sent to Twilio and never stored.</p>`}

      ${submit.error && html`<${Notice} tone="bad">${errorText(submit.error)}<//>`}
    <//>
  `;
}
