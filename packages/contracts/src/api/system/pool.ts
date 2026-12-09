import { z } from 'zod';
import { IndustryId } from '../../ids.ts';
import { Timestamp } from '../common.ts';
import { pageOf, pageQuery } from '../paging.ts';
import { SourceParams } from '../sources.ts';

export const POOL_FEED_SORT_FIELDS = ['nextRunAt', 'postCount'] as const;

/** Query of `GET /api/system/pool-feeds`: the industry pool's feeds, next due first by default. */
export const PoolFeedQuery = pageQuery(POOL_FEED_SORT_FIELDS, { field: 'nextRunAt', dir: 'asc' }).extend({
  industryId: IndustryId.optional(),
});
export type PoolFeedQuery = z.infer<typeof PoolFeedQuery>;

/** One feed of the pool with its read state (read only). */
export const PoolFeed = z.strictObject({
  id: z.uuid(),
  channel: z.string(),
  action: z.string(),
  params: SourceParams,
  /** Industries whose enabled catalog lists the feed; none: it is no longer read. */
  industryIds: z.array(IndustryId),
  postCount: z.number().int().min(0),
  nextRunAt: Timestamp,
  lastRunAt: Timestamp.nullable(),
  lastFetched: z.number().int().nullable(),
  failCount: z.number().int().min(0),
  emptyCount: z.number().int().min(0),
  lastErrorCode: z.string().nullable(),
});
export type PoolFeed = z.infer<typeof PoolFeed>;

export const PoolFeedPage = pageOf(PoolFeed);
export type PoolFeedPage = z.infer<typeof PoolFeedPage>;
