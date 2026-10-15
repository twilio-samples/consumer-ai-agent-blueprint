/**
 * Management: onboarded users, end to end without curl.
 *   + Onboard user  -> AddUserModal
 *   row: Verify     -> VerifyOtpModal       (shown until possession is approved)
 *        Call       -> MakeCallModal        (pick scenario -> its fields -> select + call)
 *        Edit       -> AddUserModal (prefilled; warns it updates the existing user)
 *        Delete     -> confirm -> DELETE /onboarding/users/:id (releases numbers first)
 *   expand a row    -> details + what they hold (release buttons) + active selections
 *        Call again -> CallAgainModal        (another call on that selection; no new selection)
 */
import { useMemo, useState } from 'react';
import { api } from '../lib/api.js';
import { errorText } from '../lib/format.js';
import { usePolling } from '../lib/hooks.js';
import { Button, Empty, Notice, html } from '../lib/ui.js';
import { AddUserModal } from '../management/AddUserModal.js';
import { CallAgainModal } from '../management/CallAgainModal.js';
import { MakeCallModal } from '../management/MakeCallModal.js';
import { UserRow } from '../management/UserRow.js';
import { VerifyOtpModal } from '../management/VerifyOtpModal.js';

export function ManagementTab({ onChange }) {
  const users = usePolling(api.users);
  const [expanded, setExpanded] = useState(() => new Set());
  const [modal, setModal] = useState(null); // { kind, user? }
  const [filter, setFilter] = useState('');
  const [flash, setFlash] = useState(null);

  const list = users.data?.users ?? [];
  const existingIds = useMemo(() => new Set(list.map((u) => u.externalCustomerId)), [list]);
  const shown = filter
    ? list.filter((u) => `${u.externalCustomerId} ${u.phoneNumber}`.toLowerCase().includes(filter.toLowerCase()))
    : list;

  const refresh = () => {
    users.reload();
    onChange?.();
  };

  const toggle = (id) => {
    const next = new Set(expanded);
    next.has(id) ? next.delete(id) : next.add(id);
    setExpanded(next);
  };

  async function release(user, filterBody) {
    if (!confirm(`Release ${filterBody.leaseId ? 'this lease' : filterBody.type} for ${user.externalCustomerId}?`)) return;
    try {
      const res = await api.release({ externalCustomerId: user.externalCustomerId, ...filterBody });
      setFlash({ tone: 'good', text: `Released ${res.data.released.map((r) => r.phoneNumber).join(', ') || 'nothing'}.` });
    } catch (err) {
      setFlash({ tone: 'bad', text: errorText(err) });
    }
    refresh();
  }

  async function remove(user) {
    if (!confirm(`Delete ${user.externalCustomerId}? This releases every number they hold (dedicated numbers are released from Twilio) and can't be undone.`)) return;
    try {
      const res = await api.deleteUser(user.externalCustomerId);
      setFlash({ tone: 'good', text: `Deleted ${user.externalCustomerId}; released ${res.data.released.length} number(s).` });
    } catch (err) {
      setFlash({ tone: 'bad', text: errorText(err) });
    }
    refresh();
  }

  const close = () => setModal(null);

  return html`
    <section>
      <div class="toolbar">
        <input class="search" placeholder="Filter by ID or phone…" value=${filter} onInput=${(e) => setFilter(e.target.value)} />
        <div class="spacer"></div>
        <${Button} small onClick=${() => setExpanded(new Set(list.map((u) => u.externalCustomerId)))}>Expand all<//>
        <${Button} small onClick=${() => setExpanded(new Set())}>Collapse all<//>
        <${Button} small kind="primary" onClick=${() => setModal({ kind: 'add' })}>+ Onboard user<//>
      </div>

      ${flash && html`<${Notice} tone=${flash.tone}>${flash.text} <button class="link" onClick=${() => setFlash(null)}>dismiss</button><//>`}
      ${users.error && html`<${Notice} tone="bad">${errorText(users.error)}<//>`}

      ${!users.data
        ? html`<${Empty}>Loading users…<//>`
        : !list.length
          ? html`<${Empty}>No users yet. <button class="link" onClick=${() => setModal({ kind: 'add' })}>Onboard the first one</button>.<//>`
          : html`<table class="table">
              <thead>
                <tr>
                  <th></th><th>Customer ID</th><th>Phone</th><th>Tier</th><th>OTP</th><th>Identity</th>
                  <th>Expires</th><th>Holds</th><th>Actions</th>
                </tr>
              </thead>
              <tbody>
                ${shown.map(
                  (u) => html`<${UserRow}
                    key=${u.externalCustomerId}
                    user=${u}
                    expanded=${expanded.has(u.externalCustomerId)}
                    onToggle=${() => toggle(u.externalCustomerId)}
                    onVerify=${() => setModal({ kind: 'verify', user: u })}
                    onCall=${() => setModal({ kind: 'call', user: u })}
                    onCallAgain=${(selection) => setModal({ kind: 'call-again', user: u, selection })}
                    onEdit=${() => setModal({ kind: 'edit', user: u })}
                    onDelete=${() => remove(u)}
                    onRelease=${(body) => release(u, body)}
                  />`,
                )}
              </tbody>
            </table>`}

      ${modal?.kind === 'add' &&
      html`<${AddUserModal}
        existingIds=${existingIds}
        onClose=${close}
        onDone=${(user) => {
          refresh();
          // Straight on to entering the code if one was sent.
          setModal(user.checks.possession.status === 'approved' ? null : { kind: 'verify', user });
        }}
      />`}
      ${modal?.kind === 'edit' &&
      html`<${AddUserModal} existingIds=${existingIds} initial=${modal.user} onClose=${close} onDone=${() => (refresh(), close())} />`}
      ${modal?.kind === 'verify' && html`<${VerifyOtpModal} user=${modal.user} onClose=${close} onDone=${refresh} />`}
      ${modal?.kind === 'call' && html`<${MakeCallModal} user=${modal.user} onClose=${close} onDone=${refresh} />`}
      ${modal?.kind === 'call-again' &&
      html`<${CallAgainModal} user=${modal.user} selection=${modal.selection} onClose=${close} onDone=${refresh} />`}
    </section>
  `;
}
