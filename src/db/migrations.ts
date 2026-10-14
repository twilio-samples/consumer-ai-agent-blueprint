/**
 * Ordered, append-only schema migrations. Never edit a shipped migration -
 * add a new one. Applied versions are tracked in `schema_migrations`.
 */
import type { DatabaseSync } from 'node:sqlite';
import { createChildLogger } from '../logger/index.js';

const log = createChildLogger('db-migrations');

const MIGRATIONS: { version: number; name: string; sql: string }[] = [
  {
    version: 1,
    name: 'create_onboarding_users',
    sql: `
      CREATE TABLE onboarding_users (
        external_customer_id   TEXT PRIMARY KEY,
        phone_number           TEXT NOT NULL,           -- E.164
        tier                   TEXT NOT NULL CHECK (tier IN ('trial', 'full')),

        -- Check statuses (see docs/onboarding/data-model.md for allowed values)
        possession_status      TEXT NOT NULL,           -- OTP via Verify
        ownership_status       TEXT NOT NULL,           -- Lookup identity_match
        sim_swap_status        TEXT NOT NULL,           -- Lookup sim_swap
        device_intel_status    TEXT NOT NULL,           -- not implemented yet

        -- Line type is captured for every tier; consumers decide acceptability.
        line_type              TEXT,
        line_type_carrier      TEXT,

        -- Per-check results (scores, error codes, SIDs). JSON. Never raw PII.
        check_details          TEXT NOT NULL DEFAULT '{}',

        terms_version          TEXT,
        terms_accepted_at      TEXT,

        created_at             TEXT NOT NULL,           -- ISO-8601 UTC
        updated_at             TEXT NOT NULL,
        expires_at             TEXT NOT NULL            -- reset on create and on tier upgrade
      );
      CREATE INDEX idx_onboarding_users_phone ON onboarding_users (phone_number);
    `,
  },
];

export function runMigrations(db: DatabaseSync): void {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL
  )`);

  const applied = new Set(
    (db.prepare('SELECT version FROM schema_migrations').all() as { version: number }[]).map((r) => r.version),
  );

  for (const migration of MIGRATIONS) {
    if (applied.has(migration.version)) continue;
    db.exec('BEGIN');
    try {
      db.exec(migration.sql);
      db.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)').run(
        migration.version,
        migration.name,
        new Date().toISOString(),
      );
      db.exec('COMMIT');
      log.info({ version: migration.version, name: migration.name }, 'Applied migration');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }
}
