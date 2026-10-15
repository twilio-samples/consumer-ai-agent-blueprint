/**
 * One pool as a selectable list. Numbers in use show why and can't be ticked.
 */
import { useState } from 'react';
import { formatTime, relative } from '../lib/format.js';
import { Button, Empty, html } from '../lib/ui.js';

export function PoolList({ title, subtitle, numbers, onAdd, onDeactivate }) {
  const [selected, setSelected] = useState(() => new Set());
  const [busy, setBusy] = useState(false);

  // Drop ticks for numbers that are gone or became busy since they were ticked.
  const free = new Set((numbers ?? []).filter((n) => !n.inUse.length).map((n) => n.phoneNumber));
  const ticked = [...selected].filter((n) => free.has(n));

  const toggle = (phoneNumber) => {
    const next = new Set(selected);
    next.has(phoneNumber) ? next.delete(phoneNumber) : next.add(phoneNumber);
    setSelected(next);
  };
  const allTicked = free.size > 0 && ticked.length === free.size;

  async function deactivate() {
    setBusy(true);
    if (await onDeactivate(ticked)) setSelected(new Set());
    setBusy(false);
  }

  const inUseCount = (numbers ?? []).length - free.size;

  return html`
    <div class="pool-card">
      <header class="pool-head">
        <div>
          <h3 class="pool-title">${title}</h3>
          <div class="muted small">
            ${subtitle} · ${numbers ? `${numbers.length} numbers · ${free.size} free · ${inUseCount} in use` : 'loading…'}
          </div>
        </div>
        <${Button} small kind="primary" onClick=${onAdd}>+ Add numbers<//>
      </header>

      ${!numbers
        ? html`<${Empty}>Loading…<//>`
        : !numbers.length
          ? html`<${Empty}>No numbers in this pool. <button class="link" onClick=${onAdd}>Add some</button>.<//>`
          : html`<table class="table pool-table">
              <thead>
                <tr>
                  <th class="check">
                    <input
                      type="checkbox"
                      aria-label="Select all free numbers"
                      checked=${allTicked}
                      disabled=${!free.size}
                      onChange=${() => setSelected(allTicked ? new Set() : new Set(free))}
                    />
                  </th>
                  <th>Number</th>
                  <th>Usage</th>
                  <th>Added</th>
                </tr>
              </thead>
              <tbody>
                ${numbers.map((n) => {
                  const busyNumber = n.inUse.length > 0;
                  return html`<tr
                    key=${n.phoneNumber}
                    class=${busyNumber ? 'row-in-use' : 'clickable'}
                    onClick=${() => !busyNumber && toggle(n.phoneNumber)}
                    title=${busyNumber ? `In use: ${n.inUse.join(', ')}` : 'Select to deactivate'}
                  >
                    <td class="check" onClick=${(e) => e.stopPropagation()}>
                      <input
                        type="checkbox"
                        aria-label=${`Select ${n.phoneNumber}`}
                        checked=${ticked.includes(n.phoneNumber)}
                        disabled=${busyNumber}
                        onChange=${() => toggle(n.phoneNumber)}
                      />
                    </td>
                    <td><code>${n.phoneNumber}</code></td>
                    <td>
                      ${busyNumber
                        ? html`<span class="badge badge-warn">in use</span> <span class="small">${n.inUse.join(', ')}</span>`
                        : html`<span class="badge badge-good">free</span>`}
                      ${n.useCount !== undefined &&
                      html`<div class="muted small">used ${n.useCount}× ${n.lastUsedAt ? `· last ${relative(n.lastUsedAt)}` : ''}</div>`}
                    </td>
                    <td class="small">${formatTime(n.createdAt)}</td>
                  </tr>`;
                })}
              </tbody>
            </table>`}

      <footer class="pool-foot">
        <span class="muted small">${ticked.length ? `${ticked.length} selected` : 'Tick free numbers to deactivate them'}</span>
        <${Button} small kind="danger" disabled=${!ticked.length || busy} onClick=${deactivate}>
          ${busy ? 'Deactivating…' : `Deactivate${ticked.length ? ` ${ticked.length}` : ''}`}
        <//>
      </footer>
    </div>
  `;
}
