import { Injectable } from '@nestjs/common';
import {
  BulkAssignResult,
  defaultReadLimitsOf,
  WRITE_PLATFORMS,
  PostAccount,
  SocialAccount,
  type BulkAssignSkipReason,
  type CreateSocialAccountInput,
  type ReadLimits,
  type ErrorCode,
  type SocialAccountList,
  type SocialAccountPage,
  type SocialAccountQuery,
  type TestReadInput,
  type UpdateSocialAccountInput,
} from '@gomfeed/contracts';
import { and, asc, eq, inArray, isNull, or, sql, type SQL } from 'drizzle-orm';
import { recordAudit } from '../../../platform/audit.ts';
import { HubHttpError } from '../../../platform/nest/error-filter.ts';
import { pageInMemory, type InMemorySort } from '../../../platform/paging.ts';
import { matchesText } from '../../../platform/text-match.ts';
import { notify } from '../../../platform/nest/notify-hub.ts';
import { TenantTx } from '../../../platform/nest/tenant-transaction.ts';
import {
  AgentJobsService,
  agentRests,
  AgentRests,
  agents,
  REST_AFTER_ACCOUNTS,
  REST_WINDOW_MINUTES,
  restOpensAt,
  sqlStateOf,
  UNIQUE_VIOLATION,
  type AccountAssignment,
  type FinishedJob,
} from '../../agents/index.ts';
import { DEFAULT_TIMEZONE } from '../../identity/index.ts';
import {
  checkpointLockHours,
  dayIn,
  nextReadOpening,
  platformOfSource,
  RATE_LIMIT_LOCK_HOURS,
  readRefusal,
  withinReadHours,
  type ReadRefusal,
} from '../domain/account-rules.ts';
import { accountHealth, socialAccountGrants, socialAccounts } from '../schema.ts';

type AccountRow = typeof socialAccounts.$inferSelect;

function readLimitsOf(row: Pick<AccountRow, 'dailyRunCap' | 'activeHoursStart' | 'activeHoursEnd'>): ReadLimits {
  return {
    dailyRunCap: row.dailyRunCap,
    activeHours: row.activeHoursStart !== null && row.activeHoursEnd !== null ? [row.activeHoursStart, row.activeHoursEnd] : null,
  };
}

/** The columns that store `ReadLimits`. */
function readLimitColumns(limits: ReadLimits) {
  return { dailyRunCap: limits.dailyRunCap, activeHoursStart: limits.activeHours?.[0] ?? null, activeHoursEnd: limits.activeHours?.[1] ?? null };
}

/** Whether the collector may read with an account now, and where its jobs run when it may. */
export type ReadGuard =
  | { ok: true; agentId: string; profile: string }
  /** `retryAt`: when the same guard would let the read through (null: unknown, retry on the source's schedule). */
  | { ok: false; reason: ReadRefusal | 'resting' | 'unassigned' | 'deleted'; code: ErrorCode; message: string; retryAt: Date | null };

/** Retry delay when the cap is full only with reads not finished yet (one may still be cancelled). */
const PENDING_READ_RETRY_MS = 15 * 60_000;

const notFound = () => new HubHttpError(404, 'NOT_FOUND', 'No such account in this workspace');
const duplicate = () =>
  new HubHttpError(409, 'BAD_INPUT', 'That account exists already, or the profile already holds an account of this platform');

const accountSort: InMemorySort<SocialAccount, NonNullable<SocialAccountQuery['sort']>['field']> = {
  id: (a) => a.id,
  handle: (a) => a.handle,
  platform: (a) => a.platform,
};

/** The later of two instants, either of which may be missing. */
const later = (a: Date | null, b: Date | null): Date | null => (a && b ? (a > b ? a : b) : (a ?? b));

const restingMessage = (until: Date) => `The agent of this account rests until ${until.toISOString()}: several of its accounts were asked to verify themselves`;

/** The code a job's failure carries; null for one that succeeded. */
const failureOf = (job: FinishedJob): ErrorCode | null => (job.state === 'succeeded' ? null : (job.error?.code ?? null));

/** Locked while the lock has not run out yet. */
const isLocked = (account: SocialAccount, now: number): boolean =>
  account.health.lockedUntil !== null && Date.parse(account.health.lockedUntil) > now;

/** Social accounts of the current workspace, their assignment to an agent profile, grants and health. */
@Injectable()
export class SocialAccounts {
  private readonly removing: ((accountId: string) => Promise<void>)[] = [];

  constructor(
    private readonly tenant: TenantTx,
    private readonly jobs: AgentJobsService,
    private readonly rests: AgentRests,
  ) {}

  private async audit(action: string, userId: string, target: string, metadata: Record<string, unknown> = {}): Promise<void> {
    await recordAudit(this.tenant.tx, {
      workspaceId: this.tenant.workspaceId,
      actor: { type: 'user', id: userId },
      action,
      target,
      metadata,
    });
  }

  private async load(id: string, lock = false): Promise<AccountRow> {
    const query = this.tenant.tx.select().from(socialAccounts).where(eq(socialAccounts.id, id));
    const [row] = lock ? await query.for('no key update') : await query;
    if (!row) throw notFound();
    return row;
  }

  /** Writes that may hit the unique indexes (handle, one account per profile and platform) answer 409. */
  private async unique<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      if (sqlStateOf(err) === UNIQUE_VIOLATION) throw duplicate();
      throw err;
    }
  }

  /** The workspace's accounts, by platform then handle unless sorted; one page when `query.page` is set. */
  async list(query: SocialAccountQuery): Promise<SocialAccountList | SocialAccountPage> {
    const tx = this.tenant.tx;
    const rows = await tx
      .select({ account: socialAccounts, hostname: agents.hostname, health: accountHealth, rest: agentRests })
      .from(socialAccounts)
      .leftJoin(agents, eq(agents.id, socialAccounts.agentId))
      .leftJoin(agentRests, eq(agentRests.agentId, socialAccounts.agentId))
      .leftJoin(accountHealth, eq(accountHealth.socialAccountId, socialAccounts.id))
      .orderBy(asc(socialAccounts.platform), asc(socialAccounts.handle));
    const grants = await tx.select().from(socialAccountGrants);
    const today = await this.today();
    const now = Date.now();
    const items = rows.map(({ account, hostname, health, rest }) => {
        const opensAt = rest ? restOpensAt(rest, account.id) : null;
        return SocialAccount.parse({
          id: account.id,
          platform: account.platform,
          handle: account.handle,
          label: account.label,
          assignment:
            account.agentId && account.profile
              ? {
                  agentId: account.agentId,
                  profile: account.profile,
                  hostname: hostname ?? '',
                  restsUntil: opensAt && opensAt.getTime() > now ? opensAt.toISOString() : null,
                }
              : null,
          health: {
            lockedUntil: health?.lockedUntil?.toISOString() ?? null,
            strikes: health?.strikes ?? 0,
            lastErrorCode: health?.lastErrorCode ?? null,
            lastErrorAt: health?.lastErrorAt?.toISOString() ?? null,
            runsToday: health && health.runsDay === today ? health.runsToday : 0,
          },
          readLimits: readLimitsOf(account),
          grants: grants.filter((g) => g.accountId === account.id).map((g) => g.memberId),
          createdAt: account.createdAt.toISOString(),
        });
      });
    const { platform, health, assigned, q } = query;
    const page = pageInMemory(items, query, accountSort, [
      platform ? (a) => platform.includes(a.platform) : undefined,
      health ? (a) => health.includes(isLocked(a, now) ? 'locked' : 'ready') : undefined,
      assigned === undefined ? undefined : (a) => (a.assignment !== null) === assigned,
      q ? (a) => matchesText([a.handle], q) : undefined,
    ]);
    return page;
  }

  /**
   * Today in the workspace's time zone, `YYYY-MM-DD` as `account_health.runs_day` stores it.
   * Computed with Intl, not Postgres: the stored zone may be a legacy alias (`Asia/Saigon`, which
   * macOS browsers report) that Intl accepts but a Postgres without legacy tzdata rejects.
   */
  private async today(): Promise<string> {
    return dayIn(await this.timeZone(), new Date());
  }

  private async timeZone(): Promise<string> {
    const result = await this.tenant.tx.execute<{ timezone: string }>(
      sql`select timezone from workspace_settings where workspace_id = ${this.tenant.workspaceId}`,
    );
    return result.rows[0]?.timezone ?? DEFAULT_TIMEZONE;
  }

  /**
   * The collector's check before it reads with an account: assigned, not locked, its agent not
   * resting, inside its active hours and below its daily cap, both in the workspace time zone (never the process's). With
   * `lock`, the account row stays locked until the transaction ends, so two reads starting at once
   * cannot both pass (KEY SHARE, which the run bookkeeping takes, is not blocked by it).
   * `reservePercent` keeps that percentage of the daily cap (rounded up) out of this reader's
   * reach, for the collector: the refusal and its `retryAt` then go by the smaller cap.
   * The day's count includes the account's reads not finished yet (queued, leased or started; a
   * run counts only once it finished), so readers enqueueing at once cannot overshoot the cap.
   * When only those reads fill the cap, `retryAt` is PENDING_READ_RETRY_MS away, not tomorrow: one
   * may be cancelled without counting.
   */
  async readGuard(id: string, at: Date = new Date(), options: { lock?: boolean; reservePercent?: number } = {}): Promise<ReadGuard> {
    const query = this.tenant.tx
      .select({ account: socialAccounts, health: accountHealth })
      .from(socialAccounts)
      .leftJoin(accountHealth, eq(accountHealth.socialAccountId, socialAccounts.id))
      .where(eq(socialAccounts.id, id));
    const [row] = options.lock ? await query.for('no key update', { of: socialAccounts }) : await query;
    if (!row) return { ok: false, reason: 'deleted', code: 'NOT_FOUND', message: 'The social account was deleted', retryAt: null };
    const { account, health } = row;
    if (!account.agentId || !account.profile) {
      return { ok: false, reason: 'unassigned', code: 'AGENT_OFFLINE', message: 'The social account is not assigned to an agent', retryAt: null };
    }
    const timeZone = await this.timeZone();
    const today = dayIn(timeZone, at);
    const [pending] = (
      await this.tenant.tx.execute<{ reads: number }>(sql`
        select count(*)::int as reads from agent_jobs
        where social_account_id = ${id} and kind like 'read.%' and state in ('queued', 'leased', 'started')`)
    ).rows;
    const finishedToday = health && health.runsDay === today ? health.runsToday : 0;
    const pendingReads = pending?.reads ?? 0;
    const runsToday = finishedToday + pendingReads;
    const reader = { id, hours: readLimitsOf(account).activeHours };
    const dailyRunCap = account.dailyRunCap - Math.ceil((account.dailyRunCap * (options.reservePercent ?? 0)) / 100);
    const lockedUntil = health?.lockedUntil ?? null;
    const rest = await this.rests.of(account.agentId);
    const opensAt = rest && restOpensAt(rest, id);
    const allowed = readRefusal({
      locked: lockedUntil !== null && lockedUntil > at,
      withinHours: withinReadHours(reader, timeZone, at),
      runsToday,
      dailyRunCap,
    });
    const refusal = allowed !== 'locked' && opensAt !== null && opensAt > at ? 'resting' : allowed;
    if (!refusal) return { ok: true, agentId: account.agentId, profile: account.profile };
    const retryAt =
      refusal === 'daily-cap' && pendingReads > 0 && finishedToday < dailyRunCap
        ? new Date(at.getTime() + PENDING_READ_RETRY_MS)
        : nextReadOpening({ at, timeZone, lockedUntil: later(lockedUntil, opensAt), account: reader, runsToday, runsDay: today, dailyRunCap });
    if (refusal === 'resting') return { ok: false, reason: refusal, code: 'AGENT_RESTING', message: restingMessage(opensAt!), retryAt };
    if (refusal === 'locked') {
      const code = health?.lastErrorCode === 'RATE_LIMITED' ? 'RATE_LIMITED' : 'CHECKPOINT';
      return { ok: false, reason: refusal, code, message: `The account is locked until ${lockedUntil!.toISOString()}`, retryAt };
    }
    if (refusal === 'off-hours') {
      return { ok: false, reason: refusal, code: 'RATE_LIMITED', message: 'The account is outside its reading hours, which start a little later and end a little earlier for each account', retryAt };
    }
    return { ok: false, reason: refusal, code: 'RATE_LIMITED', message: `The account used its ${dailyRunCap} reads of today`, retryAt };
  }

  async create(userId: string, input: CreateSocialAccountInput): Promise<string> {
    const tx = this.tenant.tx;
    if (input.assignment) await this.jobs.assertAssignable(input.assignment.agentId, input.assignment.profile);
    const readLimits = input.readLimits ?? defaultReadLimitsOf(input.platform);
    const [row] = await this.unique(() =>
      tx
        .insert(socialAccounts)
        .values({
          workspaceId: this.tenant.workspaceId,
          platform: input.platform,
          handle: input.handle,
          label: input.label ?? null,
          agentId: input.assignment?.agentId ?? null,
          profile: input.assignment?.profile ?? null,
          ...readLimitColumns(readLimits),
        })
        .returning({ id: socialAccounts.id }),
    );
    await this.audit('social_account.created', userId, row!.id, {
      platform: input.platform,
      handle: input.handle,
      assignment: input.assignment ?? null,
      readLimits,
    });
    return row!.id;
  }

  /**
   * A new assignment moves the account's jobs (see `AgentJobsService.reroute`). The agent is
   * checked (and share-locked) before the account row is locked: revoke locks the agent first and
   * the account second, so the opposite order here could deadlock with it.
   */
  async update(userId: string, id: string, patch: UpdateSocialAccountInput): Promise<void> {
    if (patch.assignment) await this.jobs.assertAssignable(patch.assignment.agentId, patch.assignment.profile);
    const before = await this.load(id, true);
    const after = {
      label: patch.label !== undefined ? patch.label : before.label,
      agentId: patch.assignment !== undefined ? (patch.assignment?.agentId ?? null) : before.agentId,
      profile: patch.assignment !== undefined ? (patch.assignment?.profile ?? null) : before.profile,
    };
    await this.save(userId, before, after, patch.readLimits ?? readLimitsOf(before));
  }

  /**
   * Assigns each account to the agent on the first profile (by name) that holds no account of its
   * platform, through the same write as `update`. Locks in `update`'s order: the agent first, then
   * the accounts, by id so two bulk assignments cannot deadlock. An account already on the agent
   * keeps its profile.
   */
  async bulkAssign(userId: string, requested: string[], agentId: string): Promise<BulkAssignResult> {
    const tx = this.tenant.tx;
    // Postgres answers uuids in lower case: compare in the same case.
    const accountIds = requested.map((id) => id.toLowerCase());
    const profiles = await this.jobs.assignableProfiles(agentId);
    if (!profiles) throw new HubHttpError(400, 'BAD_INPUT', 'No active agent with that id in this workspace');
    const rows = await tx.select().from(socialAccounts).where(inArray(socialAccounts.id, accountIds)).orderBy(asc(socialAccounts.id)).for('no key update');
    const taken = await tx
      .select({ platform: socialAccounts.platform, profile: socialAccounts.profile })
      .from(socialAccounts)
      .where(eq(socialAccounts.agentId, agentId));
    const used = new Set(taken.map((row) => `${row.platform}\0${row.profile}`));
    const found = new Set(rows.map((row) => row.id));
    const assigned: { accountId: string; profile: string }[] = [];
    const skipped = accountIds.filter((id) => !found.has(id)).map((accountId) => ({ accountId, reason: 'not_found' as BulkAssignSkipReason }));
    for (const before of rows) {
      if (before.agentId === agentId) {
        skipped.push({ accountId: before.id, reason: 'already_assigned' });
        continue;
      }
      const profile = profiles.find((name) => !used.has(`${before.platform}\0${name}`));
      if (!profile) {
        skipped.push({ accountId: before.id, reason: 'no_free_profile' });
        continue;
      }
      used.add(`${before.platform}\0${profile}`);
      await this.save(userId, before, { label: before.label, agentId, profile }, readLimitsOf(before));
      assigned.push({ accountId: before.id, profile });
    }
    skipped.sort((a, b) => (a.accountId < b.accountId ? -1 : 1));
    return BulkAssignResult.parse({ assigned, skipped });
  }

  /** Writes an account's label, assignment and limits; a new assignment moves its jobs. */
  private async save(
    userId: string,
    before: AccountRow,
    after: { label: string | null; agentId: string | null; profile: string | null },
    readLimits: ReadLimits,
  ): Promise<void> {
    await this.unique(() =>
      this.tenant.tx
        .update(socialAccounts)
        .set({ ...after, ...readLimitColumns(readLimits) })
        .where(eq(socialAccounts.id, before.id)),
    );
    const moved = after.agentId !== before.agentId || after.profile !== before.profile;
    if (moved) await this.jobs.reroute(before.id, after.agentId && after.profile ? { agentId: after.agentId, profile: after.profile } : null);
    await this.audit('social_account.updated', userId, before.id, {
      before: { label: before.label, agentId: before.agentId, profile: before.profile, readLimits: readLimitsOf(before) },
      after: { ...after, readLimits },
    });
  }

  /**
   * Called with the id of an account about to be deleted, in the deletion's transaction and after
   * the account row is locked: for modules that point at accounts (e.g. lead approvals) and must
   * move off it. A throwing handler fails the deletion.
   */
  onRemoving(handler: (accountId: string) => Promise<void>): void {
    this.removing.push(handler);
  }

  /** Open jobs are cancelled (a started one is asked to stop); finished jobs keep their history. */
  async remove(userId: string, id: string): Promise<void> {
    const before = await this.load(id, true);
    for (const handler of this.removing) await handler(id);
    await this.jobs.cancelOpen({ socialAccountId: id });
    await this.tenant.tx.delete(socialAccounts).where(eq(socialAccounts.id, id));
    await this.audit('social_account.deleted', userId, id, { platform: before.platform, handle: before.handle });
  }

  async grant(userId: string, id: string, memberId: string): Promise<void> {
    const tx = this.tenant.tx;
    await this.load(id);
    // better-auth's member table has no RLS: the workspace filter is explicit.
    const member = await tx.execute(sql`select 1 from member where id = ${memberId} and organization_id = ${this.tenant.workspaceId}`);
    if (member.rows.length === 0) throw new HubHttpError(404, 'NOT_FOUND', 'No such member in this workspace');
    const added = await tx
      .insert(socialAccountGrants)
      .values({ workspaceId: this.tenant.workspaceId, accountId: id, memberId })
      .onConflictDoNothing()
      .returning({ memberId: socialAccountGrants.memberId });
    if (added.length > 0) await this.audit('social_account.granted', userId, id, { memberId });
  }

  async revokeGrant(userId: string, id: string, memberId: string): Promise<void> {
    await this.load(id);
    const removed = await this.tenant.tx
      .delete(socialAccountGrants)
      .where(and(eq(socialAccountGrants.accountId, id), eq(socialAccountGrants.memberId, memberId)))
      .returning({ memberId: socialAccountGrants.memberId });
    if (removed.length > 0) await this.audit('social_account.grant_revoked', userId, id, { memberId });
  }

  /** Lifts a checkpoint lock early; the strike count stays, so the next lock is still longer. */
  async unlock(userId: string, id: string): Promise<void> {
    await this.load(id);
    await this.tenant.tx.update(accountHealth).set({ lockedUntil: null }).where(eq(accountHealth.socialAccountId, id));
    await this.audit('social_account.unlocked', userId, id);
  }

  /** One `read.feed` on the account's profile, to check the account end to end. */
  async testRead(userId: string, id: string, input: TestReadInput): Promise<string> {
    const account = await this.load(id);
    if (!account.agentId || !account.profile) throw new HubHttpError(409, 'AGENT_OFFLINE', 'The account is not assigned to an agent');
    if (platformOfSource(input.feed.source) !== account.platform) {
      throw new HubHttpError(400, 'BAD_INPUT', `The feed is not a ${account.platform} source`);
    }
    const [health] = await this.tenant.tx
      .select({ locked: sql<boolean>`${accountHealth.lockedUntil} > now()` })
      .from(accountHealth)
      .where(eq(accountHealth.socialAccountId, id));
    if (health?.locked) throw new HubHttpError(409, 'CHECKPOINT', 'The account is locked after a checkpoint');
    const rest = await this.rests.of(account.agentId);
    const opensAt = rest && restOpensAt(rest, id);
    if (opensAt && opensAt > new Date()) throw new HubHttpError(409, 'AGENT_RESTING', restingMessage(opensAt));
    const jobId = await this.jobs.enqueue({
      kind: 'read.feed',
      input: { feed: input.feed, limit: input.limit },
      agentId: account.agentId,
      profile: account.profile,
      socialAccountId: id,
    });
    await this.audit('social_account.test_read', userId, id, { jobId, source: input.feed.source });
    return jobId;
  }

  /**
   * The accounts a member may post with: `own` when it is logged in on an active agent the member
   * enrolled, `grant` when the member was granted it, `admin` for any other account when `admin`
   * (the member holds `socialAccount:manage`). `only` narrows to one account: empty when the
   * member may not use it or it does not exist; that one row stays locked against deletion until
   * the transaction ends. Accounts of platforms that do not post (TikTok) are left out.
   */
  async postAccounts(poster: { userId: string; memberId: string; admin: boolean }, only?: string): Promise<PostAccount[]> {
    const own = sql<boolean>`exists (select 1 from ${agents} where ${agents.id} = ${socialAccounts.agentId} and ${agents.ownerUserId} = ${poster.userId} and ${isNull(agents.revokedAt)})`;
    const granted = sql<boolean>`exists (select 1 from ${socialAccountGrants} where ${socialAccountGrants.accountId} = ${socialAccounts.id} and ${socialAccountGrants.memberId} = ${poster.memberId})`;
    // A read-only account (TikTok) posts nothing: it is never an account to post with.
    const where: (SQL | undefined)[] = [inArray(socialAccounts.platform, [...WRITE_PLATFORMS]), poster.admin ? undefined : or(own, granted)];
    if (only !== undefined) where.push(eq(socialAccounts.id, only));
    const query = this.tenant.tx
      .select({ id: socialAccounts.id, platform: socialAccounts.platform, handle: socialAccounts.handle, label: socialAccounts.label, own, granted })
      .from(socialAccounts)
      .where(and(...where))
      .orderBy(asc(socialAccounts.platform), asc(socialAccounts.handle));
    // One account is read to be used in this transaction (an approval points at it): the key
    // share lock makes a concurrent deletion wait for the commit, or the read wait for it.
    const rows = only === undefined ? await query : await query.for('key share', { of: socialAccounts });
    return rows.map(({ own: isOwn, granted: isGranted, ...account }) =>
      PostAccount.parse({ ...account, via: isOwn ? 'own' : isGranted ? 'grant' : 'admin' }),
    );
  }

  /** The platform of an account of this workspace; null when there is no such account. */
  async platformOf(id: string): Promise<SocialAccount['platform'] | null> {
    const [row] = await this.tenant.tx.select({ platform: socialAccounts.platform }).from(socialAccounts).where(eq(socialAccounts.id, id));
    return row ? SocialAccount.shape.platform.parse(row.platform) : null;
  }

  /** Where the account's jobs run now; read without a lock (see `AgentJobsService.nextRun`). */
  async assignment(id: string): Promise<AccountAssignment> {
    const [row] = await this.tenant.tx
      .select({ agentId: socialAccounts.agentId, profile: socialAccounts.profile })
      .from(socialAccounts)
      .where(eq(socialAccounts.id, id));
    if (!row) return 'deleted';
    return row.agentId && row.profile ? { agentId: row.agentId, profile: row.profile } : 'unassigned';
  }

  /** The agent is gone: its accounts become unassigned and keep their history. */
  async releaseAgent(agentId: string): Promise<void> {
    const tx = this.tenant.tx;
    // By id, the order bulk assignment locks accounts in.
    await tx.select({ id: socialAccounts.id }).from(socialAccounts).where(eq(socialAccounts.agentId, agentId)).orderBy(asc(socialAccounts.id)).for('no key update');
    await tx.update(socialAccounts).set({ agentId: null, profile: null }).where(eq(socialAccounts.agentId, agentId));
  }

  /**
   * Account health after a job of the account finished: the day's run count (workspace time zone),
   * the last error, on a checkpoint one more strike and a lock, on a rate limit a one-hour pause.
   */
  async recordRun(job: FinishedJob): Promise<void> {
    if (!job.socialAccountId) return;
    const tx = this.tenant.tx;
    const code = failureOf(job);
    const day = await this.today();
    const checkpoint = code === 'CHECKPOINT' ? 1 : 0;
    // The account may have been deleted while the job ran (jobs keep no foreign key to it).
    const result = await tx.execute<{ strikes: number }>(sql`
      insert into account_health as h (social_account_id, workspace_id, runs_today, runs_day, strikes, last_error_code, last_error_at)
      select a.id, a.workspace_id, 1, d.day, ${checkpoint}, ${code}::text, case when ${code}::text is null then null else now() end
      from social_accounts a, (select ${day}::date as day) d
      where a.id = ${job.socialAccountId}
      on conflict (social_account_id) do update set
        runs_today = case when h.runs_day = excluded.runs_day then h.runs_today + 1 else 1 end,
        runs_day = excluded.runs_day,
        strikes = h.strikes + excluded.strikes,
        last_error_code = coalesce(excluded.last_error_code, h.last_error_code),
        last_error_at = coalesce(excluded.last_error_at, h.last_error_at)
      returning h.strikes`);
    const strikes = result.rows[0]?.strikes;
    if (checkpoint && strikes) {
      const hours = checkpointLockHours(strikes);
      await tx
        .update(accountHealth)
        .set({ lockedUntil: sql`now() + make_interval(hours => ${hours})`, lockedAt: sql`now()`, lockedOnAgentId: job.agentId })
        .where(eq(accountHealth.socialAccountId, job.socialAccountId));
      await this.tripBreaker(job, hours);
    }
    if (code === 'RATE_LIMITED') {
      // Never shortens a longer checkpoint lock that is still running.
      await tx
        .update(accountHealth)
        .set({
          lockedUntil: sql`greatest(coalesce(${accountHealth.lockedUntil}, now()), now() + make_interval(hours => ${RATE_LIMIT_LOCK_HOURS}))`,
        })
        .where(eq(accountHealth.socialAccountId, job.socialAccountId));
    }
  }

  /**
   * A checkpoint of a second account of one agent within a few minutes makes the whole agent rest:
   * the platforms suspect the machine. Counted by the agent that ran the job, not the account's
   * present one. Runs after everything else the result writes: `AgentRests.lock` comes last.
   */
  async restAgentAfterCheckpoints(job: FinishedJob): Promise<void> {
    if (!job.socialAccountId || failureOf(job) !== 'CHECKPOINT') return;
    await this.rests.lock(job.agentId);
    const [row] = await this.tenant.tx
      .select({ accounts: sql<number>`count(*)::int` })
      .from(accountHealth)
      .where(and(eq(accountHealth.lockedOnAgentId, job.agentId), sql`${accountHealth.lockedAt} > now() - make_interval(mins => ${REST_WINDOW_MINUTES})`));
    const accounts = row?.accounts ?? 0;
    if (accounts >= REST_AFTER_ACCOUNTS) await this.rests.begin(job.agentId, job.socialAccountId, accounts);
  }

  /**
   * Circuit breaker after a checkpoint (on a read or a write): nothing else may post with the
   * account. Its queued writes are cancelled and a running one is asked to stop (their slots go
   * back, their leads back to `drafted`), audited, and members are alerted.
   */
  private async tripBreaker(job: FinishedJob, lockHours: number): Promise<void> {
    const accountId = job.socialAccountId;
    if (!accountId) return;
    const tx = this.tenant.tx;
    const cancelled = await this.jobs.cancelWrites(accountId, {
      code: 'CHECKPOINT',
      message: 'The account hit a checkpoint; its writes were stopped',
      retryable: false,
    });
    await recordAudit(tx, {
      workspaceId: this.tenant.workspaceId,
      actor: { type: 'system', id: 'circuit_breaker' },
      action: 'social_account.locked',
      target: accountId,
      metadata: { jobId: job.id, kind: job.kind, lockHours, cancelledWrites: cancelled },
    });
    await notify(tx, { type: 'account.alert', workspaceId: this.tenant.workspaceId, accountId, alert: 'locked' });
  }
}
