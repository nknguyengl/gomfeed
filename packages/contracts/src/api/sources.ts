import { z } from 'zod';
import { FeedSource, READ_WARNING_CODES } from '../agent-protocol.ts';
import { ErrorCode } from '../errors.ts';
import { JobId, RunId, SocialAccountId, SourceId } from '../ids.ts';
import { Timestamp } from './common.ts';
import { BooleanParam, csvOf, listQuery, SearchText, withPage } from './paging.ts';

/**
 * Every channel the collector reads; a superset of the agent's social platforms (bluesky, forum
 * and youtube are read-only, public).
 */
export const CHANNELS = ['facebook', 'threads', 'reddit', 'x', 'instagram', 'bluesky', 'forum', 'youtube', 'tiktok'] as const;
export const Channel = z.enum(CHANNELS);
export type Channel = z.infer<typeof Channel>;

/** How a source is read. `public`: by the hub, no account; `account`: through a member's logged-in profile, by an agent. */
export const BACKENDS = ['public', 'account'] as const;
export const Backend = z.enum(BACKENDS);
export type Backend = z.infer<typeof Backend>;

export interface ParamSpec {
  name: string;
  label: string;
  type: 'string' | 'enum';
  required: boolean;
  options?: readonly string[];
  default?: string;
}

export interface ActionSpec {
  backends: readonly Backend[];
  params: readonly ParamSpec[];
  /** Only the back office's industry catalog adds it (it spends a quota or an address the whole hub shares); members cannot. */
  systemOnly?: boolean;
}

const TIMELINE_TYPES = ['for-you', 'following'] as const;

/**
 * Days the hub keeps YouTube data: its developer policies allow 30 at most. A read drops comments
 * older than this, and a daily purge deletes the posts stored longer.
 */
export const YOUTUBE_KEEP_DAYS = 30;

/** The XenForo forums the hub reads; each maps to a fixed host in the hub, so no member-given URL is fetched. */
export const FORUM_SITES = ['otofun', 'voz'] as const;

/**
 * What each channel can read, and through which backend. The hub validates sources against it and
 * the SPA builds the source form from it.
 */
export const CHANNEL_CATALOG = {
  facebook: {
    group: { backends: ['public', 'account'], params: [{ name: 'group', label: 'Group id or slug', type: 'string', required: true }] },
    feed: { backends: ['account'], params: [] },
  },
  threads: {
    search: {
      backends: ['public'],
      params: [
        { name: 'q', label: 'Keyword', type: 'string', required: true },
        { name: 'type', label: 'Order', type: 'enum', required: false, options: ['recent', 'top'], default: 'recent' },
      ],
    },
    user: { backends: ['public'], params: [{ name: 'user', label: 'Username (no @)', type: 'string', required: true }] },
    feed: { backends: ['account'], params: [] },
  },
  reddit: {
    subreddit: { backends: ['public'], params: [{ name: 'sub', label: 'Subreddit (no r/)', type: 'string', required: true }] },
    search: { backends: ['public'], params: [{ name: 'q', label: 'Keyword', type: 'string', required: true }] },
    feed: { backends: ['account'], params: [] },
  },
  x: {
    feed: {
      backends: ['account'],
      params: [{ name: 'type', label: 'Feed', type: 'enum', required: false, options: TIMELINE_TYPES, default: 'for-you' }],
    },
  },
  instagram: {
    explore: { backends: ['account'], params: [] },
  },
  bluesky: {
    search: { backends: ['public'], params: [{ name: 'q', label: 'Keyword', type: 'string', required: true }] },
  },
  forum: {
    board: {
      backends: ['public'],
      systemOnly: true,
      params: [
        { name: 'site', label: 'Forum', type: 'enum', required: true, options: FORUM_SITES },
        { name: 'board', label: 'Board number', type: 'string', required: true },
      ],
    },
  },
  youtube: {
    channel: { backends: ['public'], systemOnly: true, params: [{ name: 'channel', label: 'Channel id (UC…)', type: 'string', required: true }] },
    search: { backends: ['public'], systemOnly: true, params: [{ name: 'q', label: 'Keyword', type: 'string', required: true }] },
  },
  tiktok: {
    search: { backends: ['account'], params: [{ name: 'q', label: 'Keyword', type: 'string', required: true }] },
  },
} as const satisfies Record<Channel, Record<string, ActionSpec>>;

/** Param values are short plain strings (ids, slugs, keywords); the hub checks them against the catalog. */
export const SourceParams = z.record(z.string().regex(/^[a-z]+$/).max(32), z.string().trim().min(1).max(200));
export type SourceParams = z.infer<typeof SourceParams>;

const EveryMinutes = z.number().int().min(5).max(7 * 24 * 60);
const MaxItems = z.number().int().min(1).max(100);
const Label = z.string().trim().min(1).max(100);

/**
 * What a run warns about: a source that read nothing several runs in a row, items dropped for lack of an
 * id, or why the agent read nothing (see `READ_WARNING_CODES`).
 */
export const RUN_WARNING_CODES = ['EMPTY_STREAK', 'SKIPPED_ITEMS', ...READ_WARNING_CODES] as const;
export const RunWarningCode = z.enum(RUN_WARNING_CODES);
export type RunWarningCode = z.infer<typeof RunWarningCode>;

/** A warning left by a run; `n` counts the empty runs in a row or the skipped items. */
export const RunWarning = z.strictObject({
  code: RunWarningCode,
  n: z.number().int().min(0).optional(),
});
export type RunWarning = z.infer<typeof RunWarning>;

export const SourceRun = z.strictObject({
  id: RunId,
  startedAt: Timestamp,
  finishedAt: Timestamp.nullable(),
  /** The agent job that reads an `account` source; null for `public`. */
  jobId: JobId.nullable(),
  fetched: z.number().int().min(0),
  new: z.number().int().min(0),
  updated: z.number().int().min(0),
  errorCode: ErrorCode.nullable(),
  errorMessage: z.string().nullable(),
  /** Warnings by code; a plain string is a warning stored before codes, shown as an unknown warning. */
  warnings: z.array(z.union([RunWarning, z.string()])),
});
export type SourceRun = z.infer<typeof SourceRun>;

export const Source = z.strictObject({
  id: SourceId,
  channel: Channel,
  action: z.string(),
  params: SourceParams,
  backend: Backend,
  /** The account whose profile reads an `account` source; always null for `public`. */
  socialAccountId: SocialAccountId.nullable(),
  everyMinutes: EveryMinutes,
  maxItems: MaxItems,
  enabled: z.boolean(),
  label: z.string().nullable(),
  nextRunAt: Timestamp.nullable(),
  failCount: z.number().int().min(0),
  /** Successful runs in a row that found nothing although the source had items before. */
  emptyCount: z.number().int().min(0),
  lastRun: SourceRun.nullable(),
  itemCount: z.number().int().min(0),
  createdAt: Timestamp,
});
export type Source = z.infer<typeof Source>;

/**
 * What the system reads for the workspace, by kind: never a group, keyword, link or name. `count`:
 * the enabled catalog sources of its industry; `ready`: those the system has read
 * successfully at least once (for display only, not a sign the workspace has posts yet).
 */
export const SystemSourceKind = z.strictObject({
  channel: Channel,
  action: z.string(),
  count: z.number().int().min(0),
  ready: z.number().int().min(0),
});
export type SystemSourceKind = z.infer<typeof SystemSourceKind>;

/**
 * `GET /api/w/:ws/sources/system-summary` (`workspace:read`): the system's reads for the
 * workspace's industry.
 * `industry` is null and `kinds` empty while the workspace has no approved industry.
 */
export const SystemSourceSummary = z.strictObject({
  industry: z.strictObject({ nameVi: z.string(), nameEn: z.string() }).nullable(),
  kinds: z.array(SystemSourceKind),
  lastDeliveredAt: Timestamp.nullable(),
});
export type SystemSourceSummary = z.infer<typeof SystemSourceSummary>;

/** `GET /api/w/:ws/sources` (`workspace:read`) without `page`. `collecting` is false until the workspace's cutover is done. */
export const SourceList = z.strictObject({
  items: z.array(Source),
  collecting: z.boolean(),
});
export type SourceList = z.infer<typeof SourceList>;

export const SOURCE_SORT_FIELDS = ['name', 'everyMinutes', 'itemCount', 'nextRunAt'] as const;

/**
 * Query of `GET /api/w/:ws/sources` (see `listQuery`): by channel then creation unless sorted.
 * `name` sorts by the label, or by the target (group, keyword, …) when there is none; a
 * `nextRunAt` sort puts unscheduled sources last. `q` matches label, target, channel and action,
 * ignoring case and Vietnamese diacritics, every word. Without `page` there is no row cap.
 */
export const SourceQuery = listQuery(SOURCE_SORT_FIELDS).extend({
  q: SearchText.optional(),
  enabled: BooleanParam.optional(),
  channel: csvOf(Channel).optional(),
});
export type SourceQuery = z.infer<typeof SourceQuery>;

/** `GET /api/w/:ws/sources?page=…`. */
export const SourcePage = withPage(SourceList);
export type SourcePage = z.infer<typeof SourcePage>;

/**
 * `POST /api/w/:ws/sources` (`source:manage`) → 201 `{ id }`, always an `own` source; 409
 * `BAD_INPUT` when the same read already exists.
 */
export const CreateSourceInput = z.strictObject({
  channel: Channel,
  action: z.string().min(1).max(32),
  params: SourceParams.default({}),
  backend: Backend,
  socialAccountId: SocialAccountId.optional(),
  everyMinutes: EveryMinutes,
  maxItems: MaxItems.default(20),
  label: Label.optional(),
});
export type CreateSourceInput = z.infer<typeof CreateSourceInput>;

/**
 * `PATCH /api/w/:ws/sources/:id` (`source:manage`) → 204. Channel, action, params and backend are
 * fixed. A `system` source takes `enabled` only (409 `BAD_INPUT` otherwise).
 */
export const UpdateSourceInput = z
  .strictObject({
    everyMinutes: EveryMinutes.optional(),
    maxItems: MaxItems.optional(),
    enabled: z.boolean().optional(),
    label: Label.nullable().optional(),
    socialAccountId: SocialAccountId.optional(),
  })
  .refine((patch) => Object.values(patch).some((v) => v !== undefined), 'nothing to change');
export type UpdateSourceInput = z.infer<typeof UpdateSourceInput>;

/**
 * `POST /api/w/:ws/sources/:id/run` (`source:manage`) → 202 `{ runId }`: runs now, past the
 * schedule but not past the account guard (409 `CHECKPOINT` / `RATE_LIMITED` when it refuses).
 * Also 409 `BUSY` while the source, or another source of its account, is being read, and 409
 * `RATE_LIMITED` while another public read of the workspace is open.
 * `DELETE /api/w/:ws/sources/:id` (`source:manage`) → 204; items stay. 409 `BAD_INPUT` for a
 * `system` source.
 */
export const RunStarted = z.strictObject({ runId: RunId });
export type RunStarted = z.infer<typeof RunStarted>;

/** `GET /api/w/:ws/sources/:id/runs` (`workspace:read`), newest first, at most 50. */
export const SourceRunList = z.strictObject({ items: z.array(SourceRun) });
export type SourceRunList = z.infer<typeof SourceRunList>;

/**
 * The `read.feed` input of an `account` source; null when the catalog has no agent read for it, or
 * its params are not ones the agent takes (a TikTok keyword over 100 characters, a control character).
 */
export function feedOfSource(channel: Channel, action: string, params: SourceParams): FeedSource | null {
  const feed = FeedSource.safeParse(feedCandidate(channel, action, params));
  return feed.success ? feed.data : null;
}

function feedCandidate(channel: Channel, action: string, params: SourceParams): unknown {
  switch (`${channel}.${action}`) {
    case 'facebook.group':
      return params.group ? { source: 'facebook.group', group: params.group } : null;
    case 'facebook.feed':
      return { source: 'facebook.feed' };
    case 'threads.feed':
      return { source: 'threads.feed' };
    case 'reddit.feed':
      return { source: 'reddit.feed' };
    case 'instagram.explore':
      return { source: 'instagram.explore' };
    case 'x.feed':
      return { source: 'x.feed', type: params.type === 'following' ? 'following' : 'for-you' };
    case 'tiktok.search':
      return params.q ? { source: 'tiktok.search', q: params.q } : null;
    default:
      return null;
  }
}
