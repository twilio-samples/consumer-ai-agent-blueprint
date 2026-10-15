/**
 * Management: two sub-tabs.
 *   Users -> management/UsersView.js   onboarded users, calls, holds
 *   Pools -> management/PoolsView.js   grow / shrink the leased and one-way pools
 */
import { useState } from 'react';
import { html } from '../lib/ui.js';
import { PoolsView } from '../management/PoolsView.js';
import { UsersView } from '../management/UsersView.js';

const VIEWS = [
  ['users', 'Users'],
  ['pools', 'Pools'],
];

export function ManagementTab({ onChange }) {
  const [view, setView] = useState('users');
  return html`
    <section>
      <nav class="subtabs">
        ${VIEWS.map(
          ([id, label]) => html`<button key=${id} class=${`subtab${id === view ? ' subtab-active' : ''}`} onClick=${() => setView(id)}>${label}</button>`,
        )}
      </nav>
      ${view === 'users' && html`<${UsersView} onChange=${onChange} />`}
      ${view === 'pools' && html`<${PoolsView} onChange=${onChange} />`}
    </section>
  `;
}
