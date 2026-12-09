// The one rule every writer of `items.rev` and `items.text_rev` follows. Plain drizzle, no Nest: the `hub` CLI's import
// takes the same lock as the run upsert.
import { sql } from 'drizzle-orm';
import type { Tx } from '../../../platform/db/with-tenant.ts';

/**
 * Takes the workspace's rev lock until the transaction ends. Call it before the first statement
 * that assigns a rev (an insert into items, `nextval('items_rev_seq')` on an update of one) or
 * locks a row whose rev it will move (topic labels).
 *
 * Postgres makes a commit visible before it releases the transaction's locks, so the next writer
 * of the workspace draws its revs only once the previous writer's revs are visible to every new
 * snapshot. Revs therefore become visible in rev order: a changes reader that saw rev N can never
 * later find a committed rev below N, and "pass the last rev back" is lossless without any
 * snapshot bookkeeping. A writer that assigns a rev without this lock breaks that guarantee.
 */
export async function lockItemRevs(tx: Tx, workspaceId: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`items:${workspaceId}`}, 0))`);
}
