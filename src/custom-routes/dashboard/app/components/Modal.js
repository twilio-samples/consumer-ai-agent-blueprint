/** Simple modal dialog. Closes on Escape or backdrop click. */
import { useEffect } from 'react';
import { html } from '../lib/ui.js';

export function Modal({ title, onClose, children, footer, wide }) {
  useEffect(() => {
    const onKey = (e) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return html`
    <div class="modal-backdrop" onClick=${(e) => e.target === e.currentTarget && onClose()}>
      <div class=${`modal${wide ? ' modal-wide' : ''}`} role="dialog" aria-modal="true" aria-label=${title}>
        <header class="modal-header">
          <h2>${title}</h2>
          <button class="icon-btn" aria-label="Close" onClick=${onClose}>×</button>
        </header>
        <div class="modal-body">${children}</div>
        ${footer && html`<footer class="modal-footer">${footer}</footer>`}
      </div>
    </div>
  `;
}
