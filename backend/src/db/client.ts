import Database from 'better-sqlite3';
import path from 'path';
import fs from 'fs';

const SCHEMA_PATH = path.resolve(__dirname, 'schema.sql');

// DB_PATH override lets the test suite point at an isolated ':memory:' database
// instead of the real gym_trainer.db file. Unset in normal dev/prod — behavior
// is identical to before this override existed.
function resolveDbPath(): string {
  return process.env.DB_PATH || path.resolve(__dirname, '../../../gym_trainer.db');
}

let db: Database.Database;

export function getDb(): Database.Database {
  if (!db) {
    db = new Database(resolveDbPath());
    db.pragma('journal_mode = WAL');
    db.pragma('foreign_keys = ON');
  }
  return db;
}

// schema.sql is CREATE TABLE IF NOT EXISTS only, so columns added to an
// existing table never reach a database that was created before the change.
// Each migration here must be idempotent — it runs on every boot.
function runMigrations(database: Database.Database): void {
  const columns = database.prepare('PRAGMA table_info(body_weight_logs)').all() as Array<{
    name: string;
  }>;
  if (!columns.some((c) => c.name === 'source')) {
    database.exec("ALTER TABLE body_weight_logs ADD COLUMN source TEXT NOT NULL DEFAULT 'manual'");
    console.log('[Migration] Added body_weight_logs.source');
  }
}

export function initDb(): void {
  const database = getDb();
  const schema = fs.readFileSync(SCHEMA_PATH, 'utf-8');
  database.exec(schema);
  runMigrations(database);
  console.log('Database initialized at', resolveDbPath());
}

// Test-only: drops the cached singleton so the next getDb() call opens a fresh
// connection (used with DB_PATH=':memory:' to give each test file its own DB).
// Never called from application code.
export function __resetDbForTests(): void {
  db = undefined as unknown as Database.Database;
}
