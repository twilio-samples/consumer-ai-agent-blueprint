/**
 * Read and update `.env` without losing anything the user wrote.
 *
 *   - Existing keys are updated in place; comments and order are kept.
 *   - Keys not in the file yet are added: in their .env.example position if
 *     the file is being created, otherwise in a "set by npm run setup" block.
 *   - The previous file is copied to `.env.backup-<timestamp>` before writing.
 *   - Both are made owner-only (600): they hold secrets.
 *   - Renames FUNCTIONS_API_KEY to DASHBOARD_API_KEY.
 */
import { chmodSync, copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

export const ENV_PATH = resolve('.env');
const EXAMPLE_PATH = resolve('.env.example');

const LINE = /^\s*([A-Z0-9_]+)\s*=(.*)$/;

/** One backup per run: of the file as it was before this script touched it. */
let backedUp: string | undefined;

function unquote(raw: string): string {
  const v = raw.replace(/\s+#.*$/, '').trim();
  return /^(['"]).*\1$/.test(v) ? v.slice(1, -1) : v;
}

function quote(value: string): string {
  return /[\s#"']/.test(value) ? `"${value.replace(/"/g, '\\"')}"` : value;
}

/** Current values in .env (empty object if there's no file). */
export function readEnv(path = ENV_PATH): Record<string, string> {
  if (!existsSync(path)) return {};
  const out: Record<string, string> = {};
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    const m = LINE.exec(line);
    if (m) out[m[1]!] = unquote(m[2]!);
  }
  return out;
}

/** Write `values` into .env. Returns the backup path, if one was made. */
export function writeEnv(values: Record<string, string>, path = ENV_PATH): string | undefined {
  const exists = existsSync(path);
  const source = exists ? readFileSync(path, 'utf8') : existsSync(EXAMPLE_PATH) ? readFileSync(EXAMPLE_PATH, 'utf8') : '';
  const remaining = new Map(Object.entries(values));

  const lines = source.split('\n').map((line) => {
    const m = LINE.exec(line);
    if (!m) return line;
    // Legacy name: rewrite it as the new one.
    const key = m[1] === 'FUNCTIONS_API_KEY' && remaining.has('DASHBOARD_API_KEY') ? 'DASHBOARD_API_KEY' : m[1]!;
    if (!remaining.has(key)) return line;
    const value = remaining.get(key)!;
    remaining.delete(key);
    return `${key}=${quote(value)}`;
  });

  if (remaining.size) {
    if (lines.at(-1) !== '') lines.push('');
    lines.push('# --- Set by npm run setup ---');
    for (const [k, v] of remaining) lines.push(`${k}=${quote(v)}`);
    lines.push('');
  }

  let backup: string | undefined;
  if (exists && !backedUp) {
    backup = `${path}.backup-${new Date().toISOString().replace(/[-:]/g, '').replace(/\..+/, '')}`;
    copyFileSync(path, backup);
    chmodSync(backup, 0o600);
    backedUp = backup;
  }
  writeFileSync(path, lines.join('\n'));
  // Owner-only: it holds the Auth Token and API secret. (`mode` only applies to new files.)
  chmodSync(path, 0o600);
  return backup;
}
