import { Inject, Injectable } from '@nestjs/common';
import { CATALOG_SOURCE_KINDS, Channel, type RunWarning, type SourceParams } from '@gomfeed/contracts';
import { and, eq, isNotNull, sql } from 'drizzle-orm';
import { POOL_DB, type PoolDb } from '../../../platform/db/with-pool.ts';
import type { Tx } from '../../../platform/db/with-tenant.ts';
import { signal } from '../../../platform/signals.ts';
import { withCommentCount, type CommentCount } from '../domain/comment-counts.ts';
import type { CollectedItem } from '../domain/item-mapping.ts';
import { emptyStreakWarning, isEdit, planNextRun, poolFeedLabel } from '../domain/source-rules.ts';
import { poolFeeds, poolItemFeeds, poolItemLabels, poolItems } from '../schema.ts';
import type { UpsertCounts } from './item-store.ts';
import { lockPoolRevs } from './pool-revs.ts';
import type { ReadOutcome } from './public-read.ts';
import { systemReadSchedule } from './system-sources.ts';

/**
 * A claimed pool read lasts this long. A read answers or times out well before; a claim older than
 * this lost its process (hub restart) and the feed is due again, so no separate sweep is needed.
 */
export const POOL_READ_LEASE_MINUTES = 15;

// A pool feed is read on the system sources' schedule and size (`systemReadSchedule`), so pooling changes no read volume per feed.

/**
 * A pool feed claimed for one read; `claimedAt` is the claim's token, `pool_feeds.last_run_at` as
 * Postgres prints it (a Date would lose its microseconds and never match again).
 */
export interface PoolRead {
  feedId: string;
  channel: Channel;
  action: string;
  params: SourceParams;
  claimedAt: string;
}

export interface FinishedPoolRead extends UpsertCounts {
  fetched: number;
  /** The empty-streak warning when the feed stopped producing posts; null otherwise. */
  warning: RunWarning | null;
}

/** Claims up to `limit` due feeds that a live catalog lists. */
async function claimDueFeeds(tx: Tx, limit: number): Promise<PoolRead[]> {
  if (limit <= 0) return [];
  const { rows } = await tx.execute<{ id: string; channel: string; action: string; params: SourceParams; claimed_at: string }>(sql`
    update pool_feeds f
    set last_run_at = now(), next_run_at = now() + make_interval(mins => ${POOL_READ_LEASE_MINUTES})
    where f.id in (
      select d.id from pool_feeds d
      where d.next_run_at <= now()
        -- Only kinds the catalog takes: a feed of another kind left from before is never read.
        and d.channel || '.' || d.action = any(${sql.param([...CATALOG_SOURCE_KINDS])}::text[])
        and exists (
          select 1 from lookup.pool_catalog() c
          where c.channel = d.channel and c.action = d.action and c.params = d.params)
      order by d.next_run_at, d.id
      limit ${limit}
      for update skip locked)
    returning f.id, f.channel, f.action, f.params, f.last_run_at::text as claimed_at`);
  return rows.map((r) => ({
    feedId: r.id,
    channel: Channel.parse(r.channel),
    action: r.action,
    params: r.params,
    claimedAt: r.claimed_at,
  }));
}

/**
 * The pool's feeds and posts, inside the pool frame only (`withPool`). Posts are stored with the
 * workspace collector's rules (`ItemStore.upsert`), with the feed in place of the source.
 */
@Injectable()
export class PoolStore {
  constructor(@Inject(POOL_DB) private readonly db: PoolDb) {}

  /**
   * Adds a feed row for every read key an enabled catalog source of a live or priority industry lists (several
   * industries listing one key share it), then claims up to `limit` of the live feeds that are due:
   * their next run moves one lease ahead, so neither this process nor another starts them again
   * meanwhile. Feeds no live catalog lists any more keep their rows (and posts) but are not read.
   */
  claimDue(limit: number): Promise<PoolRead[]> {
    if (limit <= 0) return Promise.resolve([]);
    return this.db.withPool(async (tx) => {
      await tx.execute(sql`
        insert into pool_feeds (channel, action, params)
        select distinct c.channel, c.action, c.params from lookup.pool_catalog() c
        on conflict (channel, action, params) do nothing`);
      return claimDueFeeds(tx, limit);
    });
  }

  /**
   * Stores a claimed read's outcome and plans the feed's next run (backoff, jitter, empty streak).
   * A claim that expired and was taken again meanwhile is dropped: null.
   */
  finishRead(read: PoolRead, outcome: ReadOutcome): Promise<FinishedPoolRead | null> {
    return this.db.withPool(async (tx) => {
      const [feed] = await tx
        .select()
        .from(poolFeeds)
        .where(and(eq(poolFeeds.id, read.feedId), sql`${poolFeeds.lastRunAt} = ${read.claimedAt}::timestamptz`))
        .for('update');
      if (!feed) return null;
      const [had] = await tx.select({ one: sql`1` }).from(poolItemFeeds).where(eq(poolItemFeeds.feedId, feed.id)).limit(1);
      const counts = outcome.ok ? await upsertPoolItems(tx, feed.id, outcome.feed.items) : { new: 0, updated: 0 };
      const fetched = outcome.ok ? outcome.feed.items.length : 0;
      const plan = planNextRun(
        { everyMinutes: systemReadSchedule(feed).everyMinutes, failCount: feed.failCount, emptyCount: feed.emptyCount },
        { code: outcome.ok ? null : outcome.code, fetched, hadItemsBefore: had !== undefined, retryAt: outcome.ok ? null : outcome.retryAt },
        new Date(),
      );
      await tx
        .update(poolFeeds)
        .set({
          nextRunAt: plan.nextRunAt,
          failCount: plan.failCount,
          emptyCount: plan.emptyCount,
          lastFetched: fetched,
          lastErrorCode: outcome.ok ? null : outcome.code,
        })
        .where(eq(poolFeeds.id, feed.id));
      await signal(tx, {
        kind: 'read',
        scope: 'pool',
        channel: feed.channel as Channel,
        ok: outcome.ok,
        new: counts.new,
        label: poolFeedLabel(feed.action, feed.params),
        ...(outcome.ok ? {} : { errorCode: outcome.code }),
      });
      return { ...counts, fetched, warning: plan.emptyStreak ? emptyStreakWarning(plan.emptyCount) : null };
    });
  }

}

/**
 * `ItemStore.upsert` for the pool: one row per `(channel, native_id)` whichever feed read it,
 * stored oldest first; an edit reported by a feed already linked to the post replaces the text and
 * takes a new `text_rev` (labels of the old text stop being served); anything else only moves
 * `last_seen_at` and notes the number of comments shown. Every post is linked to the feed; a known post newly linked gets new label revs,
 * so delivery serves it to the workspaces only this feed reaches. Takes the pool rev lock first, as
 * every writer of `pool_rev_seq` does.
 */
export async function upsertPoolItems(tx: Tx, feedId: string, batch: readonly CollectedItem[]): Promise<UpsertCounts> {
  const counts: UpsertCounts = { new: 0, updated: 0 };
  if (batch.length === 0) return counts;
  await lockPoolRevs(tx);
  // The first (newest) entry of a post listed twice wins, as in `ItemStore.upsert`.
  const unique = new Map<string, CollectedItem>();
  for (const it of batch) {
    const key = `${it.channel}\u0000${it.nativeId}`;
    if (!unique.has(key)) unique.set(key, it);
  }
  const now = new Date();
  for (const it of [...unique.values()].toReversed()) {
    const result = await tx.execute<{ id: string; text: string; comment_counts: CommentCount[]; inserted: boolean; linked: boolean }>(sql`
      insert into pool_items as i (channel, native_id, url, author, text, posted_at, raw, comment_counts, first_seen_at, last_seen_at)
      values (${it.channel}, ${it.nativeId}, ${it.url}, ${it.author}, ${it.text}, ${it.postedAt}::timestamptz,
              ${JSON.stringify(it.raw ?? null)}::jsonb, ${JSON.stringify(withCommentCount([], it.comments, now) ?? [])}::jsonb, clock_timestamp(), clock_timestamp())
      on conflict (channel, native_id) do update set last_seen_at = now()
      returning i.id, i.text, i.comment_counts, (i.xmax = 0) as inserted,
        exists (select 1 from pool_item_feeds f where f.pool_item_id = i.id and f.feed_id = ${feedId}) as linked`);
    const row = result.rows[0]!;
    if (row.inserted) {
      counts.new++;
    } else if (row.linked && isEdit(row.text, it.text)) {
      await tx
        .update(poolItems)
        .set({
          text: it.text,
          url: it.url,
          author: sql`coalesce(${it.author}, ${poolItems.author})`,
          postedAt: sql`coalesce(${it.postedAt}::timestamptz, ${poolItems.postedAt})`,
          raw: it.raw ?? null,
          textRev: sql`nextval('pool_rev_seq')`,
        })
        .where(eq(poolItems.id, row.id));
      counts.updated++;
    }
    const commentCounts = row.inserted ? null : withCommentCount(row.comment_counts, it.comments, now);
    if (commentCounts) await tx.update(poolItems).set({ commentCounts }).where(eq(poolItems.id, row.id));
    const linked = await tx.insert(poolItemFeeds).values({ poolItemId: row.id, feedId }).onConflictDoNothing().returning({ feedId: poolItemFeeds.feedId });
    // A post an earlier feed brought in reaches the workspaces this feed serves (another industry,
    // an opt-out of the other feed) only if its labels come up again in the delivery order.
    if (!row.inserted && linked.length > 0) {
      await tx.update(poolItemLabels).set({ rev: sql`nextval('pool_rev_seq')` }).where(and(eq(poolItemLabels.poolItemId, row.id), isNotNull(poolItemLabels.rev)));
    }
  }
  return counts;
}
