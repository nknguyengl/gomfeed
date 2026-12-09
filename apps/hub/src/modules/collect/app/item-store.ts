import { Injectable } from '@nestjs/common';
import {
  Item,
  ITEM_ACTIVITY_HOURS,
  ItemActivity,
  Topic,
  type ItemChanges,
  type ItemChangesQuery,
  type ItemMatchCount,
  type ItemPage,
  type ItemQuery,
  type ItemVersionList,
} from '@gomfeed/contracts';
import { and, asc, count, desc, eq, gt, gte, inArray, lt, or, sql, type SQL } from 'drizzle-orm';
import { HubHttpError } from '../../../platform/nest/error-filter.ts';
import { TenantTx } from '../../../platform/nest/tenant-transaction.ts';
import { readPage, totalOver } from '../../../platform/paging.ts';
import type { CollectedItem } from '../domain/item-mapping.ts';
import { itemClassifyFailures, items, itemSources, itemTopics, itemVersions } from '../schema.ts';
import { lockItemRevs } from './item-revs.ts';
import { storeItem, writeTopics, type TopicLabelsToSave } from './item-writes.ts';

/**
 * The post's label says it matches the industry the workspace screens for now. `lead_settings`
 * belongs to the leads module; this reads only its industry id, under the same tenant RLS.
 */
const industryMatch = sql`${itemTopics.industryMatch} is true and ${itemTopics.industryId} = (select industry_id from lead_settings)`;

/** Failed labelling attempts of one rev after which the classifier leaves the item alone. */
export const CLASSIFY_MAX_ATTEMPTS = 3;

export interface UpsertCounts {
  new: number;
  updated: number;
}

const itemColumns = {
  id: items.id,
  rev: items.rev,
  channel: items.channel,
  nativeId: items.nativeId,
  url: items.url,
  author: items.author,
  text: items.text,
  postedAt: items.postedAt,
  firstSeenAt: items.firstSeenAt,
  lastSeenAt: items.lastSeenAt,
  topics: itemTopics.topics,
  versionCount: sql<number>`(select count(*)::int from item_versions v where v.item_id = ${items.id})`,
  industryMatch: sql<boolean | null>`case when ${itemTopics.itemId} is null then null else coalesce(${industryMatch}, false) end`,
};

/** Sort fields of the list; `postedAt` reads the "posted" column as shown (and `items_posted_or_seen_idx` serves it). */
const itemSort = {
  firstSeenAt: items.firstSeenAt,
  postedAt: sql`coalesce(${items.postedAt}, ${items.firstSeenAt})`,
};

interface ItemRow {
  id: string;
  rev: number;
  channel: string;
  nativeId: string;
  url: string;
  author: string | null;
  text: string;
  postedAt: Date | null;
  firstSeenAt: Date;
  lastSeenAt: Date;
  topics: string[] | null;
  versionCount: number;
  industryMatch: boolean | null;
}

function toItem(row: ItemRow): Item {
  return Item.parse({
    id: row.id,
    rev: row.rev,
    channel: row.channel,
    nativeId: row.nativeId,
    url: row.url,
    author: row.author,
    text: row.text,
    postedAt: row.postedAt?.toISOString() ?? null,
    firstSeenAt: row.firstSeenAt.toISOString(),
    lastSeenAt: row.lastSeenAt.toISOString(),
    // A label the classifier no longer knows is dropped rather than failing the whole list.
    topics: row.topics === null ? null : row.topics.filter((t) => Topic.safeParse(t).success),
    versionCount: row.versionCount,
    industryMatch: row.industryMatch,
  });
}

/**
 * Items of the current workspace (`TenantTx`): the upsert of a run, the list and changes feeds,
 * versions, and topic labels for the classifier.
 */
@Injectable()
export class ItemStore {
  constructor(private readonly tenant: TenantTx) {}

  /**
   * Stores one run's items with the collector's rules: a new post is inserted with fresh revs;
   * an edit reported by a source already linked to the item saves the old text and takes a new
   * rev and text rev; everything else (same text, a partial read, another source's shape of the post) only
   * moves `last_seen_at`. Every item is linked to the source.
   *
   * Revs are taken under the workspace's rev lock (`lockItemRevs`), so they become visible in rev
   * order and the changes feed never skips one.
   */
  async upsert(sourceId: string, batch: readonly CollectedItem[]): Promise<UpsertCounts> {
    const counts: UpsertCounts = { new: 0, updated: 0 };
    if (batch.length === 0) return counts;
    const tx = this.tenant.tx;
    const workspaceId = this.tenant.workspaceId;
    await lockItemRevs(tx, workspaceId);
    // Feeds list newest first. Storing oldest first, each with its own clock time, makes "newest
    // first" (first_seen_at desc) keep the feed's order inside one run instead of a random id order.
    // A feed that lists one post twice would otherwise record its second text as an edit.
    // The first (newest) entry wins.
    const unique = new Map<string, CollectedItem>();
    for (const it of batch) {
      const key = `${it.channel}\u0000${it.nativeId}`;
      if (!unique.has(key)) unique.set(key, it);
    }
    for (const it of [...unique.values()].toReversed()) {
      const stored = await storeItem(tx, workspaceId, { sourceId }, it, { edits: true });
      if (stored.inserted) counts.new++;
      else if (stored.updated) counts.updated++;
    }
    return counts;
  }

  /** Whether the source has stored any item yet (an empty run then counts towards the empty streak). */
  async sourceHasItems(sourceId: string): Promise<boolean> {
    const [row] = await this.tenant.tx.select({ one: sql`1` }).from(itemSources).where(eq(itemSources.sourceId, sourceId)).limit(1);
    return row !== undefined;
  }

  async list(query: ItemQuery): Promise<ItemPage> {
    const where: (SQL | undefined)[] = [];
    if (query.channel) where.push(inArray(items.channel, query.channel));
    if (query.since) where.push(gte(items.firstSeenAt, new Date(query.since)));
    if (query.sourceId) {
      where.push(sql`exists (select 1 from item_sources s where s.item_id = ${items.id} and s.source_id = ${query.sourceId})`);
    }
    if (query.topic) where.push(sql`${itemTopics.topics} ?| ${sql.param(query.topic)}::text[]`);
    if (query.match === 'industry') where.push(industryMatch);
    if (query.q) {
      where.push(sql`${items.search} @@ plainto_tsquery('simple'::regconfig, public.immutable_unaccent(${query.q}))`);
    }
    const tx = this.tenant.tx;
    const { rows, total } = await readPage(tx, query, {
      where: and(...where),
      sort: itemSort,
      id: items.id,
      rows: (filters, page) =>
        tx
          .select({ ...itemColumns, total: totalOver() })
          .from(items)
          .leftJoin(itemTopics, eq(itemTopics.itemId, items.id))
          .where(filters)
          .orderBy(...page.orderBy)
          .limit(page.limit)
          .offset(page.offset),
      count: async (filters) => {
        const [row] = await tx.select({ n: count() }).from(items).leftJoin(itemTopics, eq(itemTopics.itemId, items.id)).where(filters);
        return row?.n ?? 0;
      },
    });
    return { items: rows.map(toItem), total, page: query.page, perPage: query.perPage };
  }

  /**
   * Items changed after `afterRev` (inserted, edited, labelled), ascending by rev. Every rev writer
   * holds the workspace's rev lock until it commits (`lockItemRevs`), so a rev this query does not
   * see yet is always above the ones it returns: passing the last rev back as `afterRev` never
   * skips a change.
   */
  async changes(query: ItemChangesQuery): Promise<ItemChanges> {
    const rows = await this.tenant.tx
      .select(itemColumns)
      .from(items)
      .leftJoin(itemTopics, eq(itemTopics.itemId, items.id))
      .where(gt(items.rev, query.afterRev))
      .orderBy(asc(items.rev))
      .limit(query.limit);
    return { items: rows.map(toItem) };
  }

  /** Posts matching the workspace's current industry (see `industryMatch`). */
  async matchCount(): Promise<ItemMatchCount> {
    const [row] = await this.tenant.tx.select({ n: sql<number>`count(*)::int` }).from(itemTopics).where(industryMatch);
    return { industry: row?.n ?? 0 };
  }

  /**
   * Posts first read in each hour of the `ITEM_ACTIVITY_HOURS` after `since`, per channel, with how
   * many of them match the current industry. `items_newest_idx` serves the window.
   */
  async activity(since: Date): Promise<ItemActivity> {
    const from = since.toISOString();
    const until = new Date(since.getTime() + ITEM_ACTIVITY_HOURS * 3_600_000);
    const rows = await this.tenant.tx
      .select({
        hour: sql<number>`floor(extract(epoch from (${items.firstSeenAt} - ${from}::timestamptz)) / 3600)::int`,
        channel: items.channel,
        items: sql<number>`count(*)::int`,
        matches: sql<number>`(count(*) filter (where ${industryMatch}))::int`,
      })
      .from(items)
      .leftJoin(itemTopics, eq(itemTopics.itemId, items.id))
      .where(and(gte(items.firstSeenAt, since), lt(items.firstSeenAt, until)))
      // By position: the hour's expression carries a parameter, which Postgres would not match by text.
      .groupBy(sql`1`, sql`2`)
      .orderBy(sql`1`, sql`2`);
    return ItemActivity.parse({ since: from, buckets: rows });
  }

  async versions(itemId: string): Promise<ItemVersionList> {
    const tx = this.tenant.tx;
    const [item] = await tx.select({ id: items.id }).from(items).where(eq(items.id, itemId));
    if (!item) throw new HubHttpError(404, 'NOT_FOUND', 'Item not found');
    const rows = await tx
      .select({ text: itemVersions.text, seenAt: itemVersions.seenAt })
      .from(itemVersions)
      .where(eq(itemVersions.itemId, itemId))
      .orderBy(asc(itemVersions.seenAt), asc(itemVersions.id));
    return { items: rows.map((r) => ({ text: r.text, seenAt: r.seenAt.toISOString() })) };
  }

  /**
   * Items whose current text (`textRev`) has no topic labels yet, newest first, those that failed
   * before after the others; a text rev that failed CLASSIFY_MAX_ATTEMPTS times is left out. With
   * `recheck`, also the posts (posted or first read) since `recheck.since` whose industry flag
   * answers for another industry than `recheck.industryId`, or for none.
   */
  pendingTopics(limit: number, recheck: { industryId: string; since: Date } | null = null): Promise<{ id: string; textRev: number; text: string }[]> {
    const failures = sql<number>`coalesce(${itemClassifyFailures.attempts}, 0)`;
    const stale = recheck
      ? and(
          sql`${itemTopics.industryId} is distinct from ${recheck.industryId}::uuid`,
          sql`coalesce(${items.postedAt}, ${items.firstSeenAt}) >= ${recheck.since.toISOString()}::timestamptz`,
        )
      : undefined;
    return this.tenant.tx
      .select({ id: items.id, textRev: items.textRev, text: items.text })
      .from(items)
      .leftJoin(itemTopics, eq(itemTopics.itemId, items.id))
      .leftJoin(itemClassifyFailures, and(eq(itemClassifyFailures.itemId, items.id), eq(itemClassifyFailures.rev, items.textRev)))
      .where(and(or(sql`${itemTopics.itemId} is null`, lt(itemTopics.rev, items.textRev), stale), lt(failures, CLASSIFY_MAX_ATTEMPTS)))
      .orderBy(asc(failures), desc(items.firstSeenAt), desc(items.id))
      .limit(limit);
  }

  /** One more failed attempt at labelling `textRev`; a failure of another text rev starts the count again. */
  async recordClassifyFailure(itemId: string, textRev: number): Promise<void> {
    await this.tenant.tx
      .insert(itemClassifyFailures)
      .values({ itemId, workspaceId: this.tenant.workspaceId, rev: textRev, attempts: 1 })
      .onConflictDoUpdate({
        target: itemClassifyFailures.itemId,
        set: {
          attempts: sql`case when ${itemClassifyFailures.rev} = excluded.rev then ${itemClassifyFailures.attempts} + 1 else 1 end`,
          rev: sql`excluded.rev`,
          lastFailedAt: sql`now()`,
        },
      });
  }

  /**
   * Labels for the text rev `textRev`; never replaces labels of a newer text saved meanwhile, and
   * does not write the same labels again. Labels that differ from the stored ones change the item,
   * so it takes a new rev and shows up again in the changes feed.
   */
  async saveTopics(itemId: string, textRev: number, labels: TopicLabelsToSave, model: string): Promise<void> {
    await writeTopics(this.tenant.tx, this.tenant.workspaceId, itemId, textRev, labels, model);
  }
}
