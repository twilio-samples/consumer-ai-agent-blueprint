/**
 * Dashboard entry: auth gate -> header, tiles, tabs.
 * Layout:  lib/ (api, hooks, ui)  components/ (shared)  tabs/ (one per tab)
 *          management/ (pieces of the management tab)
 */
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { AuthGate } from './components/AuthGate.js';
import { Tiles } from './components/Tiles.js';
import { api } from './lib/api.js';
import { usePolling } from './lib/hooks.js';
import { Button, Notice, html } from './lib/ui.js';
import { AuditTab } from './tabs/AuditTab.js';
import { GuideTab } from './tabs/GuideTab.js';
import { ManagementTab } from './tabs/ManagementTab.js';

const TABS = [
  { id: 'guide', label: 'Guide', Component: GuideTab },
  { id: 'management', label: 'Management', Component: ManagementTab },
  { id: 'audit', label: 'Audit', Component: AuditTab },
];

function Dashboard({ signOut }) {
  const [tab, setTab] = useState(() => location.hash.slice(1) || 'management');
  const stats = usePolling(api.stats);
  const Active = (TABS.find((t) => t.id === tab) ?? TABS[1]).Component;

  const select = (id) => {
    setTab(id);
    history.replaceState(null, '', `#${id}`);
  };

  return html`
    <div class="app">
      <header class="app-header">
        <h1>Consumer AI Agent Dashboard</h1>
        <div class="header-meta">
          <span class="live-dot" title="Refreshes every 5 seconds"></span>
          <span class="muted">live</span>
          <${Button} small onClick=${signOut}>Sign out<//>
        </div>
      </header>

      ${stats.error && html`<${Notice} tone="bad">Couldn't load stats: ${stats.error.message}<//>`}
      <${Tiles} stats=${stats.data} />

      <nav class="tabs" role="tablist">
        ${TABS.map(
          (t) => html`<button
            key=${t.id}
            role="tab"
            aria-selected=${t.id === tab}
            class=${`tab${t.id === tab ? ' tab-active' : ''}`}
            onClick=${() => select(t.id)}
          >
            ${t.label}
          </button>`,
        )}
      </nav>

      <main class="tab-panel">
        <${Active} onChange=${stats.reload} />
      </main>
    </div>
  `;
}

createRoot(document.getElementById('root')).render(
  html`<${AuthGate}>${({ signOut }) => html`<${Dashboard} signOut=${signOut} />`}<//>`,
);
