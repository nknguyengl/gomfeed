import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { drizzle } from 'drizzle-orm/node-postgres';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import type { Logger } from '../logger.ts';

/** Fixed key for pg_advisory_lock: concurrent `hub migrate` runs serialize on it. */
export const MIGRATE_LOCK_KEY = 7_206_142_853_001n;

const HUB_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
export const DEFAULT_MIGRATIONS_FOLDER = path.join(HUB_ROOT, 'drizzle');
export const DEFAULT_CUSTOM_FOLDER = path.join(HUB_ROOT, 'drizzle', 'custom');

const MIGRATIONS_SCHEMA = 'drizzle';
const MIGRATIONS_TABLE = '__drizzle_migrations';
const CUSTOM_TABLE = 'hub_custom_sql';

export interface BackupTarget {
  /** Owner DSN, password included; implementations must not log it. */
  connectionString: string;
  /** Absolute path of the dump file to write. */
  file: string;
}

export type BackupFn = (target: BackupTarget) => Promise<void>;

export interface MigrateOptions {
  /** hub_owner DSN (MIGRATION_DATABASE_URL). */
  connectionString: string;
  /** Directory for the pre-migration dump (HUB_BACKUP_DIR). */
  backupDir: string;
  migrationsFolder?: string;
  customFolder?: string;
  /** Defaults to running pg_dump; tests inject one that runs pg_dump inside the container. */
  backup?: BackupFn;
  logger?: Logger;
  /** Clock for the dump file name. */
  now?: () => Date;
}

export interface MigrateResult {
  appliedMigrations: string[];
  appliedCustom: string[];
  /** Null when nothing was pending (no dump is taken). */
  backupFile: string | null;
}

export interface PgDumpInvocation {
  args: string[];
  env: Record<string, string>;
}

/**
 * pg_dump arguments for a pre-migration backup. The dump runs as hub_backup (SET ROLE via
 * `--role`): FORCE RLS makes the owner see zero rows, hub_backup bypasses RLS read-only. The
 * password travels in PGPASSWORD, never on the command line.
 */
export function pgDumpInvocation(target: BackupTarget): PgDumpInvocation {
  const url = new URL(target.connectionString);
  const password = decodeURIComponent(url.password);
  url.password = '';
  const env: Record<string, string> = {};
  if (password) env.PGPASSWORD = password;
  return {
    args: ['--format=custom', `--file=${target.file}`, '--role=hub_backup', '--no-password', `--dbname=${url.toString()}`],
    env,
  };
}

export const pgDumpBackup: BackupFn = (target) => {
  const { args, env } = pgDumpInvocation(target);
  return new Promise((resolve, reject) => {
    const child = spawn('pg_dump', args, { env: { ...process.env, ...env }, stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk;
    });
    child.on('error', (err) => reject(new Error(`pg_dump could not start: ${err.message}`)));
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`pg_dump exited with code ${code}: ${stderr.trim().slice(0, 2000)}`));
    });
  });
};

interface CustomFile {
  name: string;
  sha256: string;
  sql: string;
}

async function readCustomFiles(folder: string): Promise<CustomFile[]> {
  let names: string[];
  try {
    names = (await readdir(folder)).filter((name) => name.endsWith('.sql')).sort();
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw err;
  }
  return Promise.all(
    names.map(async (name) => {
      const sql = await readFile(path.join(folder, name), 'utf8');
      return { name, sql, sha256: createHash('sha256').update(sql).digest('hex') };
    }),
  );
}

/** The database holds migrations newer than every one this code ships. */
export class NewerDatabaseError extends Error {
  constructor(applied: number, known: number) {
    super(
      `the database was migrated by a newer server (migration ${applied}; this server knows up to ${known}): run that server version or a newer one`,
    );
    this.name = 'NewerDatabaseError';
  }
}

function dumpFileName(now: Date): string {
  return `hub-${now.toISOString().replace(/[:.]/g, '-')}.dump`;
}

/**
 * Apply pending drizzle migrations, then the repeatable custom SQL files whose content changed.
 * Runs as hub_owner under a session advisory lock, so concurrent runs serialize and the later one
 * finds nothing pending. A pg_dump is taken before anything is applied; a failed dump aborts.
 */
export async function runMigrations(options: MigrateOptions): Promise<MigrateResult> {
  const migrationsFolder = options.migrationsFolder ?? DEFAULT_MIGRATIONS_FOLDER;
  const customFolder = options.customFolder ?? DEFAULT_CUSTOM_FOLDER;
  const backup = options.backup ?? pgDumpBackup;
  const logger = options.logger;
  const now = options.now ?? (() => new Date());

  const migrations = readMigrationFiles({ migrationsFolder });
  const customFiles = await readCustomFiles(customFolder);

  const client = new pg.Client({ connectionString: options.connectionString, application_name: 'hub-migrate' });
  await client.connect();
  let locked = false;
  try {
    await client.query('select pg_advisory_lock($1)', [MIGRATE_LOCK_KEY.toString()]);
    locked = true;

    await client.query(`create schema if not exists ${MIGRATIONS_SCHEMA}`);
    await client.query(
      `create table if not exists ${MIGRATIONS_SCHEMA}.${CUSTOM_TABLE} (
         name text primary key, sha256 text not null, applied_at timestamptz not null default now())`,
    );

    const { rows: tableRows } = await client.query<{ exists: boolean }>(
      `select to_regclass('${MIGRATIONS_SCHEMA}.${MIGRATIONS_TABLE}') is not null as exists`,
    );
    let lastApplied = -1;
    if (tableRows[0]?.exists) {
      const { rows } = await client.query<{ last: string | null }>(
        `select max(created_at)::text as last from ${MIGRATIONS_SCHEMA}.${MIGRATIONS_TABLE}`,
      );
      lastApplied = rows[0]?.last == null ? -1 : Number(rows[0].last);
    }
    // A database a newer server migrated (a backup of it restored, or a server moved back to an
    // older version) has a schema this code does not know: running on it would break in odd places.
    const newestKnown = Math.max(-1, ...migrations.map((m) => m.folderMillis));
    if (lastApplied > newestKnown) throw new NewerDatabaseError(lastApplied, newestKnown);
    const pendingMigrations = migrations.filter((m) => m.folderMillis > lastApplied);

    const { rows: customRows } = await client.query<{ name: string; sha256: string }>(
      `select name, sha256 from ${MIGRATIONS_SCHEMA}.${CUSTOM_TABLE}`,
    );
    const appliedHashes = new Map(customRows.map((row) => [row.name, row.sha256]));
    const pendingCustom = customFiles.filter((file) => appliedHashes.get(file.name) !== file.sha256);

    if (pendingMigrations.length === 0 && pendingCustom.length === 0) {
      logger?.info('database is up to date; nothing to migrate');
      return { appliedMigrations: [], appliedCustom: [], backupFile: null };
    }

    await mkdir(options.backupDir, { recursive: true });
    const backupFile = path.resolve(options.backupDir, dumpFileName(now()));
    logger?.info({ backupFile }, 'taking pre-migration backup');
    await backup({ connectionString: options.connectionString, file: backupFile });

    const journal = JSON.parse(await readFile(path.join(migrationsFolder, 'meta', '_journal.json'), 'utf8')) as {
      entries: { when: number; tag: string }[];
    };
    const tagByMillis = new Map(journal.entries.map((entry) => [entry.when, entry.tag]));
    const appliedMigrations = pendingMigrations.map((m) => tagByMillis.get(m.folderMillis) ?? String(m.folderMillis));

    if (pendingMigrations.length > 0) {
      logger?.info({ migrations: appliedMigrations }, 'applying migrations');
      await migrate(drizzle({ client }), {
        migrationsFolder,
        migrationsSchema: MIGRATIONS_SCHEMA,
        migrationsTable: MIGRATIONS_TABLE,
      });
    }

    for (const file of pendingCustom) {
      logger?.info({ file: file.name }, 'applying custom sql');
      await client.query('begin');
      try {
        await client.query(file.sql);
        await client.query(
          `insert into ${MIGRATIONS_SCHEMA}.${CUSTOM_TABLE} (name, sha256) values ($1, $2)
           on conflict (name) do update set sha256 = excluded.sha256, applied_at = now()`,
          [file.name, file.sha256],
        );
        await client.query('commit');
      } catch (err) {
        await client.query('rollback').catch(() => undefined);
        throw new Error(`custom sql ${file.name} failed: ${(err as Error).message}`, { cause: err });
      }
    }

    return { appliedMigrations, appliedCustom: pendingCustom.map((file) => file.name), backupFile };
  } finally {
    if (locked) await client.query('select pg_advisory_unlock($1)', [MIGRATE_LOCK_KEY.toString()]).catch(() => undefined);
    await client.end().catch(() => undefined);
  }
}
