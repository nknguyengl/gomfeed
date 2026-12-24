import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  customType,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  pgSequence,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import type { RunWarning, SourceParams } from '@gomfeed/contracts';
import { organizationRef } from '../../platform/db/organization-ref.ts';
import { poolPolicy } from '../../platform/db/pool-policy.ts';
import { tenantPolicy } from '../../platform/db/tenant-policy.ts';
import type { CommentCount } from './domain/comment-counts.ts';

const tsvector = customType<{ data: string }>({ dataType: () => 'tsvector' });

/** `industries` belongs to the leads module, which builds on this one: named here only as an FK target. */
const industryRef = pgTable('industries', { id: uuid('id').primaryKey() });

const createdAt = () => timestamp('created_at', { withTimezone: true }).defaultNow().notNull();

/**
 * Item revisions, shared by every workspace: only the order matters, and a consumer reads its
 * workspace's rows only (RLS), so gaps from other workspaces are harmless.
 */
export const itemsRevSeq = pgSequence('items_rev_seq');

/**
 * A read the collector repeats: one channel action with its params, through one backend. An
 * `account` source reads with a social account (FK added by a custom migration, `ON DELETE SET NULL`
 * of that column only); a `public` source never has one. `params` is stored canonical, so the
 * unique index catches the same read entered twice. Every source is the workspace's own: what the
 * system reads for an industry reaches a workspace through its pool subscription, not as a source.
 */
export const sources = pgTable(
  'sources',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => organizationRef.id, { onDelete: 'cascade' }),
    channel: text('channel').notNull(),
    action: text('action').notNull(),
    params: jsonb('params').$type<SourceParams>().default({}).notNull(),
    backend: text('backend').notNull(),
    socialAccountId: uuid('social_account_id'),
    everyMinutes: integer('every_minutes').notNull(),
    maxItems: integer('max_items').default(20).notNull(),
    enabled: boolean('enabled').default(true).notNull(),
    label: text('label'),
    nextRunAt: timestamp('next_run_at', { withTimezone: true }).defaultNow(),
    failCount: integer('fail_count').default(0).notNull(),
    emptyCount: integer('empty_count').default(0).notNull(),
    /** Reads in a row that came back empty in a way a working page does not (`SUSPECT_EMPTY`). */
    suspectCount: integer('suspect_count').default(0).notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    unique('sources_workspace_id_id_key').on(t.workspaceId, t.id),
    uniqueIndex('sources_read_key').on(t.workspaceId, t.channel, t.action, t.params, t.backend),
    index('sources_due_idx').on(t.workspaceId, t.nextRunAt).where(sql`${t.enabled}`),
    index('sources_social_account_idx').on(t.socialAccountId),
    check('sources_backend_check', sql`${t.backend} in ('public', 'account')`),
    check('sources_account_check', sql`${t.backend} = 'account' or ${t.socialAccountId} is null`),
    check('sources_every_minutes_check', sql`${t.everyMinutes} between 5 and 10080`),
    check('sources_max_items_check', sql`${t.maxItems} between 1 and 100`),
    tenantPolicy(t.workspaceId),
  ],
).enableRLS();

/**
 * The curated sources of an industry, kept by system admins (`hub system industry-sources`). Not a
 * tenant table: RLS is on with no policy, so no workspace reads it; the pool reads the enabled rows
 * and serves their posts to every workspace on the industry, without an account.
 */
export const industrySources = pgTable(
  'industry_sources',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    industryId: uuid('industry_id')
      .notNull()
      .references(() => industryRef.id, { onDelete: 'cascade' }),
    channel: text('channel').notNull(),
    action: text('action').notNull(),
    params: jsonb('params').$type<SourceParams>().notNull(),
    note: text('note'),
    enabled: boolean('enabled').default(true).notNull(),
    createdAt: createdAt(),
    createdBy: text('created_by').notNull(),
  },
  (t) => [uniqueIndex('industry_sources_read_key').on(t.industryId, t.channel, t.action, t.params)],
).enableRLS();

/**
 * One post, deduped per workspace by `(channel, native_id)` whichever source or backend read it.
 * `rev` (the changes cursor) takes a new value on every change an `Item` shows: insert, edit,
 * topic labels, the import rewriting it. `text_rev` takes one on insert and on an edit of the text
 * only: topic labels are computed for it. Both come from `items_rev_seq`, always under the
 * workspace's rev lock (`lockItemRevs`), and `search` indexes text + author without diacritics.
 */
export const items = pgTable(
  'items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => organizationRef.id, { onDelete: 'cascade' }),
    channel: text('channel').notNull(),
    nativeId: text('native_id').notNull(),
    url: text('url').notNull(),
    author: text('author'),
    text: text('text').notNull(),
    postedAt: timestamp('posted_at', { withTimezone: true }),
    raw: jsonb('raw'),
    firstSeenAt: timestamp('first_seen_at', { withTimezone: true }).defaultNow().notNull(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).defaultNow().notNull(),
    rev: bigint('rev', { mode: 'number' })
      .default(sql`nextval('items_rev_seq')`)
      .notNull(),
    textRev: bigint('text_rev', { mode: 'number' })
      .default(sql`nextval('items_rev_seq')`)
      .notNull(),
    /** Looks of the last hours; writing one moves neither rev, so the post is not labelled or scored again. */
    commentCounts: jsonb('comment_counts').$type<CommentCount[]>().default([]).notNull(),
    search: tsvector('search').generatedAlwaysAs(
      sql`to_tsvector('simple'::regconfig, public.immutable_unaccent(coalesce(text, '') || ' ' || coalesce(author, '')))`,
    ),
  },
  (t) => [
    unique('items_workspace_id_id_key').on(t.workspaceId, t.id),
    uniqueIndex('items_native_key').on(t.workspaceId, t.channel, t.nativeId),
    index('items_rev_idx').on(t.workspaceId, t.rev),
    index('items_newest_idx').on(t.workspaceId, t.firstSeenAt.desc(), t.id.desc()),
    index('items_search_idx').using('gin', t.search),
    // The lead pipeline's time window (posted, else first read) over one workspace.
    index('items_posted_or_seen_idx').on(t.workspaceId, sql`coalesce(${t.postedAt}, ${t.firstSeenAt})`),
    tenantPolicy(t.workspaceId),
  ],
).enableRLS();

/** Which sources have read an item; only a linked source may report an edit of it. */
export const itemSources = pgTable(
  'item_sources',
  {
    workspaceId: uuid('workspace_id').notNull(),
    itemId: uuid('item_id').notNull(),
    sourceId: uuid('source_id').notNull(),
    firstSeenAt: timestamp('first_seen_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.itemId, t.sourceId] }),
    foreignKey({ columns: [t.workspaceId, t.itemId], foreignColumns: [items.workspaceId, items.id] }).onDelete('cascade'),
    foreignKey({ columns: [t.workspaceId, t.sourceId], foreignColumns: [sources.workspaceId, sources.id] }).onDelete('cascade'),
    index('item_sources_source_idx').on(t.sourceId),
    tenantPolicy(t.workspaceId),
  ],
).enableRLS();

/** Earlier texts of an edited item; `seen_at` is when the text was replaced. */
export const itemVersions = pgTable(
  'item_versions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id').notNull(),
    itemId: uuid('item_id').notNull(),
    text: text('text').notNull(),
    seenAt: timestamp('seen_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    foreignKey({ columns: [t.workspaceId, t.itemId], foreignColumns: [items.workspaceId, items.id] }).onDelete('cascade'),
    index('item_versions_item_idx').on(t.itemId, t.seenAt),
    tenantPolicy(t.workspaceId),
  ],
).enableRLS();

/**
 * One read of a source. Open while `finished_at` is null; at most one open run per source (partial
 * unique index), so a tick racing a run-now, or two hub processes, can never double-read.
 * `job_id` is the agent job of an `opencli` run (no FK: jobs are pruned on their own schedule).
 */
export const runs = pgTable(
  'runs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id').notNull(),
    sourceId: uuid('source_id').notNull(),
    startedAt: timestamp('started_at', { withTimezone: true }).defaultNow().notNull(),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    jobId: uuid('job_id'),
    fetched: integer('fetched').default(0).notNull(),
    new: integer('new').default(0).notNull(),
    updated: integer('updated').default(0).notNull(),
    errorCode: text('error_code'),
    errorMessage: text('error_message'),
    /** Codes since warnings had them; a plain string is a warning stored before, shown as an unknown one. */
    warnings: jsonb('warnings').$type<(RunWarning | string)[]>().default([]).notNull(),
  },
  (t) => [
    foreignKey({ columns: [t.workspaceId, t.sourceId], foreignColumns: [sources.workspaceId, sources.id] }).onDelete('cascade'),
    uniqueIndex('runs_one_open_per_source').on(t.sourceId).where(sql`${t.finishedAt} is null`),
    index('runs_source_started_idx').on(t.sourceId, t.startedAt.desc()),
    index('runs_job_idx').on(t.jobId).where(sql`${t.jobId} is not null`),
    tenantPolicy(t.workspaceId),
  ],
).enableRLS();

/** Topic labels of an item for its text revision `rev` (`items.text_rev`); an edit makes it pending again. */
export const itemTopics = pgTable(
  'item_topics',
  {
    itemId: uuid('item_id').primaryKey(),
    workspaceId: uuid('workspace_id').notNull(),
    topics: jsonb('topics').$type<string[]>().notNull(),
    rev: bigint('rev', { mode: 'number' }).notNull(),
    model: text('model').notNull(),
    /** The post matches the workspace's industry (lead screening reads it); null: classified without an industry. */
    industryMatch: boolean('industry_match'),
    /** The industry `industryMatch` answers for; another industry (or none) makes the flag stale. */
    industryId: uuid('industry_id'),
    classifiedAt: timestamp('classified_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    foreignKey({ columns: [t.workspaceId, t.itemId], foreignColumns: [items.workspaceId, items.id] }).onDelete('cascade'),
    // The match count and filter read only the matching posts of one workspace.
    index('item_topics_industry_match_idx').on(t.workspaceId, t.industryId).where(sql`${t.industryMatch} is true`),
    tenantPolicy(t.workspaceId),
  ],
).enableRLS();

/**
 * Failed attempts to label an item's text revision `rev` (`items.text_rev`: the model's reply did
 * not parse, the call failed or timed out). After a few the item stops being offered to the
 * classifier until it is edited, so one post the model cannot handle does not hold the queue.
 */
export const itemClassifyFailures = pgTable(
  'item_classify_failures',
  {
    itemId: uuid('item_id').primaryKey(),
    workspaceId: uuid('workspace_id').notNull(),
    rev: bigint('rev', { mode: 'number' }).notNull(),
    attempts: integer('attempts').notNull(),
    lastFailedAt: timestamp('last_failed_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    foreignKey({ columns: [t.workspaceId, t.itemId], foreignColumns: [items.workspaceId, items.id] }).onDelete('cascade'),
    tenantPolicy(t.workspaceId),
  ],
).enableRLS();

/**
 * Which hub row a row of the legacy SQLite collector became (`table_name`: the legacy table,
 * `legacy_id`: its key as text), so a repeated import updates instead of duplicating. No FK on
 * `new_id`: a mapped row deleted in the hub is created again by the next import.
 */
export const legacyIdMap = pgTable(
  'legacy_id_map',
  {
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => organizationRef.id, { onDelete: 'cascade' }),
    tableName: text('table_name').notNull(),
    legacyId: text('legacy_id').notNull(),
    newId: uuid('new_id').notNull(),
  },
  (t) => [primaryKey({ columns: [t.workspaceId, t.tableName, t.legacyId] }), tenantPolicy(t.workspaceId)],
).enableRLS();

/**
 * Pool revisions: one sequence for `pool_items.text_rev` and `pool_item_labels.rev`, always drawn
 * under the pool rev lock (`lockPoolRevs`), so a delivery cursor never passes an uncommitted rev.
 */
export const poolRevSeq = pgSequence('pool_rev_seq');

/**
 * One catalog read the pool collector performs once for every industry that lists it, keyed like a
 * source by `(channel, action, params)` (params canonical). Not a tenant table: the pool tables are
 * reached only inside a pool frame (`withPool`) and, from a workspace, through `lookup` functions.
 */
export const poolFeeds = pgTable(
  'pool_feeds',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    channel: text('channel').notNull(),
    action: text('action').notNull(),
    params: jsonb('params').$type<SourceParams>().notNull(),
    nextRunAt: timestamp('next_run_at', { withTimezone: true }).defaultNow().notNull(),
    failCount: integer('fail_count').default(0).notNull(),
    emptyCount: integer('empty_count').default(0).notNull(),
    lastRunAt: timestamp('last_run_at', { withTimezone: true }),
    lastFetched: integer('last_fetched'),
    lastErrorCode: text('last_error_code'),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('pool_feeds_read_key').on(t.channel, t.action, t.params),
    index('pool_feeds_due_idx').on(t.nextRunAt),
    poolPolicy(),
  ],
).enableRLS();

/**
 * One post a pool feed read, deduped by `(channel, native_id)`; only the pool collector writes it.
 * `text_rev` takes a new value on insert and on an edit of the text, so labels of an older text are
 * known stale.
 */
export const poolItems = pgTable(
  'pool_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    channel: text('channel').notNull(),
    nativeId: text('native_id').notNull(),
    url: text('url').notNull(),
    author: text('author'),
    text: text('text').notNull(),
    postedAt: timestamp('posted_at', { withTimezone: true }),
    raw: jsonb('raw'),
    firstSeenAt: timestamp('first_seen_at', { withTimezone: true }).defaultNow().notNull(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).defaultNow().notNull(),
    textRev: bigint('text_rev', { mode: 'number' })
      .default(sql`nextval('pool_rev_seq')`)
      .notNull(),
    /** As `items.comment_counts`: posts already delivered to a workspace are not delivered again, so their looks stay here. */
    commentCounts: jsonb('comment_counts').$type<CommentCount[]>().default([]).notNull(),
  },
  (t) => [
    uniqueIndex('pool_items_native_key').on(t.channel, t.nativeId),
    index('pool_items_newest_idx').on(t.firstSeenAt.desc()),
    poolPolicy(),
  ],
).enableRLS();

/** Which pool feeds have read a pool post; only a linked feed may report an edit of it. */
export const poolItemFeeds = pgTable(
  'pool_item_feeds',
  {
    poolItemId: uuid('pool_item_id')
      .notNull()
      .references(() => poolItems.id, { onDelete: 'cascade' }),
    feedId: uuid('feed_id')
      .notNull()
      .references(() => poolFeeds.id, { onDelete: 'cascade' }),
    firstSeenAt: timestamp('first_seen_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [primaryKey({ columns: [t.poolItemId, t.feedId] }), index('pool_item_feeds_feed_idx').on(t.feedId), poolPolicy()],
).enableRLS();

/**
 * Topic labels of a pool post for one industry, computed for the post's text revision `text_rev`.
 * `rev` (the delivery cursor's order) is set when the label is saved; a row with `rev` null only
 * counts failed attempts (`failures`) at `text_rev` and is never delivered. After the classifier's
 * max attempts the row is saved with no topics and `industry_match` null, so delivery is not held.
 */
export const poolItemLabels = pgTable(
  'pool_item_labels',
  {
    poolItemId: uuid('pool_item_id')
      .notNull()
      .references(() => poolItems.id, { onDelete: 'cascade' }),
    industryId: uuid('industry_id')
      .notNull()
      .references(() => industryRef.id, { onDelete: 'cascade' }),
    textRev: bigint('text_rev', { mode: 'number' }).notNull(),
    topics: jsonb('topics').$type<string[]>(),
    industryMatch: boolean('industry_match'),
    model: text('model'),
    failures: integer('failures').default(0).notNull(),
    rev: bigint('rev', { mode: 'number' }),
    classifiedAt: timestamp('classified_at', { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.poolItemId, t.industryId] }),
    index('pool_item_labels_industry_rev_idx').on(t.industryId, t.rev).where(sql`${t.rev} is not null`),
    unique('pool_item_labels_rev_key').on(t.rev),
    check('pool_item_labels_saved_check', sql`(${t.rev} is null) = (${t.topics} is null)`),
    poolPolicy(),
  ],
).enableRLS();

/**
 * A workspace's delivery from its industry's pool: `rev` is the highest pool label rev it has been
 * served past (never null). One row per workspace with an industry.
 */
export const poolSubscriptions = pgTable(
  'pool_subscriptions',
  {
    workspaceId: uuid('workspace_id')
      .primaryKey()
      .references(() => organizationRef.id, { onDelete: 'cascade' }),
    rev: bigint('rev', { mode: 'number' }).notNull(),
    nextRunAt: timestamp('next_run_at', { withTimezone: true }).defaultNow().notNull(),
    lastDeliveredAt: timestamp('last_delivered_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    index('pool_subscriptions_due_idx').on(t.nextRunAt),
    tenantPolicy(t.workspaceId),
  ],
).enableRLS();

/**
 * A catalog read the workspace is not served. `params` canonical as the catalog stores them (a Facebook
 * group key lower-cased). Only the operator adds or lifts one.
 */
export const poolFeedOptouts = pgTable(
  'pool_feed_optouts',
  {
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => organizationRef.id, { onDelete: 'cascade' }),
    channel: text('channel').notNull(),
    action: text('action').notNull(),
    params: jsonb('params').$type<SourceParams>().notNull(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.workspaceId, t.channel, t.action, t.params] }), tenantPolicy(t.workspaceId)],
).enableRLS();

/** Which pool feeds served a workspace item; the pool may report an edit only of an item it served. */
export const itemPoolFeeds = pgTable(
  'item_pool_feeds',
  {
    workspaceId: uuid('workspace_id').notNull(),
    itemId: uuid('item_id').notNull(),
    poolFeedId: uuid('pool_feed_id')
      .notNull()
      .references(() => poolFeeds.id, { onDelete: 'cascade' }),
    firstSeenAt: timestamp('first_seen_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.itemId, t.poolFeedId] }),
    foreignKey({ columns: [t.workspaceId, t.itemId], foreignColumns: [items.workspaceId, items.id] }).onDelete('cascade'),
    index('item_pool_feeds_workspace_idx').on(t.workspaceId),
    tenantPolicy(t.workspaceId),
  ],
).enableRLS();

/**
 * One pool classify call, append-only (a custom migration revokes UPDATE/DELETE/TRUNCATE): the
 * columns of `llm_calls` with the industry labelled instead of a workspace. No FK on `industry_id`:
 * the row outlives the industry.
 */
export const poolLlmCalls = pgTable(
  'pool_llm_calls',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** Null for a call about no single industry: which industries a discovered group fits. */
    industryId: uuid('industry_id'),
    task: text('task').notNull(),
    providerId: uuid('provider_id'),
    model: text('model').notNull(),
    promptVersion: text('prompt_version').notNull(),
    inputSha256: text('input_sha256').notNull(),
    output: text('output'),
    inputTokens: integer('input_tokens'),
    outputTokens: integer('output_tokens'),
    latencyMs: integer('latency_ms').notNull(),
    ok: boolean('ok').notNull(),
    errorCode: text('error_code'),
    createdAt: createdAt(),
  },
  (t) => [
    index('pool_llm_calls_created_idx').on(t.createdAt),
    check('pool_llm_calls_output_length_check', sql`char_length(${t.output}) <= 4000`),
    poolPolicy(),
  ],
).enableRLS();

/**
 * A public Facebook group the hub may read for an industry catalog: found by a web search for an
 * industry (`search`) or seen in an account feed (`feed`, only the group key crosses over). One row
 * per group key; no post text is kept. `state` is the probe's outcome; `next_probe_at` null: not
 * probed again.
 */
export const groupCandidates = pgTable(
  'group_candidates',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    channel: text('channel').notNull(),
    /** The lower-cased vanity slug or numeric id, as found. */
    groupKey: text('group_key').notNull(),
    title: text('title'),
    foundBy: text('found_by').$type<'search' | 'feed'>().notNull(),
    foundIndustryId: uuid('found_industry_id').references(() => industryRef.id, { onDelete: 'set null' }),
    state: text('state').$type<GroupCandidateState>().default('new').notNull(),
    probeCount: integer('probe_count').default(0).notNull(),
    lastProbedAt: timestamp('last_probed_at', { withTimezone: true }),
    nextProbeAt: timestamp('next_probe_at', { withTimezone: true }).defaultNow(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('group_candidates_key').on(t.channel, t.groupKey),
    index('group_candidates_due_idx').on(t.nextProbeAt),
    check('group_candidates_found_by_check', sql`${t.foundBy} in ('search', 'feed')`),
    check(
      'group_candidates_state_check',
      sql`${t.state} in ('new', 'probed', 'unreadable', 'name_filtered', 'too_few_posts', 'duplicate')`,
    ),
    poolPolicy(),
  ],
).enableRLS();

export type GroupCandidateState = 'new' | 'probed' | 'unreadable' | 'name_filtered' | 'too_few_posts' | 'duplicate';
export type GroupScoreKind = 'probe' | 'review';
export type GroupVerdict = 'admitted' | 'rejected' | 'kept' | 'retired' | 'over_capacity';

/** Every scoring of a candidate for an industry, append-only: a probe's verdict or a weekly review's. */
export const groupCandidateScores = pgTable(
  'group_candidate_scores',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    candidateId: uuid('candidate_id')
      .notNull()
      .references(() => groupCandidates.id, { onDelete: 'cascade' }),
    industryId: uuid('industry_id')
      .notNull()
      .references(() => industryRef.id, { onDelete: 'cascade' }),
    kind: text('kind').$type<GroupScoreKind>().notNull(),
    sampleSize: integer('sample_size').notNull(),
    buyerPosts: integer('buyer_posts').notNull(),
    /** Review only: posts first seen through the group's feed in the window. */
    newPosts: integer('new_posts'),
    /** Review only: leads workspaces of the industry got from the group in the window. */
    leads: integer('leads'),
    verdict: text('verdict').$type<GroupVerdict>().notNull(),
    reason: text('reason').notNull(),
    promptVersion: text('prompt_version'),
    model: text('model'),
    scoredAt: timestamp('scored_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index('group_candidate_scores_pair_idx').on(t.candidateId, t.industryId, t.scoredAt.desc()),
    index('group_candidate_scores_scored_idx').on(t.scoredAt),
    check('group_candidate_scores_kind_check', sql`${t.kind} in ('probe', 'review')`),
    check('group_candidate_scores_verdict_check', sql`${t.verdict} in ('admitted', 'rejected', 'kept', 'retired', 'over_capacity')`),
    check('group_candidate_scores_sample_check', sql`${t.buyerPosts} between 0 and ${t.sampleSize}`),
    poolPolicy(),
  ],
).enableRLS();

/** Every web search query sent: the search budget ledger, and what stops a query repeating within 30 days. */
export const groupSearches = pgTable(
  'group_searches',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    industryId: uuid('industry_id')
      .notNull()
      .references(() => industryRef.id, { onDelete: 'cascade' }),
    query: text('query').notNull(),
    engine: text('engine').notNull(),
    resultCount: integer('result_count').default(0).notNull(),
    ok: boolean('ok').notNull(),
    errorCode: text('error_code'),
    searchedAt: timestamp('searched_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index('group_searches_searched_idx').on(t.searchedAt), index('group_searches_query_idx').on(t.industryId, t.query), poolPolicy()],
).enableRLS();

/** Per industry: when discovery last searched for it, and whether an operator asked for a run now. */
export const groupDiscoveryIndustries = pgTable(
  'group_discovery_industries',
  {
    industryId: uuid('industry_id')
      .primaryKey()
      .references(() => industryRef.id, { onDelete: 'cascade' }),
    lastSearchedAt: timestamp('last_searched_at', { withTimezone: true }),
    requestedAt: timestamp('requested_at', { withTimezone: true }),
  },
  () => [poolPolicy()],
).enableRLS();

/**
 * YouTube searches the hub made each day, on the day of Google's quota (Pacific time): a search
 * read takes one before it calls the API, and none is taken past the daily ceiling, across
 * restarts and every process. A pool table: reached only inside a pool frame.
 */
export const youtubeSearchDays = pgTable(
  'youtube_search_days',
  {
    day: date('day').primaryKey(),
    searches: integer('searches').default(0).notNull(),
  },
  () => [poolPolicy()],
).enableRLS();
