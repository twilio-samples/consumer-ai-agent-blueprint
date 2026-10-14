/**
 * Shared UI primitives: the `html` tagged template (htm bound to React) and
 * small presentational helpers used across tabs.
 */
import React from 'react';
import htm from 'htm';

export const html = htm.bind(React.createElement);

/** Coloured pill for a status value. */
const BADGE_TONES = {
  approved: 'good', completed: 'good', granted: 'good', placed: 'good', verified: 'good', active: 'good',
  pending: 'warn', pending_verification: 'warn', unavailable: 'muted', skipped: 'muted', released: 'muted',
  denied: 'bad', rejected: 'bad', error: 'bad', failed: 'bad', expired: 'bad',
};
export function Badge({ value }) {
  if (value === null || value === undefined || value === '') return html`<span class="muted">—</span>`;
  return html`<span class=${`badge badge-${BADGE_TONES[value] ?? 'neutral'}`}>${String(value)}</span>`;
}

export function Button({ children, kind = 'secondary', small, ...props }) {
  return html`<button class=${`btn btn-${kind}${small ? ' btn-small' : ''}`} ...${props}>${children}</button>`;
}

/** Inline notice for errors / results. */
export function Notice({ tone = 'info', children }) {
  if (!children) return null;
  return html`<div class=${`notice notice-${tone}`}>${children}</div>`;
}

/** Label + control wrapper for forms. */
export function Field({ label, hint, children }) {
  return html`
    <label class="field">
      <span class="field-label">${label}</span>
      ${children}
      ${hint && html`<span class="field-hint">${hint}</span>`}
    </label>
  `;
}

/** Collapsible JSON block for "everything else" detail. */
export function JsonBlock({ value }) {
  return html`<pre class="json">${JSON.stringify(value, null, 2)}</pre>`;
}

export function Empty({ children }) {
  return html`<div class="empty">${children}</div>`;
}
