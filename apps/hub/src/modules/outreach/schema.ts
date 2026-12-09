import { sql } from 'drizzle-orm';
import { boolean, check, foreignKey, index, integer, pgTable, primaryKey, real, smallint, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { organizationRef } from '../../platform/db/organization-ref.ts';
import { tenantPolicy } from '../../platform/db/tenant-policy.ts';
import { socialAccounts } from '../accounts/system.ts';

/**
 * Foreign-key target only: the leads module owns `leads`, and its schema imports this module's
 * neighbours, not the other way round. Not exported, so drizzle-kit sees the leads definition only.
 */
const leadRef = pgTable('leads', { workspaceId: uuid('workspace_id').notNull(), id: uuid('id').primaryKey() });

/**
 * How the workspace posts; no row: the defaults (08–22, auto-post off). Auto-post needs the ToS
 * risk accepted first: who accepted (a member id, kept as history) and when.
 */
export const outreachSettings = pgTable(
  'outreach_settings',
  {
    workspaceId: uuid('workspace_id')
      .primaryKey()
      .references(() => organizationRef.id, { onDelete: 'cascade' }),
    activeHoursStart: smallint('active_hours_start').notNull(),
    activeHoursEnd: smallint('active_hours_end').notNull(),
    autoPostEnabled: boolean('auto_post_enabled').default(false).notNull(),
    autoPostThreshold: real('auto_post_threshold').notNull(),
    tosAcceptedBy: uuid('tos_accepted_by'),
    tosAcceptedAt: timestamp('tos_accepted_at', { withTimezone: true }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    check(
      'outreach_settings_hours_check',
      sql`${t.activeHoursStart} between 0 and 23 and ${t.activeHoursEnd} between 0 and 23 and ${t.activeHoursStart} <> ${t.activeHoursEnd}`,
    ),
    check('outreach_settings_threshold_check', sql`${t.autoPostThreshold} between 0 and 1`),
    check('outreach_settings_tos_check', sql`(${t.tosAcceptedBy} is null) = (${t.tosAcceptedAt} is null)`),
    check('outreach_settings_auto_post_check', sql`not ${t.autoPostEnabled} or ${t.tosAcceptedAt} is not null`),
    tenantPolicy(t.workspaceId),
  ],
).enableRLS();

/** The account auto-post uses for each platform (at most one). */
export const outreachAutoAccounts = pgTable(
  'outreach_auto_accounts',
  {
    workspaceId: uuid('workspace_id').notNull(),
    platform: text('platform').notNull(),
    accountId: uuid('account_id').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.workspaceId, t.platform] }),
    foreignKey({ columns: [t.workspaceId, t.accountId], foreignColumns: [socialAccounts.workspaceId, socialAccounts.id] }).onDelete('cascade'),
    uniqueIndex('outreach_auto_accounts_account_key').on(t.accountId),
    tenantPolicy(t.workspaceId),
  ],
).enableRLS();

/**
 * Write budget settings of one account; no row: the platform defaults (`DEFAULT_WRITE_LIMITS`) with
 * ramp-up on. The four limits are all set (custom limits) or all null (the platform defaults);
 * `ramp_up` false lets the account post at its full limits from the start.
 */
export const writeLimits = pgTable(
  'write_limits',
  {
    accountId: uuid('account_id').primaryKey(),
    workspaceId: uuid('workspace_id').notNull(),
    perHour: integer('per_hour'),
    perDay: integer('per_day'),
    minGapMinutes: integer('min_gap_minutes'),
    jitterMinutes: integer('jitter_minutes'),
    rampUp: boolean('ramp_up').default(true).notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    foreignKey({ columns: [t.workspaceId, t.accountId], foreignColumns: [socialAccounts.workspaceId, socialAccounts.id] }).onDelete('cascade'),
    check(
      'write_limits_bounds_check',
      sql`(${t.perHour} is null and ${t.perDay} is null and ${t.minGapMinutes} is null and ${t.jitterMinutes} is null)
          or (${t.perHour} is not null and ${t.perDay} is not null and ${t.minGapMinutes} is not null and ${t.jitterMinutes} is not null
              and ${t.perHour} between 1 and 50 and ${t.perDay} between 1 and 200 and ${t.minGapMinutes} between 1 and 1440 and ${t.jitterMinutes} between 0 and 720)`,
    ),
    tenantPolicy(t.workspaceId),
  ],
).enableRLS();

/**
 * One posting attempt's slot in its account's write budget: `held` while the `write.comment` job
 * may still post (an unknown outcome keeps it held), `used` once it posted, `released` when it
 * ended without posting. `extra`: it posted, but another attempt on the same post already holds
 * the post's one live slot (two comments on the page); it counts like `used`. `account_id` has no
 * foreign key: a deleted account's slots stay counted against the month. `group_key` (Facebook
 * group, subreddit) and `author_key` feed the per-group and per-author limits; `text` the
 * similarity check.
 */
export const budgetReservations = pgTable(
  'budget_reservations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id').notNull(),
    accountId: uuid('account_id').notNull(),
    leadId: uuid('lead_id').notNull(),
    jobId: uuid('job_id').notNull(),
    itemId: uuid('item_id').notNull(),
    attempt: integer('attempt').notNull(),
    /** The member who approved this attempt; null: auto-post. Kept as history, no key to `member`. */
    approvedBy: uuid('approved_by'),
    groupKey: text('group_key'),
    authorKey: text('author_key'),
    postUrl: text('post_url').notNull(),
    text: text('text').notNull(),
    slotAt: timestamp('slot_at', { withTimezone: true }).notNull(),
    state: text('state').default('held').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    releasedAt: timestamp('released_at', { withTimezone: true }),
  },
  (t) => [
    foreignKey({ columns: [t.workspaceId, t.leadId], foreignColumns: [leadRef.workspaceId, leadRef.id] }).onDelete('cascade'),
    unique('budget_reservations_job_key').on(t.jobId),
    check('budget_reservations_state_check', sql`${t.state} in ('held', 'used', 'released', 'extra')`),
    check('budget_reservations_released_check', sql`(${t.state} = 'released') = (${t.releasedAt} is not null)`),
    // A post gets at most one live attempt; a comment found beyond it is `extra`, outside this index.
    uniqueIndex('budget_reservations_one_live_per_item')
      .on(t.workspaceId, t.itemId)
      .where(sql`${t.state} in ('held', 'used')`),
    index('budget_reservations_account_slot_idx').on(t.accountId, t.slotAt).where(sql`${t.state} in ('held', 'used', 'extra')`),
    index('budget_reservations_workspace_slot_idx').on(t.workspaceId, t.slotAt),
    index('budget_reservations_lead_idx').on(t.leadId),
    // The anti-spam checks: the same post by URL, the same author within the cooldown.
    index('budget_reservations_post_url_idx').on(t.workspaceId, t.postUrl),
    index('budget_reservations_author_idx').on(t.workspaceId, t.authorKey, t.createdAt),
    tenantPolicy(t.workspaceId),
  ],
).enableRLS();

/**
 * Comments known to be on the page: one per lead and one per post. `verified_at`: a check found it.
 * `manual`: a member posted it themselves and said so; it has no job, no account and no URL, and
 * only feeds the anti-spam checks of later posts.
 */
export const postedComments = pgTable(
  'posted_comments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id').notNull(),
    leadId: uuid('lead_id').notNull(),
    itemId: uuid('item_id').notNull(),
    jobId: uuid('job_id'),
    accountId: uuid('account_id'),
    authorKey: text('author_key'),
    commentUrl: text('comment_url'),
    manual: boolean('manual').default(false).notNull(),
    /** The approved text; for a post the account had already commented on, the text it would have posted. */
    text: text('text'),
    postedAt: timestamp('posted_at', { withTimezone: true }).defaultNow().notNull(),
    verifiedAt: timestamp('verified_at', { withTimezone: true }),
  },
  (t) => [
    foreignKey({ columns: [t.workspaceId, t.leadId], foreignColumns: [leadRef.workspaceId, leadRef.id] }).onDelete('cascade'),
    unique('posted_comments_lead_key').on(t.leadId),
    unique('posted_comments_item_key').on(t.workspaceId, t.itemId),
    index('posted_comments_job_idx').on(t.jobId),
    // An agent's comment comes from its write job; one posted by hand has none.
    check('posted_comments_manual_check', sql`${t.manual} = (${t.jobId} is null)`),
    tenantPolicy(t.workspaceId),
  ],
).enableRLS();

/**
 * Leads auto-post tried and must not try again at this `lead_version` (the anti-spam check refused
 * them). A member's edit bumps the version, which makes the lead a candidate again.
 */
export const autoPostSkips = pgTable(
  'auto_post_skips',
  {
    leadId: uuid('lead_id').primaryKey(),
    workspaceId: uuid('workspace_id').notNull(),
    leadVersion: integer('lead_version').notNull(),
    reason: text('reason').notNull(),
    at: timestamp('at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    foreignKey({ columns: [t.workspaceId, t.leadId], foreignColumns: [leadRef.workspaceId, leadRef.id] }).onDelete('cascade'),
    tenantPolicy(t.workspaceId),
  ],
).enableRLS();
