import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgPolicy,
  pgTable,
  primaryKey,
  real,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import type { IndustryStatus, LeadEventKind, LeadStatus, ScoreBreakdown, ScoreCriteria, ServiceProfile, SkipKind } from '@gomfeed/contracts';
import { organizationRef } from '../../platform/db/organization-ref.ts';
import { currentWorkspaceId, hubApp, tenantPolicy } from '../../platform/db/tenant-policy.ts';
import { items, sources } from '../collect/system.ts';

/**
 * Foreign-key target only: better-auth's `member` table belongs to the identity module, which this
 * schema must not import. Not exported, so drizzle-kit sees the identity definition only.
 */
const memberRef = pgTable('member', { id: uuid('id').primaryKey() });

const LEAD_STATUS_SQL = sql.raw(
  `'detected', 'drafted', 'pending_approval', 'approved', 'dispatched', 'posted', 'verified', 'skipped', 'failed', 'unknown', 'stale'`,
);

/**
 * The industries catalog, shared by every workspace and empty until the suggester writes to it. A
 * workspace sees the approved industries, those it created, and a retired one it still uses; it may
 * add one (approved on creation, `reviewed_by = 'auto'`) but never change one. A system admin
 * updates or retires industries through `withSystem`.
 */
export const industries = pgTable(
  'industries',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    nameVi: text('name_vi').notNull(),
    nameEn: text('name_en').notNull(),
    leadDefinition: text('lead_definition').notNull(),
    scoreCriteria: jsonb('score_criteria').$type<ScoreCriteria>().notNull(),
    defaultKeywords: text('default_keywords').array().notNull(),
    defaultExcludeKeywords: text('default_exclude_keywords').array().notNull().default(sql`'{}'::text[]`),
    defaultServiceProfile: jsonb('default_service_profile').$type<ServiceProfile>().notNull(),
    status: text('status').$type<IndustryStatus>().default('pending').notNull(),
    /** The workspace whose suggestion created it; null once that workspace is deleted. */
    createdByWorkspaceId: uuid('created_by_workspace_id').references(() => organizationRef.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
    reviewedBy: text('reviewed_by'),
    /**
     * Set by the operator: the industry is kept warm before any workspace picks it. Group discovery
     * searches it and the pool reads and labels its catalog as for an industry in use.
     */
    priority: boolean('priority').default(false).notNull(),
  },
  (t) => [
    check('industries_status_check', sql`${t.status} in ('pending', 'approved', 'rejected', 'retired')`),
    index('industries_created_by_idx').on(t.createdByWorkspaceId),
    pgPolicy('industries_visible', {
      as: 'permissive',
      for: 'select',
      to: hubApp,
      using: sql`${t.status} = 'approved' or ${t.createdByWorkspaceId} = ${currentWorkspaceId} or (${t.status} = 'retired' and ${t.id} in (select ls.industry_id from lead_settings ls where ls.workspace_id = ${currentWorkspaceId}))`,
    }),
    pgPolicy('industries_propose', {
      as: 'permissive',
      for: 'insert',
      to: hubApp,
      withCheck: sql`${t.status} = 'approved' and ${t.reviewedBy} = 'auto' and ${t.createdByWorkspaceId} = ${currentWorkspaceId} and not ${t.priority}`,
    }),
  ],
).enableRLS();

/** What the lead pipeline looks for and how it drafts; no row: the defaults (`DEFAULT_LEAD_SETTINGS`). */
export const leadSettings = pgTable(
  'lead_settings',
  {
    workspaceId: uuid('workspace_id')
      .primaryKey()
      .references(() => organizationRef.id, { onDelete: 'cascade' }),
    /** null: no industry yet, the pipeline screens nothing. */
    industryId: uuid('industry_id').references(() => industries.id),
    keywords: text('keywords').array().notNull(),
    /** An item containing one of these is never screened. */
    excludeKeywords: text('exclude_keywords').array().notNull().default(sql`'{}'::text[]`),
    minScore: real('min_score').notNull(),
    staleAfterHours: integer('stale_after_hours').notNull(),
    serviceProfile: jsonb('service_profile').$type<ServiceProfile>().notNull(),
    /** The website or fanpage the workspace's industry was suggested from, as the hub checked it. */
    siteUrl: text('site_url'),
    /** The language the model writes lead reasons in: `vi` or `en`. */
    language: text('language').notNull().default('vi'),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    check('lead_settings_min_score_check', sql`${t.minScore} between 0 and 1`),
    check('lead_settings_stale_after_hours_check', sql`${t.staleAfterHours} between 1 and 720`),
    check('lead_settings_language_check', sql`${t.language} in ('vi', 'en')`),
    tenantPolicy(t.workspaceId),
  ],
).enableRLS();

/** Leads of items read by `source_id` go to `member_id` instead of the shared pool. */
export const leadAssignmentRules = pgTable(
  'lead_assignment_rules',
  {
    workspaceId: uuid('workspace_id').notNull(),
    sourceId: uuid('source_id').notNull(),
    memberId: uuid('member_id')
      .notNull()
      .references(() => memberRef.id, { onDelete: 'cascade' }),
  },
  (t) => [
    primaryKey({ columns: [t.workspaceId, t.sourceId] }),
    foreignKey({ columns: [t.workspaceId, t.sourceId], foreignColumns: [sources.workspaceId, sources.id] }).onDelete('cascade'),
    index('lead_assignment_rules_member_idx').on(t.memberId),
    tenantPolicy(t.workspaceId),
  ],
).enableRLS();

/**
 * The lead check of an item's text revision `text_rev` (`items.text_rev`): `verdict` once the model
 * answered, `failures` counts failed attempts at that revision (an edit starts again).
 */
export const leadScreenings = pgTable(
  'lead_screenings',
  {
    workspaceId: uuid('workspace_id').notNull(),
    itemId: uuid('item_id').notNull(),
    textRev: bigint('text_rev', { mode: 'number' }).notNull(),
    verdict: boolean('verdict'),
    reason: text('reason'),
    promptVersion: text('prompt_version'),
    failures: integer('failures').default(0).notNull(),
    lastErrorCode: text('last_error_code'),
    lastError: text('last_error'),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.workspaceId, t.itemId] }),
    foreignKey({ columns: [t.workspaceId, t.itemId], foreignColumns: [items.workspaceId, items.id] }).onDelete('cascade'),
    tenantPolicy(t.workspaceId),
  ],
).enableRLS();

/**
 * At most one lead per post and workspace (items are already one row per `(channel, native_id)`,
 * whichever sources read them). Every change bumps `version`; writers compare and set on it.
 * `author_key` = `channel:lower(author)`, for the "contacted in the last 7 days" flag.
 * The score/draft steps record their own failures (`*_failures`, `last_error*`) without moving the status.
 */
export const leads = pgTable(
  'leads',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id').notNull(),
    itemId: uuid('item_id').notNull(),
    version: integer('version').default(1).notNull(),
    status: text('status').$type<LeadStatus>().notNull(),
    score: real('score'),
    scoreBreakdown: jsonb('score_breakdown').$type<ScoreBreakdown>(),
    scoreReason: text('score_reason'),
    scorePromptVersion: text('score_prompt_version'),
    scoreModel: text('score_model'),
    scoreFailures: integer('score_failures').default(0).notNull(),
    authorKey: text('author_key'),
    authorRecentlyContacted: boolean('author_recently_contacted').default(false).notNull(),
    assigneeMemberId: uuid('assignee_member_id').references(() => memberRef.id, { onDelete: 'set null' }),
    claimedAt: timestamp('claimed_at', { withTimezone: true }),
    draftText: text('draft_text'),
    draftModel: text('draft_model'),
    draftPromptVersion: text('draft_prompt_version'),
    draftedAt: timestamp('drafted_at', { withTimezone: true }),
    /** The member who last changed the draft text, and when; null while it is the model's text. */
    draftEditedBy: uuid('draft_edited_by'),
    draftEditedAt: timestamp('draft_edited_at', { withTimezone: true }),
    /** An assistant wrote the draft text as it is and no person has looked at it since: never auto-posted. */
    draftNeedsReview: boolean('draft_needs_review').default(false).notNull(),
    draftFailures: integer('draft_failures').default(0).notNull(),
    lastErrorCode: text('last_error_code'),
    lastError: text('last_error'),
    /**
     * Set on approval: the account to post with, who approved and when. The account key is
     * `(workspace_id, approved_account_id)` with `ON DELETE SET NULL (approved_account_id)`, added
     * by a custom migration (drizzle-kit cannot express the column list). Member ids here and in
     * `draft_edited_by` are history, like `lead_events.actor_member_id`: no key to `member`.
     */
    approvedAccountId: uuid('approved_account_id'),
    approvedBy: uuid('approved_by'),
    approvedAt: timestamp('approved_at', { withTimezone: true }),
    /** Posting attempts so far (0: never approved) and the `write.comment` job of the latest one. */
    postAttempt: integer('post_attempt').default(0).notNull(),
    postJobId: uuid('post_job_id'),
    /** Set when a member posted the comment themselves and marked the lead posted: who (history, no key) and when. */
    manualPostedBy: uuid('manual_posted_by'),
    manualPostedAt: timestamp('manual_posted_at', { withTimezone: true }),
    /** Why a skipped lead was skipped, when the member said: `not_a_lead`, and their free reason. */
    skipKind: text('skip_kind').$type<SkipKind>(),
    skipReason: text('skip_reason'),
    detectedAt: timestamp('detected_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    unique('leads_workspace_id_id_key').on(t.workspaceId, t.id),
    unique('leads_one_per_item').on(t.workspaceId, t.itemId),
    foreignKey({ columns: [t.workspaceId, t.itemId], foreignColumns: [items.workspaceId, items.id] }).onDelete('cascade'),
    index('leads_status_idx').on(t.workspaceId, t.status),
    index('leads_author_idx').on(t.workspaceId, t.authorKey, t.detectedAt),
    index('leads_assignee_idx').on(t.assigneeMemberId),
    check('leads_status_check', sql`${t.status} in (${LEAD_STATUS_SQL})`),
    check('leads_score_check', sql`${t.score} is null or ${t.score} between 0 and 1`),
    check('leads_claim_check', sql`${t.claimedAt} is null or ${t.assigneeMemberId} is not null`),
    // `approved_by` null with `approved_at` set: approved by auto-post.
    check('leads_approval_check', sql`${t.approvedBy} is null or ${t.approvedAt} is not null`),
    check('leads_draft_edit_check', sql`(${t.draftEditedBy} is null) = (${t.draftEditedAt} is null)`),
    check('leads_skip_kind_check', sql`${t.skipKind} is null or ${t.skipKind} in ('not_a_lead')`),
    check('leads_manual_post_check', sql`(${t.manualPostedBy} is null) = (${t.manualPostedAt} is null)`),
    // An approved lead is posted with its account: deleting the account takes the approval back
    // first, so the foreign key's SET NULL never leaves an approved lead without one.
    check('leads_approved_account_check', sql`${t.status} <> 'approved' or ${t.approvedAccountId} is not null`),
    index('leads_approved_account_idx').on(t.approvedAccountId),
    index('leads_post_job_idx').on(t.postJobId),
    tenantPolicy(t.workspaceId),
  ],
).enableRLS();

/** History of a lead, append-only (a custom migration revokes UPDATE/DELETE/TRUNCATE). `actor_member_id` null: the hub. */
export const leadEvents = pgTable(
  'lead_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id').notNull(),
    leadId: uuid('lead_id').notNull(),
    kind: text('kind').$type<LeadEventKind>().notNull(),
    fromStatus: text('from_status').$type<LeadStatus>(),
    toStatus: text('to_status').$type<LeadStatus>().notNull(),
    actorMemberId: uuid('actor_member_id'),
    at: timestamp('at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    foreignKey({ columns: [t.workspaceId, t.leadId], foreignColumns: [leads.workspaceId, leads.id] }).onDelete('cascade'),
    index('lead_events_lead_idx').on(t.leadId, t.at),
    check(
      'lead_events_kind_check',
      sql`${t.kind} in ('detected', 'scored', 'drafted', 'claimed', 'released', 'assigned', 'stale', 'draft_edited', 'approved', 'skipped', 'approval_revoked', 'dispatch_cancelled', 'dispatched', 'posted', 'verified', 'post_failed', 'post_unknown', 'unknown_resolved', 'posted_manually')`,
    ),
    tenantPolicy(t.workspaceId),
  ],
).enableRLS();
