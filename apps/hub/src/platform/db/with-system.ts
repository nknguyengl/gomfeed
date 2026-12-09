import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type pg from 'pg';
import { z } from 'zod';
import { recordAudit } from '../audit.ts';
import type { Tx } from './with-tenant.ts';

export interface SystemOptions {
  /** Who asked, e.g. an operator name or `cli`; recorded in the audit row. */
  actor?: string;
  /** Workspace the change is about, when there is one. */
  workspaceId?: string;
  /** A read that must see one moment of the database: REPEATABLE READ, READ ONLY. */
  consistentRead?: boolean;
}

export interface SystemDb {
  /**
   * Cross-tenant access as hub_system (BYPASSRLS). Only for system administration (the admin
   * CLI and pages) and data migrations. `reason` is mandatory; if the transaction wrote anything, an
   * audit row `system.write` carrying the reason is appended in the same transaction.
   */
  withSystem<T>(reason: string, fn: (tx: Tx) => Promise<T>, options?: SystemOptions): Promise<T>;
}

const Reason = z.string().trim().min(3).max(500);

/** hub_system pool; small on purpose (`max: 2`), it serves admin actions only. */
export const SYSTEM_POOL_MAX = 2;

export function createSystemDb(systemPool: pg.Pool): SystemDb {
  const db = drizzle({ client: systemPool });
  return {
    async withSystem(reason, fn, options = {}) {
      const parsedReason = Reason.safeParse(reason);
      if (!parsedReason.success) throw new TypeError('withSystem requires a reason (3-500 characters)');
      return db.transaction(async (tx) => {
        await tx.execute(sql`select set_config('app.system_reason', ${parsedReason.data}, true)`);
        const result = await fn(tx);
        // A transaction id is assigned only once the transaction writes, so this detects writes
        // without asking callers to declare them.
        const probe = await tx.execute<{ wrote: boolean }>(
          sql`select pg_current_xact_id_if_assigned() is not null as wrote`,
        );
        if (probe.rows[0]?.wrote) {
          await recordAudit(tx, {
            workspaceId: options.workspaceId ?? null,
            actor: { type: 'system', id: options.actor ?? null },
            action: 'system.write',
            metadata: { reason: parsedReason.data },
          });
        }
        return result;
      }, options.consistentRead ? { isolationLevel: 'repeatable read', accessMode: 'read only' } : undefined);
    },
  };
}
