import Database from 'better-sqlite3';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));

export const DEFAULT_DB_PATH = resolve(__dirname, '..', 'data', 'factory.db');

export type Db = Database.Database;

/** Open (and if needed create) the planning store. */
export function openDb(path: string = DEFAULT_DB_PATH): Db {
  mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  return db;
}

/** Apply schema.sql (idempotent). */
export function migrate(db: Db): void {
  const schema = readFileSync(resolve(__dirname, 'schema.sql'), 'utf8');
  db.exec(schema);
}
