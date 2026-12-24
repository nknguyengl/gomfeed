// The per-post writes every writer of workspace items shares (a run, the pool seed and delivery).
// Plain functions taking the tenant transaction; the caller holds the workspace's rev lock.
import type { Topic } from '@gomfeed/contracts';
import { eq, sql } from 'drizzle-orm';
import type { Tx } from '../../../platform/db/with-tenant.ts';
import { withCommentCount, type CommentCount } from '../domain/comment-counts.ts';
import type { CollectedItem } from '../domain/item-mapping.ts';
import { isEdit } from '../domain/source-rules.ts';
import { itemPoolFeeds, items, itemSources, itemTopics, itemVersions } from '../schema.ts';
import { lockItemRevs } from './item-revs.ts';

export interface StoredItem {
  id: string;
  /** The text the workspace holds after this write. */
  text: string;
  textRev: number;
  inserted: boolean;
  updated: boolean;
}

/** What brought a post: one of the workspace's sources, or the pool feeds its subscription is served by. */
export type ItemOrigin = { sourceId: string } | { poolFeedIds: readonly string[] };

/**
 * Stores one post with the collector's rules: a new post is inserted with fresh revs; with `edits`,
 * an edit reported by what already brought the item (the same source; for the pool, any pool feed)
 * saves the old text and takes a new rev and text rev; everything else only moves `last_seen_at`
 * and notes the number of comments shown, which is no change to the post.
 * The post is linked to what brought it. Call `lockItemRevs` first.
 */
export async function storeItem(tx: Tx, workspaceId: string, from: ItemOrigin, it: CollectedItem, options: { edits: boolean }): Promise<StoredItem> {
  const linkedTo =
    'sourceId' in from
      ? sql`exists (select 1 from item_sources s where s.item_id = i.id and s.source_id = ${from.sourceId})`
      : sql`exists (select 1 from item_pool_feeds f where f.item_id = i.id)`;
  // On conflict the row is locked and `text` is the stored one, so the edit check below cannot
  // race another writer of the same post.
  const now = new Date();
  const result = await tx.execute<{ id: string; text: string; text_rev: string; comment_counts: CommentCount[]; inserted: boolean; linked: boolean }>(sql`
    insert into items as i (workspace_id, channel, native_id, url, author, text, posted_at, raw, comment_counts, first_seen_at, last_seen_at)
    values (${workspaceId}, ${it.channel}, ${it.nativeId}, ${it.url}, ${it.author}, ${it.text}, ${it.postedAt}::timestamptz,
            ${JSON.stringify(it.raw ?? null)}::jsonb, ${JSON.stringify(withCommentCount([], it.comments, now) ?? [])}::jsonb, clock_timestamp(), clock_timestamp())
    on conflict (workspace_id, channel, native_id) do update set last_seen_at = now()
    returning i.id, i.text, i.text_rev, i.comment_counts, (i.xmax = 0) as inserted,
      ${linkedTo} as linked`);
  const row = result.rows[0]!;
  const stored: StoredItem = { id: row.id, text: row.text, textRev: Number(row.text_rev), inserted: row.inserted, updated: false };
  const commentCounts = row.inserted ? null : withCommentCount(row.comment_counts, it.comments, now);
  if (commentCounts) await tx.update(items).set({ commentCounts }).where(eq(items.id, row.id));
  if (!row.inserted && options.edits && row.linked && isEdit(row.text, it.text)) {
    await tx.insert(itemVersions).values({ workspaceId, itemId: row.id, text: row.text });
    const [edited] = await tx
      .update(items)
      .set({
        text: it.text,
        url: it.url,
        author: sql`coalesce(${it.author}, ${items.author})`,
        postedAt: sql`coalesce(${it.postedAt}::timestamptz, ${items.postedAt})`,
        raw: it.raw ?? null,
        rev: sql`nextval('items_rev_seq')`,
        textRev: sql`nextval('items_rev_seq')`,
      })
      .where(eq(items.id, row.id))
      .returning({ textRev: items.textRev });
    Object.assign(stored, { text: it.text, textRev: edited!.textRev, updated: true });
  }
  if ('sourceId' in from) {
    await tx.insert(itemSources).values({ workspaceId, itemId: row.id, sourceId: from.sourceId }).onConflictDoNothing();
  } else if (from.poolFeedIds.length > 0) {
    await tx
      .insert(itemPoolFeeds)
      .values(from.poolFeedIds.map((poolFeedId) => ({ workspaceId, itemId: row.id, poolFeedId })))
      .onConflictDoNothing();
  }
  return stored;
}

export interface TopicLabelsToSave {
  topics: readonly Topic[];
  industryMatch: boolean | null;
  industryId?: string | null;
}

/**
 * Labels for the text rev `textRev`; never replaces labels of a newer text saved meanwhile, and
 * does not write the same labels again. Labels that differ from the stored ones change the item,
 * so it takes a new rev and shows up again in the changes feed.
 */
export async function writeTopics(tx: Tx, workspaceId: string, itemId: string, textRev: number, labels: TopicLabelsToSave, model: string): Promise<void> {
  const { topics, industryMatch } = labels;
  const industryId = labels.industryId ?? null;
  // Before the first row lock, as every rev writer does: the item's rev moves below. Every writer
  // of item_topics holds it too, so `previous` stays current until the upsert.
  await lockItemRevs(tx, workspaceId);
  const [previous] = await tx.select({ topics: itemTopics.topics }).from(itemTopics).where(eq(itemTopics.itemId, itemId));
  const saved = await tx
    .insert(itemTopics)
    .values({ itemId, workspaceId, topics: [...topics], industryMatch, industryId, rev: textRev, model })
    .onConflictDoUpdate({
      target: itemTopics.itemId,
      set: { topics: [...topics], industryMatch, industryId, rev: textRev, model, classifiedAt: sql`now()` },
      setWhere: sql`${itemTopics.rev} <= ${textRev} and (${itemTopics.topics}, ${itemTopics.industryMatch}, ${itemTopics.industryId}, ${itemTopics.rev}, ${itemTopics.model}) is distinct from (excluded.topics, excluded.industry_match, excluded.industry_id, excluded.rev, excluded.model)`,
    })
    .returning({ itemId: itemTopics.itemId });
  // Same labels for a new text (or from another model) are not a change an Item shows.
  if (saved.length > 0 && JSON.stringify(previous?.topics ?? null) !== JSON.stringify(topics)) {
    await tx.update(items).set({ rev: sql`nextval('items_rev_seq')` }).where(eq(items.id, itemId));
  }
}
