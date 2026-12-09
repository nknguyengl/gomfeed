// The one rule every writer of `pool_rev_seq` values follows (pool post text revisions, pool labels).
import { sql } from 'drizzle-orm';
import type { Tx } from '../../../platform/db/with-tenant.ts';

/**
 * Takes the pool rev lock until the transaction ends. Call it before the first statement that
 * draws from `pool_rev_seq` (an insert into pool_items, an edit of one, saving a pool label).
 * As with `lockItemRevs`, revs then become visible in rev order, so a workspace's delivery cursor
 * (`pool_subscriptions.rev`) that saw rev N never later misses a committed rev below N.
 */
export async function lockPoolRevs(tx: Tx): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended('pool-revs', 0))`);
}
