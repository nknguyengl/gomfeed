import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { organizationRef } from '../../platform/db/organization-ref.ts';
import { tenantPolicy } from '../../platform/db/tenant-policy.ts';

const createdAt = () => timestamp('created_at', { withTimezone: true }).defaultNow().notNull();

/**
 * One enrolled machine. Only hashes of its device secret are stored; `pending_secret_hash` is the
 * rotated secret, promoted on its first use. A revoked agent is kept (jobs and audit point at it)
 * and never authenticates again. `online` is the last status announced on the event stream, so
 * the reaper sends `offline` once, not every minute.
 */
export const agents = pgTable(
  'agents',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => organizationRef.id, { onDelete: 'cascade' }),
    /** The member who enrolled it; their removal from the workspace revokes the agent. */
    ownerUserId: uuid('owner_user_id').notNull(),
    hostname: text('hostname').notNull(),
    os: text('os').notNull(),
    version: text('version').notNull(),
    secretHash: text('secret_hash').notNull(),
    pendingSecretHash: text('pending_secret_hash'),
    secretRotatedAt: timestamp('secret_rotated_at', { withTimezone: true }).defaultNow().notNull(),
    rotateRequested: boolean('rotate_requested').default(false).notNull(),
    online: boolean('online').default(false).notNull(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }),
    /** Posting turned on by the machine's owner (`gomfeed writes on`), as said in its last poll. */
    writes: boolean('writes').default(false).notNull(),
    /**
     * Job kinds the agent runs, as said in its last poll; empty when that poll named none (an agent
     * older than the field). Null only before its first poll.
     */
    kinds: text('kinds').array(),
    /** When the reaper last warned that writes wait on this offline agent; again only after it was seen since. */
    offlineAlertedAt: timestamp('offline_alerted_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    // Target of the composite foreign keys that keep jobs and profiles in the agent's workspace.
    unique('agents_workspace_id_id_key').on(t.workspaceId, t.id),
    index('agents_owner_idx').on(t.workspaceId, t.ownerUserId),
    tenantPolicy(t.workspaceId),
  ],
).enableRLS();

/**
 * The current or last rest of a machine (see `AgentRests`), one row per agent. No foreign key to
 * `agents`: checking it would share-lock the agent row from inside a job's result, which a revoke
 * takes in the opposite order. A row left by a deleted agent is pruned after its rest.
 */
export const agentRests = pgTable(
  'agent_rests',
  {
    agentId: uuid('agent_id').primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => organizationRef.id, { onDelete: 'cascade' }),
    startedAt: timestamp('started_at', { withTimezone: true }).defaultNow().notNull(),
    restUntil: timestamp('rest_until', { withTimezone: true }).notNull(),
    /** Accounts asked to verify themselves that made it rest. */
    accounts: integer('accounts').notNull(),
    /** When an admin ended the rest early. */
    clearedAt: timestamp('cleared_at', { withTimezone: true }),
  },
  (t) => [index('agent_rests_workspace_idx').on(t.workspaceId), tenantPolicy(t.workspaceId)],
).enableRLS();

/** The Chrome profiles the agent declared at enrollment; jobs and accounts route to one of them. */
export const agentProfiles = pgTable(
  'agent_profiles',
  {
    workspaceId: uuid('workspace_id').notNull(),
    agentId: uuid('agent_id').notNull(),
    name: text('name').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.workspaceId, t.agentId, t.name] }),
    // Composite: a profile can only belong to an agent of the same workspace.
    foreignKey({ columns: [t.workspaceId, t.agentId], foreignColumns: [agents.workspaceId, agents.id] }).onDelete('cascade'),
    tenantPolicy(t.workspaceId),
  ],
).enableRLS();

/** One-time enrollment tokens (hash only, TTL one hour). `agent_id` is set when redeemed. */
export const enrollmentTokens = pgTable(
  'enrollment_tokens',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => organizationRef.id, { onDelete: 'cascade' }),
    hash: text('hash').notNull().unique(),
    ownerUserId: uuid('owner_user_id').notNull(),
    createdBy: uuid('created_by').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    usedAt: timestamp('used_at', { withTimezone: true }),
    agentId: uuid('agent_id'),
    createdAt: createdAt(),
  },
  (t) => [tenantPolicy(t.workspaceId)],
).enableRLS();

/**
 * `gomfeed login` approvals (browser login). The member who approves owns the agent; the hub keeps
 * the SHA-256 of the one-time code and the CLI's PKCE challenge. `used_at` is set by the first
 * exchange attempt, right or wrong, so a code is tried once. TTL five minutes.
 */
export const agentCliAuthorizations = pgTable(
  'agent_cli_authorizations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => organizationRef.id, { onDelete: 'cascade' }),
    ownerUserId: uuid('owner_user_id').notNull(),
    codeHash: text('code_hash').notNull().unique(),
    challenge: text('challenge').notNull(),
    hostname: text('hostname').notNull(),
    os: text('os').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    usedAt: timestamp('used_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [tenantPolicy(t.workspaceId)],
).enableRLS();

/**
 * Work for agents. Routed at enqueue time to one (agent, profile); `lease_token` fences every
 * write of the lessee. A job of a social account runs alone: the partial unique index allows one
 * leased or started job per account. The lease token survives the terminal state so a resent
 * result of the same attempt is recognised.
 */
export const agentJobs = pgTable(
  'agent_jobs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => organizationRef.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull(),
    input: jsonb('input').$type<unknown>().notNull(),
    state: text('state').default('queued').notNull(),
    agentId: uuid('agent_id').notNull(),
    profile: text('profile').notNull(),
    /** No foreign key: deleting an account cancels its open jobs and keeps the history. */
    socialAccountId: uuid('social_account_id'),
    attempt: integer('attempt').default(0).notNull(),
    leaseToken: uuid('lease_token'),
    leaseUntil: timestamp('lease_until', { withTimezone: true }),
    cancelRequested: boolean('cancel_requested').default(false).notNull(),
    notBefore: timestamp('not_before', { withTimezone: true }).defaultNow().notNull(),
    startedAt: timestamp('started_at', { withTimezone: true }),
    /** Last sign of life of the run: its start or latest heartbeat. */
    lastHeartbeatAt: timestamp('last_heartbeat_at', { withTimezone: true }),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    output: jsonb('output').$type<unknown>(),
    error: jsonb('error').$type<{ code: string; message: string; retryable: boolean }>(),
    observedUrl: text('observed_url'),
    traceId: text('trace_id'),
    /** The write job a `verify.comment` checks. */
    parentJobId: uuid('parent_job_id'),
    createdAt: createdAt(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    foreignKey({ columns: [t.workspaceId, t.agentId], foreignColumns: [agents.workspaceId, agents.id] }).onDelete('cascade'),
    check(
      'agent_jobs_state_check',
      sql`${t.state} in ('queued', 'leased', 'started', 'succeeded', 'failed', 'unknown', 'cancelled')`,
    ),
    check('agent_jobs_kind_check', sql`${t.kind} in ('read.feed', 'write.comment', 'verify.comment', 'read.replies')`),
    index('agent_jobs_claim_idx').on(t.agentId, t.notBefore).where(sql`${t.state} = 'queued'`),
    index('agent_jobs_lease_idx').on(t.leaseUntil).where(sql`${t.state} in ('leased', 'started')`),
    index('agent_jobs_workspace_created_idx').on(t.workspaceId, t.createdAt),
    // The job list sorted by finish time; the table is never trimmed, so the sort must not read it all.
    index('agent_jobs_workspace_finished_idx').on(t.workspaceId, t.finishedAt),
    // The account's jobs not finished yet: the read guard's count, the reply tracker's busy check.
    index('agent_jobs_account_open_idx')
      .on(t.socialAccountId)
      .where(sql`${t.state} in ('queued', 'leased', 'started') and ${t.socialAccountId} is not null`),
    uniqueIndex('agent_jobs_one_running_per_account')
      .on(t.socialAccountId)
      .where(sql`${t.state} in ('leased', 'started') and ${t.socialAccountId} is not null`),
    tenantPolicy(t.workspaceId),
  ],
).enableRLS();

/**
 * Files an agent uploaded for a job. The key is generated by the hub (`{workspace}/{job}/{id}`);
 * `uploaded_at` stays null until the bytes are stored.
 */
export const artifacts = pgTable(
  'artifacts',
  {
    id: uuid('id').primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => organizationRef.id, { onDelete: 'cascade' }),
    jobId: uuid('job_id')
      .notNull()
      .references(() => agentJobs.id, { onDelete: 'cascade' }),
    key: text('key').notNull().unique(),
    contentType: text('content_type').notNull(),
    size: integer('size').notNull(),
    uploadedAt: timestamp('uploaded_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index('artifacts_job_idx').on(t.jobId), tenantPolicy(t.workspaceId)],
).enableRLS();
