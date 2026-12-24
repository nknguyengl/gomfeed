import { sql } from 'drizzle-orm';
import { check, date, foreignKey, index, integer, pgTable, primaryKey, smallint, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { organizationRef } from '../../platform/db/organization-ref.ts';
import { tenantPolicy } from '../../platform/db/tenant-policy.ts';

/**
 * Foreign-key target only: better-auth's `member` table belongs to the identity module, which this
 * schema must not import. Not exported, so drizzle-kit sees the identity definition only.
 */
const memberRef = pgTable('member', { id: uuid('id').primaryKey() });

/**
 * A social media login the workspace uses, and where it is logged in: one profile of one agent.
 * The assignment `(workspace_id, agent_id, profile)` references `agent_profiles`; that composite
 * key with `ON DELETE SET NULL (agent_id, profile)` is added by a custom migration, since
 * drizzle-kit can neither express it nor see the agents schema from here.
 */
export const socialAccounts = pgTable(
  'social_accounts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => organizationRef.id, { onDelete: 'cascade' }),
    platform: text('platform').notNull(),
    handle: text('handle').notNull(),
    label: text('label'),
    agentId: uuid('agent_id'),
    profile: text('profile'),
    /** Reads per day (workspace time zone) the collector may run with this account. */
    dailyRunCap: integer('daily_run_cap').default(30).notNull(),
    /**
     * Local hours `[start, end)` in the workspace time zone when the collector may read; start > end
     * wraps past midnight (22 → 6). Both null: any hour.
     */
    activeHoursStart: smallint('active_hours_start'),
    activeHoursEnd: smallint('active_hours_end'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    unique('social_accounts_workspace_id_id_key').on(t.workspaceId, t.id),
    check('social_accounts_daily_run_cap_check', sql`${t.dailyRunCap} between 1 and 500`),
    check(
      'social_accounts_active_hours_check',
      sql`(${t.activeHoursStart} is null and ${t.activeHoursEnd} is null) or (${t.activeHoursStart} between 0 and 23 and ${t.activeHoursEnd} between 0 and 23 and ${t.activeHoursStart} <> ${t.activeHoursEnd})`,
    ),
    check('social_accounts_platform_check', sql`${t.platform} in ('facebook', 'threads', 'reddit', 'x', 'instagram', 'tiktok')`),
    check('social_accounts_assignment_check', sql`(${t.agentId} is null) = (${t.profile} is null)`),
    uniqueIndex('social_accounts_handle_key').on(t.workspaceId, t.platform, sql`lower(${t.handle})`),
    // One account of each platform per (agent, profile): a Chrome profile holds one login per site.
    uniqueIndex('social_accounts_one_per_profile')
      .on(t.agentId, t.profile, t.platform)
      .where(sql`${t.agentId} is not null`),
    tenantPolicy(t.workspaceId),
  ],
).enableRLS();

/** Members allowed to post with a shared account; removed with the member. */
export const socialAccountGrants = pgTable(
  'social_account_grants',
  {
    workspaceId: uuid('workspace_id').notNull(),
    accountId: uuid('account_id').notNull(),
    memberId: uuid('member_id')
      .notNull()
      .references(() => memberRef.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.accountId, t.memberId] }),
    foreignKey({ columns: [t.workspaceId, t.accountId], foreignColumns: [socialAccounts.workspaceId, socialAccounts.id] }).onDelete(
      'cascade',
    ),
    index('social_account_grants_member_idx').on(t.memberId),
    tenantPolicy(t.workspaceId),
  ],
).enableRLS();

/**
 * Health of one account: checkpoint locks (6h, 24h, then 72h), the last error, and the runs of the
 * current day in the workspace time zone (`runs_day` is that day; a new day restarts the count).
 */
export const accountHealth = pgTable(
  'account_health',
  {
    socialAccountId: uuid('social_account_id').primaryKey(),
    workspaceId: uuid('workspace_id').notNull(),
    lockedUntil: timestamp('locked_until', { withTimezone: true }),
    /** When the latest checkpoint lock began; auto-post avoids accounts locked recently. */
    lockedAt: timestamp('locked_at', { withTimezone: true }),
    /** The agent whose job hit that checkpoint. No foreign key, for the reason `agent_rests` has none. */
    lockedOnAgentId: uuid('locked_on_agent_id'),
    strikes: integer('strikes').default(0).notNull(),
    lastErrorCode: text('last_error_code'),
    lastErrorAt: timestamp('last_error_at', { withTimezone: true }),
    runsToday: integer('runs_today').default(0).notNull(),
    runsDay: date('runs_day'),
  },
  (t) => [
    foreignKey({ columns: [t.workspaceId, t.socialAccountId], foreignColumns: [socialAccounts.workspaceId, socialAccounts.id] }).onDelete(
      'cascade',
    ),
    tenantPolicy(t.workspaceId),
  ],
).enableRLS();
