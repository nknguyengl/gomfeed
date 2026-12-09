import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import pg from 'pg';
import { pgDumpInvocation, type BackupFn } from '../../src/platform/db/migrate.ts';

const run = promisify(execFile);

/** Throwaway passwords for the test container only. */
export const TEST_PASSWORDS = { hub_owner: 'owner_pw', hub_app: 'app_pw', hub_system: 'system_pw' } as const;

const ROLES_SQL = new URL('../../src/platform/db/roles.sql', import.meta.url);

export function withCredentials(baseUrl: string, user: string, password: string, database?: string): string {
  const url = new URL(baseUrl);
  url.username = user;
  url.password = password;
  if (database) url.pathname = `/${database}`;
  return url.toString();
}

/** Run roles.sql (idempotent) as superuser on `superUrl`'s database and set test passwords. */
export async function bootstrapRoles(superUrl: string): Promise<void> {
  const client = new pg.Client({ connectionString: superUrl });
  await client.connect();
  try {
    await client.query(await readFile(ROLES_SQL, 'utf8'));
    for (const [role, password] of Object.entries(TEST_PASSWORDS)) {
      await client.query(`alter role ${role} password '${password}'`);
    }
  } finally {
    await client.end();
  }
}

/**
 * Backup that runs the real pg_dump inside the test container (the host has no pg_dump), with
 * the exact arguments `hub migrate` would use; the host and file path are mapped into the container.
 */
export function containerBackup(containerId: string, calls?: string[]): BackupFn {
  return async (target) => {
    const inside = new URL(target.connectionString);
    inside.hostname = 'localhost';
    inside.port = '5432';
    const file = `/tmp/${path.basename(target.file)}`;
    const { args, env } = pgDumpInvocation({ connectionString: inside.toString(), file });
    const envArgs = Object.entries(env).flatMap(([key, value]) => ['-e', `${key}=${value}`]);
    await run('docker', ['exec', ...envArgs, containerId, 'pg_dump', ...args]);
    calls?.push(file);
  };
}

/** Restore a dump made by containerBackup as plain SQL data (COPY blocks) and return it. */
export async function dumpData(containerId: string, file: string): Promise<string> {
  const { stdout } = await run('docker', ['exec', containerId, 'pg_restore', '--data-only', '--file=-', file], {
    maxBuffer: 64 * 1024 * 1024,
  });
  return stdout;
}

/** drizzle 0.45 wraps driver errors in DrizzleQueryError; the SQLSTATE lives on `cause`. */
export function sqlState(err: unknown): string | undefined {
  let current: unknown = err;
  while (current instanceof Error) {
    const code = (current as Error & { code?: unknown }).code;
    if (typeof code === 'string') return code;
    current = current.cause;
  }
  return undefined;
}

export async function expectSqlState(promise: Promise<unknown>, state: string): Promise<void> {
  try {
    await promise;
  } catch (err) {
    if (sqlState(err) === state) return;
    throw new Error(`expected SQLSTATE ${state}, got ${sqlState(err) ?? 'none'}: ${(err as Error).message}`, {
      cause: err,
    });
  }
  throw new Error(`expected SQLSTATE ${state}, but the statement succeeded`);
}

/**
 * Create a workspace (organization) with settings via the BYPASSRLS system pool. It is seeded like a
 * workspace awaiting a legacy import (`cutover_done = false`), so the collect scheduler skips it.
 */
export async function seedWorkspace(system: pg.Pool, id: string, label: string): Promise<void> {
  await system.query(
    `insert into organization (id, name, slug, created_at) values ($1, $2, $3, now()) on conflict (id) do nothing`,
    [id, label, `${label.toLowerCase()}-${id.slice(0, 8)}`],
  );
  await system.query(`insert into workspace_settings (workspace_id, cutover_done) values ($1, false) on conflict (workspace_id) do nothing`, [
    id,
  ]);
}

export interface SignalRow {
  id: number;
  kind: string;
  severity: string;
  workspace_id: string | null;
  industry_id: string | null;
  channel: string | null;
  payload: Record<string, unknown>;
}

/** Highest id in the signal log (0 when empty); read as hub_system, which may read the log. */
export async function lastSignalId(system: pg.Pool): Promise<number> {
  const { rows } = await system.query<{ id: string | null }>('select max(id) as id from signal_events');
  return Number(rows[0]?.id ?? 0);
}

/** Signals written after `afterId`, oldest first, of `kind` when given. */
export async function signalsAfter(system: pg.Pool, afterId: number, kind?: string): Promise<SignalRow[]> {
  const { rows } = await system.query<SignalRow & { id: string }>(
    `select id, kind, severity, workspace_id, industry_id, channel, payload from signal_events
      where id > $1 and ($2::text is null or kind = $2) order by id`,
    [afterId, kind ?? null],
  );
  return rows.map((row) => ({ ...row, id: Number(row.id) }));
}
