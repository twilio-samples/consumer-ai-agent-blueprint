/**
 * Guide: how calls flow, as simple infographics.
 *   Outbound: onboard user -> select caller ID -> make call
 *   Inbound (scenarios 2-4; scenario 1 callbacks go straight to the user):
 *     2 leased    -> matched? -> conference with the agent | shared-number notice
 *     3 one-way   -> shared-number notice
 *     4 dedicated -> conference with the agent
 */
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

export function GuideTab() {
  return html`
    <section class="guide">
      <h2>Outbound: the AI calls a business for a user</h2>
      <${Flow}
        steps=${[
          { n: 1, title: 'Onboard user', detail: 'OTP proves they hold the phone; identity match + SIM swap on full tier' },
          { n: 2, title: 'Select caller ID', detail: 'authority check, then a number for the chosen scenario' },
          { n: 3, title: 'Make call', detail: 'from the selected number; the business answers and the AI joins' },
        ]}
      />
      <div class="scenario-legend">
        <div><strong>1 · On behalf of</strong> — the user's own number (verified on the account)</div>
        <div><strong>2 · Business with proxy</strong> — a number leased to this user for this business</div>
        <div><strong>3 · Business one-way</strong> — a shared number, never reserved</div>
        <div><strong>4 · Unique</strong> — the user's own dedicated number</div>
      </div>

      <h2>Inbound: someone calls one of our numbers</h2>
      <p class="muted">
        Scenario 1 has no inbound flow here: the business saw the user's own number, so callbacks go straight to the user.
      </p>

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
    </section>
  `;
}
