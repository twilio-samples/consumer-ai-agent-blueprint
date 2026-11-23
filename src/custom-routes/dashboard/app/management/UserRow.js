/**
 * One onboarded user: a summary row, plus (when expanded) a detail row with
 * everything else and sub-rows for what they currently hold.
 */
import { Fragment } from 'react';
import { formatTime, relative, scenarioLabel, tierLabel } from '../lib/format.js';
import { Badge, Button, ErrorBadge, JsonBlock, html } from '../lib/ui.js';
import { MobileBadge } from './DestinationWarning.js';

const COLUMNS = 9;

function Holdings({ user, onRelease, onCallAgain }) {
  const { leases, dedicated, verifiedCallerId } = user.holdings;
  const selections = user.activeSelections;
  const nothing = !leases.length && !dedicated && !verifiedCallerId && !selections.length;
  if (nothing) return html`<p class="muted small">Holds no numbers and has no active caller-ID selections.</p>`;

  return html`
    <table class="subtable">
      <thead><tr><th>Kind</th><th>Number</th><th>Detail</th><th>Since</th><th>Expires</th><th></th></tr></thead>
      <tbody>
        ${leases.map(
          (l) => html`<tr key=${l.lease_id}>
            <td><${Badge} value="lease" /></td>
            <td><code>${l.pool_number}</code></td>
            <td>business <code>${l.business_number}</code>${l.purpose ? ` · ${l.purpose}` : ''}</td>
            <td>${formatTime(l.leased_at)}</td>
            <td>${relative(l.expires_at)}</td>
            <td><${Button} small kind="danger" onClick=${() => onRelease({ leaseId: l.lease_id })}>Release<//></td>
          </tr>`,
        )}
        ${dedicated &&
        html`<tr>
          <td><${Badge} value="dedicated" /></td>
          <td><code>${dedicated.phone_number}</code></td>
          <td>owned by this user</td>
          <td>${formatTime(dedicated.assigned_at)}</td>
          <td class="muted">until released</td>
          <td><${Button} small kind="danger" onClick=${() => onRelease({ type: 'unique' })}>Release<//></td>
        </tr>`}
        ${verifiedCallerId &&
        html`<tr>
          <td><${Badge} value="verified caller ID" /></td>
          <td><code>${verifiedCallerId.phone_number}</code></td>
          <td><${Badge} value=${verifiedCallerId.status} /></td>
          <td>${formatTime(verifiedCallerId.verified_at)}</td>
          <td>${verifiedCallerId.expires_at ? relative(verifiedCallerId.expires_at) : '—'}</td>
          <td><${Button} small kind="danger" onClick=${() => onRelease({ type: 'on-behalf-of' })}>Release<//></td>
        </tr>`}
        ${selections.map(
          (s) => html`<tr key=${s.selection_id}>
            <td><${Badge} value="selection" /></td>
            <td><code>${s.caller_id}</code></td>
            <td>${scenarioLabel(s.type)} → <code>${s.destination}</code> · ${s.calls_placed} call(s)${s.purpose ? ` · ${s.purpose}` : ''}</td>
            <td>${formatTime(s.created_at)}</td>
            <td class="muted" title="Can place calls until then: its number's expiry (one-way: a fixed max age after selection), capped at the user's onboarding expiry">${relative(s.expires_at)}</td>
            <td>
              <span class="cell-inline">
                <${Button} small onClick=${() => onCallAgain(s)} title="Place another call on this selection (same caller ID, same business)">Call again<//>
                <${MobileBadge} reasons=${s.reasons} />
              </span>
            </td>
          </tr>`,
        )}
      </tbody>
    </table>
  `;
}

export function UserRow({ user, expanded, onToggle, onVerify, onCall, onCallAgain, onEdit, onDelete, onRelease }) {
  const c = user.checks;
  const holdingCount =
    user.holdings.leases.length + (user.holdings.dedicated ? 1 : 0) + (user.holdings.verifiedCallerId ? 1 : 0);
  const needsOtp = c.possession.status !== 'approved';

  return html`
    <${Fragment}>
      <tr class=${`user-row${expanded ? ' expanded' : ''}${user.expired ? ' row-expired' : ''}`} onClick=${onToggle}>
        <td class="chevron">${expanded ? '▾' : '▸'}</td>
        <td><strong>${user.externalCustomerId}</strong></td>
        <td><code>${user.phoneNumber}</code></td>
        <td><span class="badge">${tierLabel(user.tier)}</span></td>
        <td><${Badge} value=${c.possession.status} /> <${ErrorBadge} code=${c.possession.errorCode} message=${c.possession.errorMessage} /></td>
        <td><${Badge} value=${c.ownership.status} /> <${ErrorBadge} code=${c.ownership.errorCode} message=${c.ownership.errorMessage} />${c.ownership.summaryScore != null ? html` <span class="muted small">${c.ownership.summaryScore}</span>` : ''}</td>
        <td>${user.expired ? html`<${Badge} value="expired" />` : relative(user.expiresAt)}</td>
        <td>${holdingCount || html`<span class="muted">0</span>`}</td>
        <td class="row-actions" onClick=${(e) => e.stopPropagation()}>
          ${needsOtp && html`<${Button} small kind="primary" onClick=${onVerify}>Verify<//>`}
          <${Button} small kind=${needsOtp ? 'secondary' : 'primary'} onClick=${onCall} disabled=${user.expired} title=${user.expired ? 'Onboarding expired — re-onboard first' : ''}>Call<//>
          <${Button} small onClick=${onEdit}>Edit<//>
          <${Button} small kind="danger" onClick=${onDelete}>Delete<//>
        </td>
      </tr>
      ${expanded &&
      html`<tr class="detail-row">
        <td></td>
        <td colspan=${COLUMNS - 1}>
          <div class="detail-grid">
            <dl class="kv">
              <dt>Line type</dt><dd>${user.lineType ?? '—'} ${user.lineTypeCarrier ? `(${user.lineTypeCarrier})` : ''}</dd>
              <dt>SIM swap</dt><dd><${Badge} value=${c.simSwap.status} /> <${ErrorBadge} code=${c.simSwap.errorCode} /></dd>
              <dt>Device intel</dt><dd><${Badge} value=${c.deviceIntelligence.status} /></dd>
              <dt>OTP</dt><dd>${c.possession.channel ?? '—'} · sent ${c.possession.sendCount ?? 0}× ${c.possession.approvedAt ? `· approved ${formatTime(c.possession.approvedAt)}` : ''}</dd>
              <dt>Terms</dt><dd>${user.termsVersion} · ${formatTime(user.termsAcceptedAt)}</dd>
              <dt>Created</dt><dd>${formatTime(user.createdAt)}</dd>
              <dt>Expires</dt><dd>${formatTime(user.expiresAt)}</dd>
            </dl>
            <details>
              <summary>All check details</summary>
              <${JsonBlock} value=${c} />
            </details>
          </div>
          <h4 class="section-title">Holds & active selections</h4>
          <${Holdings} user=${user} onRelease=${onRelease} onCallAgain=${onCallAgain} />
        </td>
      </tr>`}
    <//>
  `;
}
