import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type pg from 'pg';
import { tenantFrame } from './tenant-frame.ts';
import type { Tx } from './with-tenant.ts';

/**
 * DI token of the `PoolDb`, kept in this file (not `db-tokens.ts`) so that injecting it means
 * importing this file, which the boundary rules restrict.
 */
export const POOL_DB = Symbol('POOL_DB');

export interface PoolDb {
  /**
   * The only way runtime code reaches the industry pool tables: one hub_app transaction that sets
   * the transaction-local `app.pool` and no workspace, so the pool policy admits pool rows and the
   * tenant policy admits none. Throws inside a tenant frame: pool rows and tenant rows are never
   * handled in one transaction (a workspace reads the pool through `lookup` functions instead).
   * Only the files allow-listed in `.dependency-cruiser.cjs` may import this.
   */
  withPool<T>(fn: (tx: Tx) => Promise<T>): Promise<T>;
}

export function createPoolDb(appPool: pg.Pool): PoolDb {
  const db = drizzle({ client: appPool });
  return {
    async withPool(fn) {
      if (tenantFrame.getStore()) throw new Error('withPool called inside a tenant transaction');
      return db.transaction(async (tx) => {
        await tx.execute(sql`select set_config('app.pool', 'on', true), set_config('app.workspace_id', '', true)`);
        return fn(tx);
      });
    },
  };
}
