/**
 * Audit > Traceback: answer a traceback request from what it gives you
 * (a CallSid, or the calling / called numbers and a time). GET /dashboard/api/traceback.
 * Each matching call shows what authorised it, who it was for (with the consent
 * evidence snapshotted at selection time) and its event timeline.
 * See docs/concepts/traceback.md.
 */
import { useState } from 'react';
import { api } from '../lib/api.js';
import { errorText, formatTime, scenarioLabel, toE164 } from '../lib/format.js';
import { Badge, Button, Empty, Field, JsonBlock, Notice, html } from '../lib/ui.js';

const CONSENT_SOURCE = {
  selection_snapshot: 'snapshot taken when the call was authorised',
  current_record: "the user's current onboarding record (this selection predates snapshots)",
  none: 'none recorded: the selection predates snapshots and the user has since been deleted',
};

/** datetime-local value (local time) for "now", trimmed to minutes. */
function nowLocal() {
  const d = new Date();
  d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
  return d.toISOString().slice(0, 16);
}

const dash = html`<span class="muted">—</span>`;
const code = (v) => (v ? html`<code>${v}</code>` : dash);

function DestinationCheck({ check }) {
  if (!check) return html`<span class="muted">not checked (selection predates the check)</span>`;
  if (check.source === 'skipped') return html`<span class="muted">skipped (${check.skipReason})</span>`;
  return html`${check.lineType ? html`<${Badge} value=${check.lineType} />` : html`<${Badge} value=${check.error ?? 'unknown'} />`}
    <span class="muted small"> ${check.source}, mode ${check.mode}${check.checkedAt ? `, checked ${formatTime(check.checkedAt)}` : ''}</span>`;
}

function TraceCard({ call }) {
  const [raw, setRaw] = useState(false);
  const s = call.selection;
  const u = call.user;
  const c = u?.consent;
  return html`
    <div class="trace">
      <div class="trace-head">
        <code>${call.callSid}</code> <${Badge} value=${call.direction ?? 'unknown'} /> ${call.finalStatus && html`<${Badge} value=${call.finalStatus} />`}
        <span class="muted small">${call.startedAt ? formatTime(call.startedAt) : ''}</span>
      </div>
      <div class="trace-grid">
        <div>
          <h4>The call</h4>
          <dl class="kv">
            <dt>From</dt><dd>${code(call.from)}</dd>
            <dt>To</dt><dd>${code(call.to)}</dd>
            <dt>Purpose</dt><dd>${call.purpose ?? dash}</dd>
            <dt>Attempt</dt><dd>${call.attempt ? html`${code(call.attempt.attemptId)} ${call.attempt.outcome}` : dash}</dd>
            ${call.lease && html`<dt>Lease</dt><dd>${code(call.lease.leaseId)} ${call.lease.purpose ? `· ${call.lease.purpose}` : ''}</dd>`}
          </dl>
        </div>
        <div>
          <h4>Authorised by</h4>
          ${s
            ? html`<dl class="kv">
                <dt>Selection</dt><dd>${code(s.selectionId)} ${formatTime(s.createdAt)}</dd>
                <dt>Scenario</dt><dd>${scenarioLabel(s.type)}</dd>
                <dt>Authority</dt><dd><${Badge} value=${s.allowed ? 'allowed' : 'denied'} /> ${s.reasons.map((r) => html`<${Badge} key=${r} value=${r} /> `)}</dd>
                <dt>Destination</dt><dd><${DestinationCheck} check=${s.destinationCheck} /></dd>
                ${s.revokedAt && html`<dt>Revoked</dt><dd>${formatTime(s.revokedAt)} (${s.revokedReason})</dd>`}
              </dl>`
            : html`<p class="muted small">${call.direction === 'outbound' ? 'No selection found.' : 'Inbound call: no selection.'}</p>`}
        </div>
        <div>
          <h4>Acting for</h4>
          ${u
            ? html`<dl class="kv">
                <dt>User</dt><dd>${u.externalCustomerId} ${!u.stillOnboarded && html`<${Badge} value="deleted" />`}</dd>
                <dt>Terms</dt><dd>${c ? `${c.termsVersion ?? '?'} · accepted ${c.termsAcceptedAt ? formatTime(c.termsAcceptedAt) : '?'}` : dash}</dd>
                <dt>OTP</dt><dd>${c?.possessionApprovedAt ? html`approved ${formatTime(c.possessionApprovedAt)} via ${c.possessionChannel} ${code(c.verificationSid)}` : dash}</dd>
                <dt>Evidence</dt><dd class="muted small">${CONSENT_SOURCE[u.consentSource]}</dd>
              </dl>`
            : html`<p class="muted small">Not bound to a user (e.g. a call to the main number).</p>`}
        </div>
      </div>
      <h4>Timeline</h4>
      <table class="table table-compact">
        <tbody>${call.timeline.map(
          (e, i) => html`<tr key=${i}>
            <td class="small">${formatTime(e.occurredAt)}</td>
            <td><${Badge} value=${e.type} /></td>
            <td>${e.callSid && html`<code class="small">${e.callSid}</code>`}</td>
            <td class="small muted">${Object.entries(e.data).filter(([, v]) => v !== null && v !== undefined && v !== '').map(([k, v]) => `${k}=${typeof v === 'object' ? JSON.stringify(v) : v}`).join(' ')}</td>
          </tr>`,
        )}</tbody>
      </table>
      <button class="link" onClick=${() => setRaw(!raw)}>${raw ? '▾' : '▸'} Raw record (JSON, for the traceback response)</button>
      ${raw && html`<${JsonBlock} value=${call} />`}
    </div>
  `;
}

export function TracebackView() {
  const [form, setForm] = useState({ callSid: '', from: '', to: '', at: nowLocal(), window: '30' });
  const [state, setState] = useState({ busy: false, result: null, error: null });
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });

  const bySid = form.callSid.trim() !== '';
  const valid = bySid || ((form.from.trim() || form.to.trim()) && form.at);

  async function search() {
    setState({ busy: true, result: null, error: null });
    const query = bySid
      ? { callSid: form.callSid.trim() }
      : {
          ...(form.from.trim() && { from: toE164(form.from) || form.from.trim() }),
          ...(form.to.trim() && { to: toE164(form.to) || form.to.trim() }),
          at: new Date(form.at).toISOString(), // the input is local time
          window: form.window,
        };
    try {
      const data = await api.traceback(query);
      setState({ busy: false, result: data, error: null });
    } catch (err) {
      setState({ busy: false, result: null, error: err });
    }
  }

  return html`
    <section>
      <p class="muted small">
        Answer a traceback request: find the call from its CallSid (any leg), or from the calling and called numbers and
        when it happened. Shows who the AI was acting for, what authorised the call, and the user's consent evidence.
      </p>
      <div class="form-grid">
        <${Field} label="CallSid (any leg)" hint="If you have one, the other fields are ignored">
          <input value=${form.callSid} onInput=${set('callSid')} placeholder="CA…" />
        <//>
        <${Field} label="When (your local time)" hint="From the traceback request">
          <input type="datetime-local" value=${form.at} onInput=${set('at')} disabled=${bySid} />
        <//>
        <${Field} label="Calling number (From)" hint="The caller ID the far end saw">
          <input value=${form.from} onInput=${set('from')} placeholder="+1…" disabled=${bySid} />
        <//>
        <${Field} label="Called number (To)">
          <input value=${form.to} onInput=${set('to')} placeholder="+1…" disabled=${bySid} />
        <//>
        <${Field} label="Window (± minutes)">
          <input type="number" min="1" value=${form.window} onInput=${set('window')} disabled=${bySid} />
        <//>
      </div>
      <${Button} kind="primary" disabled=${!valid || state.busy} onClick=${search}>${state.busy ? 'Searching…' : 'Find call'}<//>

      ${state.error && html`<${Notice} tone="bad">${errorText(state.error)}<//>`}
      ${state.result &&
      (state.result.calls.length
        ? html`<p class="muted small">${state.result.calls.length} matching call(s), newest first.</p>
            ${state.result.calls.map((call) => html`<${TraceCard} key=${call.callSid} call=${call} />`)}`
        : html`<${Empty}>No matching call. Widen the window, or check the numbers and the time.<//>`)}
    </section>
  `;
}
