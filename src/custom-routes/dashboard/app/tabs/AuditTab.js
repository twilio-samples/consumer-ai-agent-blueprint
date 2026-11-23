/**
 * Audit: what the system recorded.
 *   Active calls   calls in progress (from the events table)
 *   Leases         active leases, who holds them, release button
 *   Selections     every caller-ID decision (granted / denied / pending / released)
 *   Calls          every place-outbound-call attempt
 *   Events         lifecycle log, filterable; click a conference to see its timeline
 *   Traceback      find a call by CallSid or numbers + time; who it was for and on what authority
 */
import { useState } from 'react';
import { api } from '../lib/api.js';
import { errorText, formatTime, relative, scenarioLabel } from '../lib/format.js';
import { usePolling } from '../lib/hooks.js';
import { Badge, Button, Empty, JsonBlock, Notice, html } from '../lib/ui.js';
import { TracebackView } from './TracebackView.js';

const VIEWS = [
  ['active', 'Active calls'],
  ['leases', 'Active leases'],
  ['selections', 'Caller-ID selections'],
  ['calls', 'Outbound attempts'],
  ['events', 'Events'],
  ['traceback', 'Traceback'],
];

function ActiveCalls() {
  const { data, error } = usePolling(api.activeCalls);
  if (error) return html`<${Notice} tone="bad">${errorText(error)}<//>`;
  const calls = data?.calls ?? [];
  if (!calls.length) return html`<${Empty}>No calls in progress.<//>`;
  return html`<table class="table">
    <thead><tr><th>Started</th><th>Direction</th><th>From</th><th>To</th><th>Customer</th><th>Scenario</th><th>Call</th></tr></thead>
    <tbody>${calls.map(
      (c) => html`<tr key=${c.eventId}>
        <td>${formatTime(c.occurredAt)} <span class="muted small">${relative(c.occurredAt)}</span></td>
        <td><${Badge} value=${c.direction} /></td>
        <td><code>${c.fromNumber}</code></td>
        <td><code>${c.toNumber}</code></td>
        <td>${c.externalCustomerId ?? html`<span class="muted">—</span>`}</td>
        <td>${c.data.scenario ? scenarioLabel(c.data.scenario) : '—'} ${c.data.isLeaseCallback ? html`<${Badge} value="callback" />` : ''}</td>
        <td><code class="small">${c.conferenceName}</code></td>
      </tr>`,
    )}</tbody>
  </table>`;
}

function Leases({ onChange }) {
  const { data, error, reload } = usePolling(api.auditLeases);
  const [flash, setFlash] = useState(null);
  async function release(l) {
    if (!confirm(`Release lease on ${l.pool_number} (${l.external_customer_id} → ${l.business_number})?`)) return;
    try {
      await api.release({ externalCustomerId: l.external_customer_id, leaseId: l.lease_id });
      setFlash({ tone: 'good', text: `Released ${l.pool_number}.` });
    } catch (err) {
      setFlash({ tone: 'bad', text: errorText(err) });
    }
    reload();
    onChange?.();
  }
  if (error) return html`<${Notice} tone="bad">${errorText(error)}<//>`;
  const leases = data?.leases ?? [];
  return html`
    ${flash && html`<${Notice} tone=${flash.tone}>${flash.text}<//>`}
    ${!leases.length
      ? html`<${Empty}>No active leases.<//>`
      : html`<table class="table">
          <thead><tr><th>Leased number</th><th>Customer</th><th>Business</th><th>Purpose</th><th>Leased</th><th>Expires</th><th>Last call</th><th></th></tr></thead>
          <tbody>${leases.map(
            (l) => html`<tr key=${l.lease_id}>
              <td><code>${l.pool_number}</code></td>
              <td><strong>${l.external_customer_id}</strong></td>
              <td><code>${l.business_number}</code></td>
              <td>${l.purpose ?? html`<span class="muted">—</span>`}</td>
              <td>${formatTime(l.leased_at)}</td>
              <td>${relative(l.expires_at)}</td>
              <td>${l.last_call_at ? relative(l.last_call_at) : '—'}</td>
              <td><${Button} small kind="danger" onClick=${() => release(l)}>Release<//></td>
            </tr>`,
          )}</tbody>
        </table>`}
  `;
}

function Selections() {
  const { data, error } = usePolling(api.auditSelections);
  const [open, setOpen] = useState(null);
  if (error) return html`<${Notice} tone="bad">${errorText(error)}<//>`;
  const rows = data?.selections ?? [];
  if (!rows.length) return html`<${Empty}>No caller-ID selections yet.<//>`;
  return html`<table class="table">
    <thead><tr><th>When</th><th>Customer</th><th>Scenario</th><th>Outcome</th><th>Caller ID</th><th>Destination</th><th>Reason</th></tr></thead>
    <tbody>${rows.map(
      (s) => html`
        <tr key=${s.selection_id} class="clickable" onClick=${() => setOpen(open === s.selection_id ? null : s.selection_id)}>
          <td>${formatTime(s.created_at)}</td>
          <td>${s.external_customer_id}</td>
          <td>${scenarioLabel(s.type)}</td>
          <td><${Badge} value=${s.outcome} />${s.revoked_at && html` <span title=${`Revoked ${formatTime(s.revoked_at)}: ${s.revoked_reason ?? ''}`}><${Badge} value="revoked" /></span>`}</td>
          <td><code>${s.caller_id ?? '—'}</code></td>
          <td><code>${s.destination}</code>${s.purpose && html`<div class="muted small">${s.purpose}</div>`}</td>
          <td class="small">${s.reason ?? (s.authority?.reasons?.join(', ') || '')}</td>
        </tr>
        ${open === s.selection_id &&
        html`<tr class="detail-row"><td colspan="7">
          <p class="small">Selection <code>${s.selection_id}</code>${s.lease_id ? html` · lease <code>${s.lease_id}</code>` : ''}</p>
          <${JsonBlock} value=${{ authority: s.authority }} />
        </td></tr>`}
      `,
    )}</tbody>
  </table>`;
}

function Calls() {
  const { data, error } = usePolling(api.auditCalls);
  if (error) return html`<${Notice} tone="bad">${errorText(error)}<//>`;
  const rows = data?.calls ?? [];
  if (!rows.length) return html`<${Empty}>No outbound call attempts yet.<//>`;
  return html`<table class="table">
    <thead><tr><th>When</th><th>Customer</th><th>From</th><th>To</th><th>Outcome</th><th>Call status</th><th>Reason</th><th>Selection</th></tr></thead>
    <tbody>${rows.map(
      (c) => html`<tr key=${c.attempt_id}>
        <td>${formatTime(c.created_at)}</td>
        <td>${c.external_customer_id ?? '—'}</td>
        <td><code>${c.caller_id ?? '—'}</code></td>
        <td><code>${c.destination}</code></td>
        <td><${Badge} value=${c.outcome} /></td>
        <td><${Badge} value=${c.call_status} /></td>
        <td class="small">${c.reason ?? ''}</td>
        <td><code class="small">${c.selection_id?.slice(0, 12)}…</code></td>
      </tr>`,
    )}</tbody>
  </table>`;
}

function Events() {
  const [filter, setFilter] = useState({ type: '', customer: '', conference: '' });
  const query = Object.fromEntries(Object.entries(filter).filter(([, v]) => v));
  const { data, error } = usePolling(() => api.auditEvents(query), 5000, [JSON.stringify(query)]);
  const types = data?.eventTypes ?? {};
  const rows = data?.events ?? [];
  const set = (k) => (e) => setFilter({ ...filter, [k]: e.target.value });

  return html`
    <div class="toolbar">
      <select value=${filter.type} onChange=${set('type')}>
        <option value="">All event types</option>
        ${Object.entries(types).map(([k, label]) => html`<option key=${k} value=${k}>${k} — ${label}</option>`)}
      </select>
      <input placeholder="Customer ID" value=${filter.customer} onInput=${set('customer')} />
      <input placeholder="Conference (CallSid)" value=${filter.conference} onInput=${set('conference')} />
      ${(filter.type || filter.customer || filter.conference) &&
      html`<${Button} small onClick=${() => setFilter({ type: '', customer: '', conference: '' })}>Clear<//>`}
    </div>
    ${filter.conference && html`<p class="muted small">Timeline for one call (newest first).</p>`}
    ${error
      ? html`<${Notice} tone="bad">${errorText(error)}<//>`
      : !rows.length
        ? html`<${Empty}>No events match.<//>`
        : html`<table class="table">
            <thead><tr><th>When</th><th>Event</th><th>Customer</th><th>Direction</th><th>From → To</th><th>Detail</th><th>Call</th></tr></thead>
            <tbody>${rows.map(
              (e) => html`<tr key=${e.eventId}>
                <td>${formatTime(e.occurredAt)}</td>
                <td title=${types[e.type] ?? ''}><code>${e.type}</code></td>
                <td>${e.externalCustomerId ?? '—'}</td>
                <td>${e.direction ?? '—'}</td>
                <td class="small">${e.fromNumber ?? ''}${e.toNumber ? ` → ${e.toNumber}` : ''}</td>
                <td class="small">${Object.entries(e.data).filter(([, v]) => v !== null && v !== undefined).map(([k, v]) => `${k}=${v}`).join(' · ')}</td>
                <td>${e.conferenceName
                  ? html`<button class="link small" onClick=${() => setFilter({ ...filter, conference: e.conferenceName })}>${e.conferenceName.slice(0, 10)}…</button>`
                  : '—'}</td>
              </tr>`,
            )}</tbody>
          </table>`}
  `;
}

export function AuditTab({ onChange }) {
  const [view, setView] = useState('active');
  return html`
    <section>
      <nav class="subtabs">
        ${VIEWS.map(
          ([id, label]) => html`<button key=${id} class=${`subtab${id === view ? ' subtab-active' : ''}`} onClick=${() => setView(id)}>${label}</button>`,
        )}
      </nav>
      ${view === 'active' && html`<${ActiveCalls} />`}
      ${view === 'leases' && html`<${Leases} onChange=${onChange} />`}
      ${view === 'selections' && html`<${Selections} />`}
      ${view === 'calls' && html`<${Calls} />`}
      ${view === 'events' && html`<${Events} />`}
      ${view === 'traceback' && html`<${TracebackView} />`}
    </section>
  `;
}
