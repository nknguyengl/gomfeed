import { WorkspaceId } from '@gomfeed/contracts';
import { sql } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import type pg from 'pg';
import { tenantFrame } from './tenant-frame.ts';

type Db = NodePgDatabase;

/** Transaction handle passed to callbacks of `withTenant` and `withSystem`. */
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

export interface TenantDb {
  /**
   * The only way runtime code reaches tenant data: one transaction whose first statement sets
   * the transaction-local `app.workspace_id`, so RLS limits every query to that workspace and the
   * setting dies with COMMIT/ROLLBACK. Membership must be checked before calling this.
   * Throws inside a tenant frame (a `@TenantScoped` route or a job): use the frame's transaction.
   */
  withTenant<T>(workspaceId: string, fn: (tx: Tx) => Promise<T>): Promise<T>;
}

export function createTenantDb(appPool: pg.Pool): TenantDb {
  const db = drizzle({ client: appPool });
  return {
    async withTenant(workspaceId, fn) {
      const parsed = WorkspaceId.safeParse(workspaceId);
      if (!parsed.success) throw new TypeError('workspaceId must be a uuid');
      if (tenantFrame.getStore()) {
        throw new Error('withTenant called inside a tenant transaction; use TenantTx.tx instead');
      }
      return db.transaction(async (tx) => {
        await tx.execute(sql`select set_config('app.workspace_id', ${parsed.data}, true)`);
        return fn(tx);
      });
    },
  };
}
