/**
 * Guide, two sub-tabs:
 *   How it works   what the solution is for, then how calls flow as simple infographics
 *   Architecture   the interactive architecture page (docs/diagrams), embedded
 *
 * How it works:
 *   Outbound: onboard user -> select caller ID -> make call
 *   Inbound:
 *     1 own number -> straight to the consumer (no Twilio)
 *     2 leased    -> matched? -> conference with the agent | shared-number notice
 *     3 one-way   -> shared-number notice
 *     4 dedicated -> conference with the agent
 */
import { useState } from 'react';
import { html } from '../lib/ui.js';

const SHARED_NOTICE =
  "“You've reached an AI Agent, this is a shared number, please call back the consumer's direct number if you have it.”";

/** A row of boxes joined by arrows. */
function Flow({ steps }) {
  return html`<div class="flow">
    ${steps.map(
      (s, i) => html`
        ${i > 0 && html`<div class="flow-arrow" aria-hidden="true">→</div>`}
        <div class=${`flow-step flow-${s.tone ?? 'step'}`}>
          ${s.n && html`<div class="flow-n">STEP ${String(s.n).padStart(2, '0')}</div>`}
          <div class="flow-title">${s.title}</div>
          ${s.detail && html`<div class="flow-detail">${s.detail}</div>`}
        </div>
      `,
    )}
  </div>`;
}

/** A decision with two outcomes stacked to its right. */
function Fork({ before, question, yes, no }) {
  return html`<div class="flow">
    ${before.map(
      (s, i) => html`
        ${i > 0 && html`<div class="flow-arrow">→</div>`}
        <div class=${`flow-step flow-${s.tone ?? 'step'}`}><div class="flow-title">${s.title}</div>${s.detail && html`<div class="flow-detail">${s.detail}</div>`}</div>
      `,
    )}
    <div class="flow-arrow">→</div>
    <div class="flow-step flow-decision"><div class="flow-title">${question}</div></div>
    <div class="fork">
      <div class="fork-branch"><span class="fork-label fork-yes">yes</span><div class="flow-arrow">→</div>
        <div class=${`flow-step flow-${yes.tone}`}><div class="flow-title">${yes.title}</div>${yes.detail && html`<div class="flow-detail">${yes.detail}</div>`}</div>
      </div>
      <div class="fork-branch"><span class="fork-label fork-no">no</span><div class="flow-arrow">→</div>
        <div class=${`flow-step flow-${no.tone}`}><div class="flow-title">${no.title}</div>${no.detail && html`<div class="flow-detail">${no.detail}</div>`}</div>
      </div>
    </div>
  </div>`;
}

const CONFERENCE = { tone: 'good', title: 'Conference with the AI agent', detail: 'acting for the right user' };
const NOTICE = { tone: 'notice', title: 'Shared-number notice', detail: SHARED_NOTICE };

const VIEWS = [
  ['flows', 'How it works'],
  ['architecture', 'Architecture'],
];

/** The interactive architecture page (docs/diagrams), served by the dashboard and embedded here. */
function Architecture() {
  return html`
    <p class="small muted">
      Pick a walk-through to see what lights up at each step, what's sent and what changes.${' '}
      <a href="/dashboard/architecture" target="_blank" rel="noopener">Open full screen</a>
    </p>
    <iframe class="guide-frame" src="/dashboard/architecture?embed" title="Interactive architecture"></iframe>
  `;
}

export function GuideTab() {
  const [view, setView] = useState('flows');
  return html`
    <nav class="subtabs">
      ${VIEWS.map(
        ([id, label]) => html`<button key=${id} class=${`subtab${id === view ? ' subtab-active' : ''}`} onClick=${() => setView(id)}>${label}</button>`,
      )}
    </nav>
    ${view === 'architecture' ? html`<${Architecture} />` : html`<${Flows} />`}
  `;
}

function Flows() {
  return html`
    <section class="guide">
      <div class="guide-intro">
        <p class="lede">
          A blueprint for <b>consumer AI agents that make and take phone calls on a person's behalf</b>, such as booking an
          appointment, chasing a refund or getting a quote. Every call runs in a Twilio conference that the AI joins through
          ConversationRelay. Users are onboarded first, so the agent only acts for someone who has proved they own their phone.
          Each call goes out from a caller ID that suits the situation, so the business sees a number it can trust and any
          callback reaches the right agent.
        </p>
        <p class="small muted">Use <b>Management</b> to onboard users and place calls, and <b>Audit</b> to see what happened.</p>
      </div>

      <div class="guide-section guide-outbound">
        <span class="eyebrow">Outbound</span>
        <h2>The AI calls a business for a user</h2>
        <${Flow}
          steps=${[
            { n: 1, title: 'Onboard user', detail: 'OTP proves they hold the phone; an optional tier adds a SIM swap check' },
            { n: 2, title: 'Select caller ID', detail: 'authority check, then a number for the chosen scenario' },
            { n: 3, title: 'Make call', detail: 'from the selected number; the business answers and the AI joins' },
          ]}
        />
        <div class="scenario-legend">
          <div><strong>1 · On behalf of</strong> — the user's own number (verified on the account)</div>
          <div><strong>2 · Business two-way with proxy</strong> — a number leased to this user for this business</div>
          <div><strong>3 · Business one-way</strong> — a shared number, never reserved</div>
          <div><strong>4 · Unique</strong> — the user's own dedicated number</div>
        </div>
      </div>

      <div class="guide-section guide-inbound">
        <span class="eyebrow">Inbound</span>
        <h2>Someone calls back a number the AI used</h2>
        <h3>Scenario 1 · On behalf of</h3>
        <${Flow} steps=${[{ title: 'Business calls back the caller ID' }, { title: 'Call goes direct to the consumer', detail: 'no Twilio involved' }]} />

        <h3>Scenario 2 · Leased number</h3>
        <${Fork}
          before=${[{ title: 'Business calls the leased number' }]}
          question=${'Active lease for this number + caller?'}
          yes=${CONFERENCE}
          no=${{ ...NOTICE, detail: 'lease expired or released, or the business called from a different number' }}
        />

        <h3>Scenario 3 · Shared one-way number</h3>
        <${Flow} steps=${[{ title: 'Anyone calls a one-way number' }, NOTICE]} />

        <h3>Scenario 4 · Dedicated number</h3>
        <${Flow} steps=${[{ title: "Anyone calls the user's dedicated number" }, CONFERENCE]} />
      </div>
    </section>
  `;
}
