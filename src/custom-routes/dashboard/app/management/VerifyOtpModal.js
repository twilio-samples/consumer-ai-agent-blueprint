/** Enter the OTP the user received (POST /onboarding/verify-otp), or resend it. */
import { useState } from 'react';
import { Modal } from '../components/Modal.js';
import { api } from '../lib/api.js';
import { errorText } from '../lib/format.js';
import { useAction } from '../lib/hooks.js';
import { Badge, Button, Field, Notice, html } from '../lib/ui.js';

export function VerifyOtpModal({ user, onClose, onDone }) {
  const [code, setCode] = useState('');
  const [status, setStatus] = useState(user.checks.possession.status);
  const [message, setMessage] = useState(null);

  const verify = useAction(async () => {
    const res = await api.verifyOtp(user.externalCustomerId, code.trim());
    const next = res.data.user.checks.possession.status;
    setStatus(next);
    setMessage(next === 'approved' ? null : next === 'pending' ? 'That code was not accepted. Try again.' : `Verification ${next}. Resend a new code.`);
    onDone();
    if (next === 'approved') setTimeout(onClose, 600);
  });

  const resend = useAction(async (channel) => {
    const res = await api.resendOtp(user.externalCustomerId, channel);
    setStatus(res.data.user.checks.possession.status);
    setMessage(`New code sent by ${channel === 'call' ? 'voice call' : 'SMS'} to ${user.phoneNumber}.`);
    onDone();
  });

  return html`
    <${Modal}
      title=${`Verify ${user.externalCustomerId}`}
      onClose=${onClose}
      footer=${html`
        <${Button} disabled=${resend.busy} onClick=${() => resend.run('sms')}>Resend SMS<//>
        <${Button} disabled=${resend.busy} onClick=${() => resend.run('call')}>Resend by call<//>
        <${Button} kind="primary" disabled=${!/^\d{4,10}$/.test(code.trim()) || verify.busy} onClick=${() => verify.run()}>
          ${verify.busy ? 'Checking…' : 'Verify'}
        <//>
      `}
    >
      <p>A code was sent to <strong>${user.phoneNumber}</strong>. Possession: <${Badge} value=${status} /></p>
      <${Field} label="Code">
        <input inputmode="numeric" value=${code} onInput=${(e) => setCode(e.target.value)} autofocus />
      <//>
      ${message && html`<${Notice} tone=${status === 'approved' ? 'good' : 'info'}>${message}<//>`}
      ${(verify.error || resend.error) && html`<${Notice} tone="bad">${errorText(verify.error || resend.error)}<//>`}
    <//>
  `;
}
