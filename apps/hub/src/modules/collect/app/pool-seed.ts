import { Channel, Topic } from '@gomfeed/contracts';
import { sql } from 'drizzle-orm';
import type { Tx } from '../../../platform/db/with-tenant.ts';
import { notify } from '../../../platform/nest/notify-hub.ts';
import { lockItemRevs } from './item-revs.ts';
import { storeItem, writeTopics } from './item-writes.ts';

/** The seed of a workspace that just picked its industry; `lookup.pool_seed_page()` applies the same bounds. */
export const POOL_SEED_DAYS = 7;
export const POOL_SEED_MAX = 30;

/** A post the pool serves the workspace, as `lookup.pool_delivery` and `lookup.pool_seed_page` answer it. */
export type PoolRow = {
  channel: string;
  native_id: string;
  url: string;
  author: string | null;
  text: string;
  posted_at: string | null;
  raw: unknown;
  topics: string[] | null;
  industry_match: boolean | null;
  model: string | null;
  rev: string;
  pool_feed_ids: string[];
};

/**
 * Stores pool posts in the current workspace in the given order, each linked to the pool feeds
 * that served it, and writes the pool's labels for a post held at the pool's text (a post held
 * with another text, or one the pool gave up on, is left to the workspace classifier). The caller
 * holds the workspace's rev lock. Answers how many posts were new and how many edited.
 */
export async function storePoolRows(
  tx: Tx,
  input: { workspaceId: string; industryId: string | null; rows: readonly PoolRow[]; edits: boolean },
): Promise<{ new: number; updated: number }> {
  const counts = { new: 0, updated: 0 };
  for (const row of input.rows) {
    const stored = await storeItem(
      tx,
      input.workspaceId,
      { poolFeedIds: row.pool_feed_ids },
      { channel: Channel.parse(row.channel), nativeId: row.native_id, url: row.url, author: row.author, text: row.text, postedAt: row.posted_at, raw: row.raw },
      { edits: input.edits },
    );
    if (stored.inserted) counts.new++;
    else if (stored.updated) counts.updated++;
    if (row.industry_match === null || stored.text !== row.text) continue;
    const topics = (row.topics ?? []).filter((t): t is Topic => Topic.safeParse(t).success);
    await writeTopics(tx, input.workspaceId, stored.id, stored.textRev, { topics, industryMatch: row.industry_match, industryId: input.industryId }, row.model ?? 'pool');
  }
  return counts;
}

/**
 * Subscribes the current workspace (the caller's tenant transaction, after its new industry is
 * saved in `lead_settings`) to its industry's pool from scratch: the read it had opted out of are
 * served again, and the cursor starts at the industry's head, read before the seed so a label
 * saved in between is delivered later rather than skipped. With `seed`, the pool's matching posts
 * of the last days are stored at once, already labelled: no model is called. A workspace without an industry is not subscribed.
 */
export async function seedFromPool(tx: Tx, input: { workspaceId: string; seed?: boolean }): Promise<{ seeded: number }> {
  const { workspaceId } = input;
  const [settings] = (await tx.execute<{ industry_id: string | null }>(sql`select industry_id from lead_settings`)).rows;
  const industryId = settings?.industry_id ?? null;
  if (industryId === null) {
    await tx.execute(sql`delete from pool_subscriptions`);
    return { seeded: 0 };
  }
  const head = Number((await tx.execute<{ head: string }>(sql`select lookup.pool_head_rev() as head`)).rows[0]!.head);
  // The subscription row first, then the rev lock: delivery takes them in that order too.
  await tx.execute(sql`
    insert into pool_subscriptions (workspace_id, rev, next_run_at, created_at)
    values (${workspaceId}, ${head}, now(), now())
    on conflict (workspace_id) do update
      set rev = excluded.rev, next_run_at = now(), created_at = now(), last_delivered_at = null`);
  await tx.execute(sql`delete from pool_feed_optouts`);
  if (input.seed === false) return { seeded: 0 };
  const { rows } = await tx.execute<PoolRow>(sql`select * from lookup.pool_seed_page()`);
  if (rows.length === 0) return { seeded: 0 };
  await lockItemRevs(tx, workspaceId);
  // Oldest first, as a run stores a feed, so "newest first" keeps the pool's order.
  const counts = await storePoolRows(tx, { workspaceId, industryId, rows: rows.toReversed(), edits: false });
  await notify(tx, { type: 'items.changed', workspaceId });
  return { seeded: counts.new };
}
