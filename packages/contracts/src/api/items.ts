import { z } from 'zod';
import { ItemId, SourceId } from '../ids.ts';
import { Timestamp } from './common.ts';
import { csvOf, pageOf, pageQuery, SearchText } from './paging.ts';
import { Channel } from './sources.ts';

/** Topic labels the classifier assigns (multi-label, zero or more per item). */
export const TOPICS = {
  ai: 'AI',
  tech: 'Công nghệ',
  politics: 'Chính trị',
} as const;
export const TOPIC_KEYS = Object.keys(TOPICS) as (keyof typeof TOPICS)[];
export const Topic = z.enum(TOPIC_KEYS as [keyof typeof TOPICS, ...(keyof typeof TOPICS)[]]);
export type Topic = z.infer<typeof Topic>;

export const Item = z.strictObject({
  id: ItemId,
  /**
   * Grows on every change this object shows: insert, an edit of the text, new topic labels, an
   * import rewriting the post. A cursor for consumers that follow changes.
   */
  rev: z.number().int().positive(),
  channel: Channel,
  nativeId: z.string(),
  url: z.string(),
  author: z.string().nullable(),
  text: z.string(),
  postedAt: Timestamp.nullable(),
  firstSeenAt: Timestamp,
  lastSeenAt: Timestamp,
  /** null: not classified yet (or the classifier is off). */
  topics: z.array(Topic).nullable(),
  /** Versions kept because the text was edited after it was first stored. */
  versionCount: z.number().int().min(0),
  /**
   * Whether the post may be a client of the workspace's current industry (the `match=industry`
   * rule). null: not classified yet. A label made for another industry reads as false.
   */
  industryMatch: z.boolean().nullable(),
});
export type Item = z.infer<typeof Item>;

const Limit = z.coerce.number().int().min(1).max(200);

/** `match=industry`: only the posts the classifier found matching the workspace's current industry. */
export const ITEM_MATCHES = ['industry'] as const;
export const ItemMatch = z.enum(ITEM_MATCHES);
export type ItemMatch = z.infer<typeof ItemMatch>;

/** Columns `GET /api/w/:ws/items` sorts by; `postedAt` is the post's time, or when it was first read when the source gave none. */
export const ITEM_SORT_FIELDS = ['firstSeenAt', 'postedAt'] as const;

/**
 * `GET /api/w/:ws/items` (`workspace:read`): one page, newest first by default (`sort=firstSeenAt.desc`).
 * `channel` and `topic` take several comma-separated values; `q` matches words without regard to
 * Vietnamese diacritics; `match=industry` keeps the posts that may be clients of the workspace's
 * industry (none while it has no industry); `since` keeps posts first read at or after it.
 */
export const ItemQuery = pageQuery(ITEM_SORT_FIELDS, { field: 'firstSeenAt', dir: 'desc' }).extend({
  channel: csvOf(Channel).optional(),
  sourceId: SourceId.optional(),
  topic: csvOf(Topic).optional(),
  match: ItemMatch.optional(),
  q: SearchText.optional(),
  since: Timestamp.optional(),
});
export type ItemQuery = z.infer<typeof ItemQuery>;

/**
 * `GET /api/w/:ws/items/matches` (`workspace:read`): how many collected posts the classifier found
 * matching the workspace's current industry (0 without one); a post classified for an earlier
 * industry does not count until it is asked again.
 */
export const ItemMatchCount = z.strictObject({ industry: z.number().int().min(0) });
export type ItemMatchCount = z.infer<typeof ItemMatchCount>;

/** Hours `GET /api/w/:ws/items/activity` covers, counted from its `since`. */
export const ITEM_ACTIVITY_HOURS = 24;

export const ItemActivityQuery = z.strictObject({ since: Timestamp });
export type ItemActivityQuery = z.infer<typeof ItemActivityQuery>;

/**
 * `GET /api/w/:ws/items/activity?since=` (`workspace:read`): how many posts were first read in each
 * of the `ITEM_ACTIVITY_HOURS` hours after `since`, per channel. `hour` 0 starts at `since`; an hour
 * and channel with no post is left out. `matches` counts the posts of the bucket that match the
 * workspace's current industry (the `match=industry` rule).
 */
export const ItemActivity = z.strictObject({
  since: Timestamp,
  buckets: z.array(
    z.strictObject({
      hour: z.number().int().min(0).max(ITEM_ACTIVITY_HOURS - 1),
      channel: Channel,
      items: z.number().int().min(1),
      matches: z.number().int().min(0),
    }),
  ),
});
export type ItemActivity = z.infer<typeof ItemActivity>;

export const ItemPage = pageOf(Item);
export type ItemPage = z.infer<typeof ItemPage>;

/**
 * `GET /api/w/:ws/items/changes?afterRev=` (`workspace:read`): items whose `rev` is above
 * `afterRev` (inserted, edited or labelled since), ascending by rev, each once in its current
 * state: an item stored unlabelled comes back when its topics are saved. The hub makes revs
 * visible in rev order, so a row committed late is never skipped; pass the last item's `rev` as
 * the next `afterRev`.
 */
export const ItemChangesQuery = z.strictObject({
  afterRev: z.coerce.number().int().min(0).default(0),
  limit: Limit.default(100),
});
export type ItemChangesQuery = z.infer<typeof ItemChangesQuery>;

export const ItemChanges = z.strictObject({ items: z.array(Item) });
export type ItemChanges = z.infer<typeof ItemChanges>;

/** `GET /api/w/:ws/items/:id/versions` (`workspace:read`): earlier texts, oldest first. */
export const ItemVersionList = z.strictObject({
  items: z.array(z.strictObject({ text: z.string(), seenAt: Timestamp })),
});
export type ItemVersionList = z.infer<typeof ItemVersionList>;
