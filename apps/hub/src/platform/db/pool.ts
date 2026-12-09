import pg from 'pg';
import type { Logger } from '../logger.ts';

export interface PoolOptions {
  connectionString: string;
  max: number;
  /** Shown in pg_stat_activity, e.g. `hub-app`, `hub-system`, `hub-jobs`. */
  applicationName: string;
  /** Wait for a free connection at most this long, then fail (mapped to 503 BUSY). */
  connectionTimeoutMillis?: number;
  /** Close a connection left idle this long (pg's default: 10s). */
  idleTimeoutMillis?: number;
}

export const POOL_CONNECT_TIMEOUT_MS = 5000;

/** pg-pool rejects with this message when no connection frees up within the timeout. */
export function isPoolTimeout(err: unknown): boolean {
  return err instanceof Error && err.message.startsWith('timeout exceeded when trying to connect');
}

/** Postgres cancelled the statement (SQLSTATE 57014), as `statement_timeout` does to a slow list read. */
export function isStatementTimeout(err: unknown): boolean {
  let current: unknown = err;
  for (let depth = 0; current instanceof Error && depth < 5; depth++) {
    if ((current as Error & { code?: unknown }).code === '57014') return true;
    current = current.cause;
  }
  return false;
}

export function createPool(options: PoolOptions, logger?: Logger): pg.Pool {
  const pool = new pg.Pool({
    connectionString: options.connectionString,
    max: options.max,
    application_name: options.applicationName,
    connectionTimeoutMillis: options.connectionTimeoutMillis ?? POOL_CONNECT_TIMEOUT_MS,
    ...(options.idleTimeoutMillis === undefined ? {} : { idleTimeoutMillis: options.idleTimeoutMillis }),
  });
  // An idle client losing its connection emits on the pool; without a listener Node crashes.
  pool.on('error', (err) => logger?.error({ err, pool: options.applicationName }, 'idle postgres client error'));
  return pool;
}

export interface RoleExpectation {
  /** hub_app must not bypass RLS; hub_system must. */
  bypassRls: boolean;
}

/**
 * Startup guard: the long-running hub never runs as a superuser or as the table owner
 * (an owner DSN in the wrong variable would silently weaken RLS and audit_log protection).
 */
export async function assertConnectionRole(pool: pg.Pool, expected: RoleExpectation): Promise<string> {
  const { rows } = await pool.query<{ role: string; super: boolean; bypass: boolean; owned: number }>(`
    select current_user as role, r.rolsuper as super, r.rolbypassrls as bypass,
           (select count(*)::int from pg_class c join pg_namespace n on n.oid = c.relnamespace
             where c.relowner = r.oid and n.nspname = 'public') as owned
    from pg_roles r where r.rolname = current_user`);
  const row = rows[0];
  if (!row) throw new Error('could not read the current database role');
  if (row.super) throw new Error(`database role ${row.role} is a superuser; refusing to run the hub with it`);
  if (row.owned > 0) throw new Error(`database role ${row.role} owns tables; refusing to run the hub as the owner`);
  if (row.bypass !== expected.bypassRls) {
    throw new Error(`database role ${row.role} has bypassrls=${row.bypass}, expected ${expected.bypassRls}`);
  }
  return row.role;
}
