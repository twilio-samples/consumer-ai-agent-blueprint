/**
 * ConversationRelay parameters for a call: welcome greeting + extra key=value
 * lines. Shared by MakeCallModal and CallAgainModal.
 */
import { useState } from 'react';
import { Field, html } from '../lib/ui.js';

export const defaultGreeting = (user) => `Hi, I'm an AI assistant calling on behalf of ${user.externalCustomerId}.`;

/** State for the fields, plus `params()` to build the place-outbound-call `params` body. */
export function useCallParams(user) {
  const [welcomeGreeting, setWelcomeGreeting] = useState(defaultGreeting(user));
  const [extraParams, setExtraParams] = useState('');

  function params() {
    const out = {};
    for (const line of extraParams.split('\n')) {
      const i = line.indexOf('=');
      if (i > 0) out[line.slice(0, i).trim()] = line.slice(i + 1).trim();
    }
    if (welcomeGreeting.trim()) out.welcomeGreeting = welcomeGreeting.trim();
    return out;
  }

  return { welcomeGreeting, setWelcomeGreeting, extraParams, setExtraParams, params };
}

export function CallParamsFields({ state }) {
  return html`
    <h3 class="section-title">ConversationRelay parameters</h3>
    <${Field} label="Welcome greeting" hint="What the AI says when the call connects">
      <textarea rows="2" value=${state.welcomeGreeting} onInput=${(e) => state.setWelcomeGreeting(e.target.value)}></textarea>
    <//>
    <${Field} label="Other parameters" hint="One per line, key=value (e.g. language=es-ES, voice=…). Passed to the call context.">
      <textarea rows="2" value=${state.extraParams} onInput=${(e) => state.setExtraParams(e.target.value)} placeholder="language=en-US"></textarea>
    <//>
  `;
}
