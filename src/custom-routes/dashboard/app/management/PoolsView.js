/**
 * Management > Pools: the leased and one-way pools side by side.
 *   tick numbers -> Deactivate -> confirm -> POST /provisioning/pools/:pool/numbers/deactivate
 *                   (released from the Twilio account; numbers in use can't be ticked)
 *   + Add numbers -> AddPoolNumbersModal -> POST /provisioning/pools/:pool/numbers
 */
import { useState } from 'react';
import { api } from '../lib/api.js';
import { errorText } from '../lib/format.js';
import { usePolling } from '../lib/hooks.js';
import { Notice, html } from '../lib/ui.js';
import { AddPoolNumbersModal } from './AddPoolNumbersModal.js';
import { PoolList } from './PoolList.js';

export const POOLS = {
  leased: { label: 'Leased pool', scenario: 'Scenario 2 · business two-way with proxy', key: 'leased' },
  'one-way': { label: 'One-way pool', scenario: 'Scenario 3 · business one-way', key: 'oneWay' },
};

export function PoolsView({ onChange }) {
  const pools = usePolling(api.pools);
  const [adding, setAdding] = useState(null); // pool name
  const [flash, setFlash] = useState(null);

  const refresh = () => {
    pools.reload();
    onChange?.();
  };

  async function deactivate(pool, phoneNumbers) {
    const list = phoneNumbers.join('\n  ');
    if (
      !confirm(
        `Deactivate ${phoneNumbers.length} number(s) from the ${POOLS[pool].label.toLowerCase()}?\n\n  ${list}\n\n` +
          'They are released from your Twilio account (billing stops). This cannot be undone, and you may not be able to buy the same numbers back.',
      )
    )
      return false;
    try {
      const { data } = await api.deactivatePoolNumbers(pool, phoneNumbers);
      const done = data.results.filter((r) => r.outcome === 'released' || r.outcome === 'already_absent');
      const skipped = data.results.filter((r) => !done.includes(r));
      setFlash({
        tone: skipped.length ? 'warn' : 'good',
        text:
          `Deactivated ${done.length} number(s).` +
          (skipped.length ? ` Not deactivated: ${skipped.map((r) => `${r.phoneNumber} (${r.inUse?.join(', ') ?? r.error ?? r.outcome})`).join('; ')}.` : ''),
      });
    } catch (err) {
      setFlash({ tone: 'bad', text: errorText(err) });
    }
    refresh();
    return true;
  }

  return html`
    <section>
      <p class="muted small">
        Numbers in use can't be deactivated: a leased number with an active lease, or a one-way number on a call
        or still usable by a caller-ID selection. Dedicated numbers (scenario 4) aren't pooled; release them from a
        user in the Users tab.
      </p>
      ${flash && html`<${Notice} tone=${flash.tone}>${flash.text} <button class="link" onClick=${() => setFlash(null)}>dismiss</button><//>`}
      ${pools.error && html`<${Notice} tone="bad">${errorText(pools.error)}<//>`}

      <div class="pool-grid">
        ${Object.entries(POOLS).map(
          ([pool, meta]) => html`<${PoolList}
            key=${pool}
            title=${meta.label}
            subtitle=${meta.scenario}
            numbers=${pools.data?.[meta.key]}
            onAdd=${() => setAdding(pool)}
            onDeactivate=${(numbers) => deactivate(pool, numbers)}
          />`,
        )}
      </div>

      ${adding &&
      html`<${AddPoolNumbersModal}
        pool=${adding}
        label=${POOLS[adding].label}
        onClose=${() => setAdding(null)}
        onDone=${(result) => {
          setFlash({
            tone: result.failed.length ? 'warn' : 'good',
            text:
              `Added ${result.bought.length} number(s) to the ${POOLS[adding].label.toLowerCase()}: ${result.bought.map((b) => b.phoneNumber).join(', ')}.` +
              (result.failed.length ? ` Failed: ${result.failed.map((f) => f.phoneNumber).join(', ')}.` : ''),
          });
          setAdding(null);
          refresh();
        }}
      />`}
    </section>
  `;
}
