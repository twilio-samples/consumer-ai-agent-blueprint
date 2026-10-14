/**
 * SQLite connection (Node's built-in `node:sqlite`, no native install).
 *
 * DEMO ONLY: one file per TAC instance. A production deployment running more
 * than one node must replace this with shared storage (Postgres, DynamoDB, ...)
 * behind the same repository interface (`src/db/onboarding-users.ts`).
 *
 * Env: DB_PATH (default `./data/app.db`). The parent directory is created.
 */
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createChildLogger } from '../logger/index.js';
import { runMigrations } from './migrations.js';

const log = createChildLogger('db');

let db: DatabaseSync | undefined;

/** Open (once) and migrate the database. */
export function getDb(): DatabaseSync {
  if (db) return db;

  const path = resolve(process.env.DB_PATH?.trim() || './data/app.db');
  mkdirSync(dirname(path), { recursive: true });

  db = new DatabaseSync(path);
  // WAL: readers don't block the writer; safe default for a small web app.
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  runMigrations(db);

  log.info({ path }, 'SQLite database ready');
  return db;
}

export function closeDb(): void {
  db?.close();
  db = undefined;
}
