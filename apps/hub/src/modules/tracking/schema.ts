import { sql } from 'drizzle-orm';
import { check, foreignKey, index, pgTable, smallint, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import { tenantPolicy } from '../../platform/db/tenant-policy.ts';
import { socialAccounts } from '../accounts/system.ts';
import { postedComments } from '../outreach/system.ts';

/**
 * Foreign-key targets only: the leads and identity modules own these tables. Not exported, so
 * drizzle-kit sees their real definitions only.
 */
const leadRef = pgTable('leads', { workspaceId: uuid('workspace_id').notNull(), id: uuid('id').primaryKey() });
const memberRef = pgTable('member', { id: uuid('id').primaryKey() });

const REPLY_PLATFORM_SQL = sql.raw(`'facebook', 'threads'`);

/**
 * The reply checks of one posted comment. `step`: checks done so far (a late check counts every
 * one it covers); `next_check_at`: when the next one is due, null once the watch stopped (and
 * then `stopped_reason` says why); `job_id`: the check running now. `missing_seen`: checks in a
 * row that did not find the comment; `failures`: checks in a row that failed.
 */
export const replyWatches = pgTable(
  'reply_watches',
  {
    postedCommentId: uuid('posted_comment_id')
      .primaryKey()
      .references(() => postedComments.id, { onDelete: 'cascade' }),
    workspaceId: uuid('workspace_id').notNull(),
    leadId: uuid('lead_id').notNull(),
    accountId: uuid('account_id').references(() => socialAccounts.id, { onDelete: 'set null' }),
    platform: text('platform').notNull(),
    step: smallint('step').default(0).notNull(),
    nextCheckAt: timestamp('next_check_at', { withTimezone: true }),
    jobId: uuid('job_id'),
    missingSeen: smallint('missing_seen').default(0).notNull(),
    failures: smallint('failures').default(0).notNull(),
    stoppedReason: text('stopped_reason'),
    commentDeletedAt: timestamp('comment_deleted_at', { withTimezone: true }),
    lastCheckedAt: timestamp('last_checked_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    foreignKey({ columns: [t.workspaceId, t.leadId], foreignColumns: [leadRef.workspaceId, leadRef.id] }).onDelete('cascade'),
    check('reply_watches_platform_check', sql`${t.platform} in (${REPLY_PLATFORM_SQL})`),
    check('reply_watches_step_check', sql`${t.step} between 0 and 4`),
    check(
      'reply_watches_stopped_reason_check',
      sql`${t.stoppedReason} in ('done', 'comment_deleted', 'post_missing', 'account_gone', 'failed')`,
    ),
    check('reply_watches_stopped_check', sql`(${t.nextCheckAt} is null) = (${t.stoppedReason} is not null)`),
    // Due checks only: a stopped watch or one with a check running never fills the due query.
    index('reply_watches_due_idx')
      .on(t.workspaceId, t.nextCheckAt)
      .where(sql`${t.nextCheckAt} is not null and ${t.jobId} is null`),
    index('reply_watches_job_idx').on(t.jobId).where(sql`${t.jobId} is not null`),
    tenantPolicy(t.workspaceId),
  ],
).enableRLS();

/**
 * Replies found under the workspace's posted comments, one row per reply (`dedupe_key`: the
 * platform's id of the reply, or a hash of its author and text), so a check that runs again adds
 * nothing. "Seen" is per workspace: `seen_by` is the member who marked it first.
 */
export const commentReplies = pgTable(
  'comment_replies',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id').notNull(),
    postedCommentId: uuid('posted_comment_id')
      .notNull()
      .references(() => postedComments.id, { onDelete: 'cascade' }),
    leadId: uuid('lead_id').notNull(),
    accountId: uuid('account_id').references(() => socialAccounts.id, { onDelete: 'set null' }),
    platform: text('platform').notNull(),
    nativeId: text('native_id'),
    dedupeKey: text('dedupe_key').notNull(),
    author: text('author').notNull(),
    authorUrl: text('author_url'),
    text: text('text').notNull(),
    url: text('url'),
    publishedAt: timestamp('published_at', { withTimezone: true }),
    firstSeenAt: timestamp('first_seen_at', { withTimezone: true }).defaultNow().notNull(),
    seenAt: timestamp('seen_at', { withTimezone: true }),
    seenBy: uuid('seen_by').references(() => memberRef.id, { onDelete: 'set null' }),
  },
  (t) => [
    foreignKey({ columns: [t.workspaceId, t.leadId], foreignColumns: [leadRef.workspaceId, leadRef.id] }).onDelete('cascade'),
    unique('comment_replies_dedupe_key').on(t.workspaceId, t.postedCommentId, t.dedupeKey),
    check('comment_replies_platform_check', sql`${t.platform} in (${REPLY_PLATFORM_SQL})`),
    index('comment_replies_list_idx').on(t.workspaceId, t.firstSeenAt.desc(), t.id.desc()),
    index('comment_replies_unseen_idx')
      .on(t.workspaceId, t.firstSeenAt.desc())
      .where(sql`${t.seenAt} is null`),
    tenantPolicy(t.workspaceId),
  ],
).enableRLS();

/**
 * A new reply to tell a member about in their linked chat, one row per reply and chat app. The
 * workspace's running bot sends it (`retry_at`: put off after a failure; `failed_at`: given up).
 */
export const replyNotifications = pgTable(
  'reply_notifications',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id').notNull(),
    replyId: uuid('reply_id')
      .notNull()
      .references(() => commentReplies.id, { onDelete: 'cascade' }),
    memberId: uuid('member_id')
      .notNull()
      .references(() => memberRef.id, { onDelete: 'cascade' }),
    channel: text('channel').notNull(),
    attempts: smallint('attempts').default(0).notNull(),
    retryAt: timestamp('retry_at', { withTimezone: true }),
    sentAt: timestamp('sent_at', { withTimezone: true }),
    failedAt: timestamp('failed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    unique('reply_notifications_reply_channel_key').on(t.replyId, t.channel),
    check('reply_notifications_channel_check', sql`${t.channel} in ('telegram', 'discord', 'zalo')`),
    index('reply_notifications_open_idx')
      .on(t.workspaceId, t.channel, t.createdAt)
      .where(sql`${t.sentAt} is null and ${t.failedAt} is null`),
    index('reply_notifications_sent_idx')
      .on(t.workspaceId, t.channel, t.memberId, t.sentAt)
      .where(sql`${t.sentAt} is not null`),
    tenantPolicy(t.workspaceId),
  ],
).enableRLS();
