// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

import Database from 'better-sqlite3';
import { readFileSync, readdirSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { appConfig } from '../config/index.js';
import { sqliteNativeBinding } from './native.js';
import { restrictToOwner } from '../paths.js';

let db: Database.Database | null = null;

const __dirname = dirname(fileURLToPath(import.meta.url));

// Resolved once at load: the native module comes from the platform package when
// there is one (see ./native.ts), else from better-sqlite3 itself.
const nativeBinding = await sqliteNativeBinding();

/** Get the DB singleton (lazy-init). */
export function getDb(): Database.Database {
  if (!db) openDb();
  return db!;
}

/** Open DB: enable WAL, tune pragmas, run migrations. */
export function openDb(): void {
  // Ensure data dir exists
  const dbPath = appConfig.dbPath;
  const dir = dirname(dbPath);
  try {
    mkdirSync(dir, { recursive: true });
  } catch {
    /* dir may already exist for relative paths; ignore */
  }

  db = new Database(dbPath, nativeBinding ? { nativeBinding } : {});
  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = NORMAL');
  db.pragma('journal_size_limit = 67108864'); // 64MB
  db.pragma('foreign_keys = ON');

  // The database holds credentials: readable by its owner only. Also the WAL
  // and shared-memory files beside it, which carry the same data; SQLite
  // creates them with the main file's mode, so this matters for files an
  // earlier version left behind.
  for (const f of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`]) restrictToOwner(f, 0o600);

  runMigrations(db);
  ensureDeviceScopeSchema(db);
}

export function closeDb(): void {
  db?.close();
  db = null;
}

/**
 * A migration's SQL without the `ALTER TABLE … ADD COLUMN` statements whose
 * column already exists.
 *
 * Everything else in the migration files is written to be repeatable (CREATE …
 * IF NOT EXISTS), but adding a column is not: SQLite has no "ADD COLUMN IF NOT
 * EXISTS", and a second attempt fails with "duplicate column name". Releases up
 * to 0.7.0 ran a file's statements one by one and recorded the file afterwards,
 * so a start that died in between — or two instances starting at the same
 * moment — left a database with the column added and the migration unrecorded,
 * which then refused to start for good. Skipping what is already there lets
 * such a database finish the migration.
 */
export function pendingStatements(database: Database.Database, sql: string): string {
  const withoutComments = sql.replace(/--[^\n]*/g, '');
  return withoutComments.replace(
    /ALTER\s+TABLE\s+(\w+)\s+ADD\s+COLUMN\s+(\w+)[^;]*;/gi,
    (statement: string, table: string, column: string) => {
      const cols = database.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
      return cols.some((c) => c.name.toLowerCase() === column.toLowerCase()) ? '' : statement;
    },
  );
}

/** Apply pending migrations in filename order. */
export function runMigrations(database: Database.Database): void {
  database.exec(
    'CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at INTEGER);',
  );

  const migrationsDir = join(__dirname, '../../migrations');
  let files: string[];
  try {
    files = readdirSync(migrationsDir)
      .filter((f) => f.endsWith('.sql'))
      .sort();
  } catch {
    return; // skip if migrations dir missing
  }

  const applied = new Set(
    database
      .prepare('SELECT name FROM schema_migrations')
      .all()
      .map((r: any) => r.name),
  );
  const insert = database.prepare('INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)');

  for (const file of files) {
    if (applied.has(file)) continue;
    const sql = readFileSync(join(migrationsDir, file), 'utf8');
    // The file and its record in one transaction: a start that is killed while
    // a migration runs leaves nothing half-applied behind.
    database.transaction(() => {
      database.exec(pendingStatements(database, sql));
      insert.run(file, Date.now());
    })();
  }
}

/** Tell the launcher (scripts/service.mjs) that start-up is doing long work, so
 *  it does not take the silence for a hang and kill the process. */
export function reportStartupWork(what: string): void {
  try {
    process.send?.({ type: 'progress', what });
  } catch {
    /* not started by the launcher, or the channel is gone */
  }
  console.log(`[db] ${what} — this can take a while on a large database`);
}

/** Per-device tables: their columns besides ts and group_id (with SQL types). */
const DEVICE_KEYED_TABLES: Record<string, string[]> = {
  dish_history: [
    'downlink_bps INTEGER',
    'uplink_bps INTEGER',
    'power_in REAL',
    'pop_ping_latency_ms REAL',
    'pop_ping_drop_rate REAL',
  ],
  sat_switch: ['norad_id TEXT NOT NULL', 'name TEXT', 'confirmed INTEGER NOT NULL DEFAULT 1'],
  obstruction_stats: ['overall REAL', 'clear_pct REAL'],
  router_status: ['payload_json TEXT NOT NULL'],
  wifi_config: ['payload_json TEXT NOT NULL'],
};

/**
 * Bring the per-device schema to its target state, whatever state it is in:
 *   - metric_raw has a group_id column and an index on (group_id, ts);
 *   - each table in DEVICE_KEYED_TABLES has group_id and the primary key
 *     (group_id, ts), plus an index on ts for range scans and retention.
 *
 * It looks at the real schema instead of trusting a migration record, so it is
 * safe to run on every start and repairs every earlier state: a database from
 * before per-device data, one where the old SQL migrations 013/014 ran fully,
 * and one where they were interrupted (columns added but not recorded, or a
 * half-built `<table>_new` left behind). Each table is rebuilt in its own
 * transaction, so being killed again changes nothing.
 */
export function ensureDeviceScopeSchema(database: Database.Database): void {
  const exists = (name: string, type = 'table') =>
    !!database.prepare('SELECT 1 FROM sqlite_master WHERE type = ? AND name = ?').get(type, name);
  const columns = (table: string) =>
    database.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string; pk: number }>;
  let announced = false;
  const work = () => {
    if (!announced) reportStartupWork('upgrading the database for per-device data');
    announced = true;
  };

  if (exists('metric_raw')) {
    if (!columns('metric_raw').some((c) => c.name === 'group_id')) {
      work();
      database.exec('ALTER TABLE metric_raw ADD COLUMN group_id TEXT');
    }
    if (!exists('idx_metric_raw_group_ts', 'index')) {
      work();
      database.exec('CREATE INDEX idx_metric_raw_group_ts ON metric_raw(group_id, ts)');
    }
  }

  for (const [table, cols] of Object.entries(DEVICE_KEYED_TABLES)) {
    const tmp = `${table}_new`;
    database.transaction(() => {
      // Left behind by an interrupted rebuild. With the original still there the
      // copy may be incomplete: discard it. Without the original, the copy had
      // finished (the original is dropped only after it): it IS the table.
      if (exists(tmp)) {
        if (exists(table)) database.exec(`DROP TABLE ${tmp}`);
        else database.exec(`ALTER TABLE ${tmp} RENAME TO ${table}`);
      }
      if (!exists(table)) return; // created by an earlier migration; nothing to key
      const info = columns(table);
      const pk = info
        .filter((c) => c.pk > 0)
        .sort((a, b) => a.pk - b.pk)
        .map((c) => c.name)
        .join(',');
      if (pk !== 'group_id,ts') {
        work();
        const names = cols.map((c) => c.split(' ')[0]);
        const group = info.some((c) => c.name === 'group_id') ? 'group_id' : 'NULL';
        database.exec(
          `CREATE TABLE ${tmp} (ts INTEGER NOT NULL, ${cols.join(', ')}, group_id TEXT, ` +
            `PRIMARY KEY (group_id, ts));
           INSERT OR IGNORE INTO ${tmp} (ts, ${names.join(', ')}, group_id)
             SELECT ts, ${names.join(', ')}, ${group} FROM ${table};
           DROP TABLE ${table};
           ALTER TABLE ${tmp} RENAME TO ${table};`,
        );
      }
      database.exec(`CREATE INDEX IF NOT EXISTS idx_${table}_ts ON ${table}(ts)`);
    })();
  }
}
