// The legacy collector's SQLite schema, frozen when that app left the repo, so the import tests build
// the same database a real install has. Numbered migrations tracked in meta.schema_version.
import { DatabaseSync } from 'node:sqlite';
import { dirname, join } from 'node:path';

const MIGRATIONS: string[] = [
  `
CREATE TABLE sources (
  id INTEGER PRIMARY KEY, channel TEXT NOT NULL, action TEXT NOT NULL,
  params TEXT NOT NULL, backend TEXT NOT NULL, account TEXT NOT NULL,
  every_minutes INTEGER NOT NULL, max_items INTEGER NOT NULL DEFAULT 21,
  enabled INTEGER NOT NULL DEFAULT 1, label TEXT, next_run_at TEXT,
  fail_count INTEGER NOT NULL DEFAULT 0,
  empty_count INTEGER NOT NULL DEFAULT 0,
  UNIQUE(channel, action, params)
);
CREATE TABLE items (
  id INTEGER PRIMARY KEY,
  channel TEXT NOT NULL, native_id TEXT NOT NULL,
  url TEXT NOT NULL, author TEXT, text TEXT NOT NULL, posted_at TEXT,
  first_seen_at TEXT NOT NULL, last_seen_at TEXT NOT NULL, raw TEXT NOT NULL,
  rev INTEGER NOT NULL,
  UNIQUE (channel, native_id)
);
CREATE INDEX items_first_seen ON items(first_seen_at);
CREATE UNIQUE INDEX items_rev ON items(rev);
CREATE TABLE item_sources (
  item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  source_id INTEGER NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  first_seen_at TEXT NOT NULL,
  PRIMARY KEY (source_id, item_id)
) WITHOUT ROWID;
CREATE INDEX item_sources_item ON item_sources(item_id);
CREATE TABLE item_versions (
  item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  text TEXT NOT NULL, seen_at TEXT NOT NULL
);
CREATE TABLE runs (
  id INTEGER PRIMARY KEY,
  source_id INTEGER NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  started_at TEXT NOT NULL, finished_at TEXT,
  fetched INTEGER DEFAULT 0, new INTEGER DEFAULT 0, updated INTEGER DEFAULT 0,
  error_code TEXT, error_message TEXT, warnings TEXT
);
CREATE INDEX runs_source ON runs(source_id, id);
CREATE TABLE accounts (
  name TEXT NOT NULL, channel TEXT NOT NULL,
  lock_until TEXT, strikes INTEGER NOT NULL DEFAULT 0,
  day TEXT, runs_today INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (name, channel)
) WITHOUT ROWID;
CREATE VIRTUAL TABLE items_fts USING fts5(
  text, content='items', content_rowid='id',
  tokenize='unicode61 remove_diacritics 2'
);
CREATE TRIGGER items_ai AFTER INSERT ON items BEGIN
  INSERT INTO items_fts(rowid, text) VALUES (new.id, new.text);
END;
CREATE TRIGGER items_ad AFTER DELETE ON items BEGIN
  INSERT INTO items_fts(items_fts, rowid, text) VALUES ('delete', old.id, old.text);
END;
CREATE TRIGGER items_au AFTER UPDATE OF text ON items BEGIN
  INSERT INTO items_fts(items_fts, rowid, text) VALUES ('delete', old.id, old.text);
  INSERT INTO items_fts(rowid, text) VALUES (new.id, new.text);
END;
`,
  // LLM topic labels. `rev` is the items.rev they were computed for: an edit moves items.rev and makes them stale.
  `
CREATE TABLE item_topics (
  item_id INTEGER PRIMARY KEY REFERENCES items(id) ON DELETE CASCADE,
  topics TEXT NOT NULL,
  rev INTEGER NOT NULL,
  model TEXT NOT NULL,
  classified_at TEXT NOT NULL
);
`,
];

export const SCHEMA_VERSION = MIGRATIONS.length;

function currentVersion(db: DatabaseSync): number {
  const row = db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get() as { value: string } | undefined;
  return row ? Number(row.value) : 0;
}

/** Opens (or creates) the DB and applies pending migrations. Path ':memory:' is used by tests. */
export function openDatabase(path: string): DatabaseSync {
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');
  db.exec('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT)');
  migrate(db, path);
  return db;
}

function migrate(db: DatabaseSync, path: string): void {
  const from = currentVersion(db);
  if (from >= SCHEMA_VERSION) return;
  // Back up an existing DB before changing its schema; a fresh DB has nothing to lose.
  if (from > 0 && path !== ':memory:') {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    db.prepare('VACUUM INTO ?').run(join(dirname(path), `backup-${stamp}.db`));
  }
  for (let v = from; v < SCHEMA_VERSION; v++) {
    db.exec('BEGIN');
    try {
      db.exec(MIGRATIONS[v]!);
      db.prepare("INSERT INTO meta(key, value) VALUES ('schema_version', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(String(v + 1));
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }
}
