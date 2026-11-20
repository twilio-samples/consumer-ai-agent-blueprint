/**
 * ConversationRelay parameters for a call: outbound + inbound welcome greetings
 * and extra key=value lines. Shared by MakeCallModal and CallAgainModal.
 *
 * Greetings: blank means SILENT (sent as "", which overrides TAC's default
 * greeting), so the AI waits for the other side to speak first.
 *   outbound - what the AI says when this call connects
 *   inbound  - scenarios 2 and 4 only: what it says when the business calls back
 *              (pre-filled with DEFAULT_INBOUND_GREETING; clear it for silence)
 */
import { useState } from 'react';
import { Field, html } from '../lib/ui.js';

/** Text pre-filled in the inbound greeting field (UI only; the server has no inbound default). */
export const DEFAULT_INBOUND_GREETING =
  "Hello, you've reached an AI Agent acting on behalf of a consumer, how can I help you?";

/** Scenarios where the business can call back and reach this customer's agent. */
export const HAS_INBOUND_GREETING = new Set(['business-with-proxy', 'unique']);

/**
 * State for the fields. `initial` pre-fills them (e.g. from a stored selection).
 * `params()` builds the place-outbound-call `params`; `greetings(type)` the
 * selection's stored greetings.
 */
export function useCallParams(initial = {}) {
  const [welcomeGreeting, setWelcomeGreeting] = useState(initial.outboundGreeting ?? '');
  const [inboundGreeting, setInboundGreeting] = useState(initial.inboundGreeting ?? DEFAULT_INBOUND_GREETING);
  const [extraParams, setExtraParams] = useState('');

  function params() {
    const out = {};
    for (const line of extraParams.split('\n')) {
      const i = line.indexOf('=');
      if (i > 0) out[line.slice(0, i).trim()] = line.slice(i + 1).trim();
    }
    // Always sent, even when blank: "" means silence, not "use the default".
    out.welcomeGreeting = welcomeGreeting.trim();
    return out;
  }

  function greetings(type) {
    return {
      outboundGreeting: welcomeGreeting.trim(),
      ...(HAS_INBOUND_GREETING.has(type) && { inboundGreeting: inboundGreeting.trim() }),
    };
  }

  return { welcomeGreeting, setWelcomeGreeting, inboundGreeting, setInboundGreeting, extraParams, setExtraParams, params, greetings };
}

const BLANK_HINT = 'Leave blank for silence: the AI waits for the other side to speak first.';

export function CallParamsFields({ state, type }) {
  return html`
    <h3 class="section-title">ConversationRelay parameters</h3>
    <${Field} label="Outbound welcome greeting" hint=${`What the AI says when this call connects. Say it's an AI, e.g. "Hi, this is an AI assistant calling on behalf of …". ${BLANK_HINT}`}>
      <textarea rows="2" value=${state.welcomeGreeting} onInput=${(e) => state.setWelcomeGreeting(e.target.value)} placeholder="silent"></textarea>
    <//>
    ${HAS_INBOUND_GREETING.has(type) &&
    html`<${Field} label="Inbound welcome greeting" hint=${`What the AI says when the business calls this number back. ${BLANK_HINT}`}>
      <textarea rows="2" value=${state.inboundGreeting} onInput=${(e) => state.setInboundGreeting(e.target.value)} placeholder="silent"></textarea>
    <//>`}
    <${Field} label="Other parameters" hint="One per line, key=value (e.g. language=es-ES, voice=…). Passed to the call context.">
      <textarea rows="2" value=${state.extraParams} onInput=${(e) => state.setExtraParams(e.target.value)} placeholder="language=en-US"></textarea>
    <//>
  `;
}
