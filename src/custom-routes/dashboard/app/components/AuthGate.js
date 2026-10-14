/**
 * Asks for the FUNCTIONS_API_KEY before showing anything. The key is checked
 * against a real endpoint and kept in sessionStorage for this tab only.
 */
import { useState } from 'react';
import { api, auth } from '../lib/api.js';
import { Button, Field, Notice, html } from '../lib/ui.js';

export function AuthGate({ children }) {
  const [authed, setAuthed] = useState(Boolean(auth.get()));
  const [key, setKey] = useState('');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  if (authed) return children({ signOut: () => (auth.clear(), setAuthed(false)) });

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    auth.set(key.trim());
    try {
      await api.stats();
      setAuthed(true);
    } catch (err) {
      auth.clear();
      setError(err.status === 401 ? 'That key was rejected.' : `Couldn't reach the server (${err.message}).`);
    } finally {
      setBusy(false);
    }
  }

  return html`
    <div class="auth">
      <form class="auth-card" onSubmit=${submit}>
        <h1>Consumer AI Agent Dashboard</h1>
        <p class="muted">Enter the server's <code>FUNCTIONS_API_KEY</code>. It's kept for this browser tab only.</p>
        <${Field} label="API key">
          <input type="password" autocomplete="off" value=${key} onInput=${(e) => setKey(e.target.value)} autofocus />
        <//>
        <${Notice} tone="bad">${error}<//>
        <${Button} kind="primary" type="submit" disabled=${!key.trim() || busy}>${busy ? 'Checking…' : 'Continue'}<//>
      </form>
    </div>
  `;
}
