import { createHash } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { ReadRepliesInput, ReadRepliesOutput, type JobError, type ReplyRow } from '@gomfeed/contracts';
import { and, eq, isNull, lte, sql } from 'drizzle-orm';
import type pg from 'pg';
import { MAX_REPLY_CHECK_OFFSET_SECONDS, type RuntimeConfig } from '../../../platform/config.ts';
import type { TenantDb } from '../../../platform/db/with-tenant.ts';
import type { ScheduleContext } from '../../../platform/jobs.ts';
import type { Logger } from '../../../platform/logger.ts';
import { APP_POOL, TENANT_DB } from '../../../platform/nest/db-tokens.ts';
import { HubHttpError } from '../../../platform/nest/error-filter.ts';
import { notify } from '../../../platform/nest/notify-hub.ts';
import { TenantTx } from '../../../platform/nest/tenant-transaction.ts';
import { HUB_CONFIG, LOGGER, PERMISSION_CHECKER, type PermissionChecker } from '../../../platform/nest/tokens.ts';
import { SocialAccounts } from '../../accounts/index.ts';
import { AgentJobsService, type CancelledJob, type FinishedJob } from '../../agents/index.ts';
import { storableText } from '../../collect/system.ts';
import { MemberLinks } from '../../identity/index.ts';
import { postedComments } from '../../outreach/system.ts';
import { replyDedupeKey } from '../domain/reply-key.ts';
import { afterCheck, watchExpired, type CheckOutcome, type WatchStopReason } from '../domain/reply-schedule.ts';
import { commentReplies, replyNotifications, replyWatches } from '../schema.ts';

/** Due watches one tick looks at per workspace; the rest are due again next minute. */
const DUE_BATCH = 50;
/** Share of an account's daily read cap tracking leaves to the collector. */
export const COLLECT_RESERVE_PERCENT = 20;
/** A write of the account due this soon (or running) holds checks back this long, so a read never delays it. */
const WRITE_GUARD_MS = 10 * 60_000;
/**
 * A check waiting on something that changes slowly (an unassigned account, an agent offline or
 * without the kind) is tried again after this.
 */
const SLOW_RETRY_MS = 60 * 60_000;
/** A check still queued this long, for an agent that is offline or revoked, is given up (and tried again later). */
export const STALE_QUEUED_CHECK_MINUTES = 15;
/** Our comment's text as the job carries it. */
const INPUT_TEXT_MAX = 5000;
/** The permission a member needs to hear of replies on a lead. */
const READ_PERMISSION = 'lead:read';
/** A check failed with these found the profile signed out or as another account: put off, not counted (see `afterCheck`). */
const SIGNED_OUT_CODES: ReadonlySet<JobError['code']> = new Set(['NEED_LOGIN', 'FORBIDDEN']);

type WithTenant = ScheduleContext['withTenant'];

/** What a tick did with one due watch. */
type CheckStart = 'started' | 'busy' | 'deferred' | 'stopped' | 'skipped';

export interface TrackingTickSummary {
  workspaces: number;
  /** Checks enqueued this tick. */
  started: number;
}

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');

/**
 * Checks the comments the workspace posted for replies: a watch per comment (seeded from
 * `posted_comments` each tick), a `read.replies` job of the account's agent when a check is due
 * and the account can spare the read, and the replies of a finished job stored once each. A new
 * reply is announced (`reply.new`) and queued for its lead's member in their linked chats, in the
 * transaction that records the job's result, so a job reported twice tells nobody twice.
 */
@Injectable()
export class ReplyTracker {
  /** Ticks so far: the workspace list starts one further each tick, so no workspace always goes first. */
  private ticks = 0;
  private readonly offsets: readonly number[];

  constructor(
    @Inject(APP_POOL) private readonly pool: pg.Pool,
    @Inject(TENANT_DB) private readonly tenantDb: TenantDb,
    @Inject(LOGGER) private readonly logger: Logger,
    @Inject(HUB_CONFIG) config: RuntimeConfig,
    @Inject(PERMISSION_CHECKER) private readonly can: PermissionChecker,
    private readonly tenant: TenantTx,
    private readonly accounts: SocialAccounts,
    private readonly agentJobs: AgentJobsService,
    private readonly links: MemberLinks,
  ) {
    this.offsets = config.HUB_REPLY_CHECK_OFFSETS;
  }

  /** A short tenant transaction on the app pool, for work outside a schedule (tests). */
  private readonly appTenant: WithTenant = (workspaceId, fn) =>
    this.tenantDb.withTenant(workspaceId, (tx) => this.tenant.run(workspaceId, tx, () => fn(tx)));

  /**
   * `tracking.tick`, every minute: per workspace with comments to watch, let go of checks that can
   * no longer report, forget old chat notices, seed watches for new comments, then start the due checks, at most one per
   * account and tick. Nothing at all when checks are switched off (`HUB_REPLY_CHECK_OFFSETS=off`).
   */
  async tick(context?: ScheduleContext): Promise<TrackingTickSummary> {
    if (this.offsets.length === 0) return { workspaces: 0, started: 0 };
    const withTenant = context?.withTenant ?? this.appTenant;
    const { rows } = await this.pool.query<{ workspace_id: string }>('select workspace_id from lookup.tracking_workspaces()');
    const summary: TrackingTickSummary = { workspaces: rows.length, started: 0 };
    const first = rows.length ? this.ticks++ % rows.length : 0;
    for (const { workspace_id: workspaceId } of [...rows.slice(first), ...rows.slice(0, first)]) {
      try {
        await withTenant(workspaceId, () => this.sweep());
        await withTenant(workspaceId, () => this.pruneNotices());
        await withTenant(workspaceId, () => this.seed());
        const due = await withTenant(workspaceId, () => this.dueWatches());
        const accountsThisTick = new Set<string>();
        for (const watch of due) {
          if (watch.accountId) {
            if (accountsThisTick.has(watch.accountId)) continue;
            accountsThisTick.add(watch.accountId);
          }
          try {
            const started = await withTenant(workspaceId, () => this.startCheck(watch.postedCommentId));
            if (started === 'started') summary.started++;
          } catch (err) {
            // Rolled back alone; the other watches of the workspace still start.
            this.logger.warn({ err, workspaceId, postedCommentId: watch.postedCommentId }, 'tracking: could not start a reply check');
          }
        }
      } catch (err) {
        this.logger.error({ err, workspaceId }, 'tracking tick failed for a workspace');
      }
    }
    return summary;
  }

  /**
   * A watch for every comment of the last 72 hours that can be checked: it has a URL, its
   * account still exists, it is on Facebook or Threads. A comment whose URL only came with its
   * verification is picked up by a later tick.
   */
  private async seed(): Promise<void> {
    const first = this.offsets[0];
    if (first === undefined) return;
    await this.tenant.tx.execute(sql`
      insert into reply_watches (workspace_id, posted_comment_id, lead_id, account_id, platform, next_check_at)
      select p.workspace_id, p.id, p.lead_id, p.account_id, i.channel, p.posted_at + make_interval(secs => ${first})
      from posted_comments p
      join social_accounts a on a.id = p.account_id
      join items i on i.workspace_id = p.workspace_id and i.id = p.item_id
      where p.comment_url is not null and btrim(coalesce(p.text, '')) <> ''
        and i.channel in ('facebook', 'threads')
        and p.posted_at > now() - make_interval(secs => ${MAX_REPLY_CHECK_OFFSET_SECONDS})
        and not exists (select 1 from reply_watches w where w.posted_comment_id = p.id)
      on conflict do nothing`);
  }

  private dueWatches(): Promise<{ postedCommentId: string; accountId: string | null }[]> {
    return this.tenant.tx
      .select({ postedCommentId: replyWatches.postedCommentId, accountId: replyWatches.accountId })
      .from(replyWatches)
      .where(and(lte(replyWatches.nextCheckAt, sql`now()`), isNull(replyWatches.jobId)))
      .orderBy(replyWatches.nextCheckAt, replyWatches.postedCommentId)
      .limit(DUE_BATCH);
  }

  /**
   * Starts the check of one due watch, unless the account is busy, has a write coming, cannot
   * spare the read (locked, off hours, its share of the daily cap used) or its agent cannot run
   * the check; those put the check off without counting a failure.
   */
  private async startCheck(postedCommentId: string): Promise<CheckStart> {
    const tx = this.tenant.tx;
    const { rows } = await tx.execute<{
      account_id: string | null;
      platform: string;
      comment_url: string | null;
      text: string | null;
      post_url: string;
      handle: string | null;
      posted_at: Date;
    }>(sql`
      select w.account_id, w.platform, p.comment_url, p.text, i.url as post_url, a.handle, p.posted_at
      from reply_watches w
      join posted_comments p on p.id = w.posted_comment_id
      join items i on i.workspace_id = p.workspace_id and i.id = p.item_id
      left join social_accounts a on a.id = w.account_id
      where w.posted_comment_id = ${postedCommentId} and w.next_check_at <= now() and w.job_id is null
      for update of w skip locked`);
    const watch = rows[0];
    if (!watch) return 'skipped';
    if (!watch.account_id || watch.handle === null) return this.stop(postedCommentId, 'account_gone');
    if (watchExpired(new Date(watch.posted_at), this.offsets, new Date())) return this.stop(postedCommentId, 'failed');
    const accountId = watch.account_id;

    // The guard locks the account row first: a tick on another hub (or a collect run) checking the
    // same account waits here, then sees the job this one enqueued as busy.
    const guard = await this.accounts.readGuard(accountId, new Date(), { lock: true, reservePercent: COLLECT_RESERVE_PERCENT });
    if (!guard.ok) {
      if (guard.reason === 'deleted') return this.stop(postedCommentId, 'account_gone');
      const retryAt = guard.reason === 'unassigned' ? null : guard.retryAt;
      return this.defer(postedCommentId, retryAt ?? new Date(Date.now() + SLOW_RETRY_MS));
    }
    const [load] = (
      await tx.execute<{ busy: boolean; write_soon: boolean }>(sql`
        select
          exists (select 1 from agent_jobs j where j.social_account_id = ${accountId}
            and (j.state in ('leased', 'started') or (j.state = 'queued' and j.not_before <= now()))) as busy,
          exists (select 1 from agent_jobs j where j.social_account_id = ${accountId} and j.kind = 'write.comment'
            and j.state = 'queued' and j.not_before <= now() + make_interval(secs => ${WRITE_GUARD_MS / 1000})) as write_soon`)
    ).rows;
    if (load?.busy) return 'busy';
    if (load?.write_soon) return this.defer(postedCommentId, new Date(Date.now() + WRITE_GUARD_MS));

    // Not enqueued for an agent that is offline: the job would only be given up after
    // STALE_QUEUED_CHECK_MINUTES and enqueued again, over and over until the agent is back.
    const [agent] = (
      await tx.execute<{ ready: boolean }>(sql`
        select online and revoked_at is null and coalesce('read.replies' = any(kinds), false) as ready
        from agents where id = ${guard.agentId}`)
    ).rows;
    if (!agent?.ready) return this.defer(postedCommentId, new Date(Date.now() + SLOW_RETRY_MS));

    const input = ReadRepliesInput.safeParse({
      platform: watch.platform,
      url: watch.post_url,
      commentUrl: watch.comment_url,
      text: Array.from(watch.text ?? '')
        .slice(0, INPUT_TEXT_MAX)
        .join(''),
      account: watch.handle,
    });
    if (!input.success) {
      this.logger.warn({ workspaceId: this.tenant.workspaceId, postedCommentId }, 'tracking: the comment cannot be checked (its URLs or text do not fit a reply check)');
      return this.stop(postedCommentId, 'failed');
    }
    let jobId: string;
    try {
      jobId = await this.agentJobs.enqueue({
        kind: 'read.replies',
        input: input.data,
        agentId: guard.agentId,
        profile: guard.profile,
        socialAccountId: accountId,
      });
    } catch (err) {
      // The assignment went stale under us (agent revoked, profile gone): the next check finds out.
      if (err instanceof HubHttpError) return this.defer(postedCommentId, new Date(Date.now() + SLOW_RETRY_MS));
      throw err;
    }
    await tx.update(replyWatches).set({ jobId }).where(eq(replyWatches.postedCommentId, postedCommentId));
    return 'started';
  }

  private async defer(postedCommentId: string, until: Date): Promise<CheckStart> {
    await this.tenant.tx.update(replyWatches).set({ nextCheckAt: until }).where(eq(replyWatches.postedCommentId, postedCommentId));
    return 'deferred';
  }

  private async stop(postedCommentId: string, reason: WatchStopReason): Promise<CheckStart> {
    await this.tenant.tx
      .update(replyWatches)
      .set({ nextCheckAt: null, stoppedReason: reason, jobId: null })
      .where(eq(replyWatches.postedCommentId, postedCommentId));
    return 'stopped';
  }

  /**
   * Forgets chat notices: sent ones after a day (the hourly limit counts them), unsent ones after a
   * week. Here rather than in the outbox, so a channel whose bot is off does not pile them up.
   */
  private async pruneNotices(): Promise<void> {
    await this.tenant.tx.execute(sql`
      delete from reply_notifications
      where sent_at < now() - interval '1 day' or (sent_at is null and created_at < now() - interval '7 days')`);
  }

  /**
   * Lets go of checks that can no longer report: a job that ended without a hook (pruned, or
   * cancelled before this module heard of it), and a job queued for STALE_QUEUED_CHECK_MINUTES
   * for an agent that is offline or revoked (cancelled as BROWSER_OFFLINE, so the account is not
   * penalised). The watch keeps its schedule and no failure is counted: the check runs once the
   * agent is back.
   */
  private async sweep(): Promise<void> {
    const tx = this.tenant.tx;
    await tx.execute(sql`
      update reply_watches w set job_id = null
      where w.job_id is not null and not exists (
        select 1 from agent_jobs j where j.id = w.job_id and j.state in ('queued', 'leased', 'started'))`);
    const { rows } = await tx.execute<{ job_id: string }>(sql`
      select w.job_id from reply_watches w
      join agent_jobs j on j.id = w.job_id
      where j.state = 'queued' and j.created_at < now() - make_interval(mins => ${STALE_QUEUED_CHECK_MINUTES})
        and not exists (
          select 1 from social_accounts a join agents g on g.id = a.agent_id
          where a.id = j.social_account_id and g.id = j.agent_id and g.revoked_at is null and g.online)`);
    const message = `No agent took the reply check within ${STALE_QUEUED_CHECK_MINUTES} minutes: the agent is offline or revoked`;
    const error: JobError = { code: 'BROWSER_OFFLINE', message, retryable: true };
    // `jobCancelled` lets go of the watch; a job an agent leased meanwhile runs after all.
    for (const row of rows) await this.agentJobs.cancelQueued(row.job_id, error);
  }

  /** `AgentHooks.jobCancelled`: the check never ran; the watch is due again on its schedule. */
  async jobCancelled(job: CancelledJob): Promise<void> {
    if (job.kind !== 'read.replies') return;
    await this.tenant.tx.update(replyWatches).set({ jobId: null }).where(eq(replyWatches.jobId, job.id));
  }

  /** `AgentHooks.jobFinished`: a check reported (or was given up on after its retries). */
  async jobFinished(job: FinishedJob): Promise<void> {
    if (job.kind !== 'read.replies') return;
    const tx = this.tenant.tx;
    const [watch] = await tx
      .select({ watch: replyWatches, postedAt: postedComments.postedAt })
      .from(replyWatches)
      .innerJoin(postedComments, eq(postedComments.id, replyWatches.postedCommentId))
      .where(eq(replyWatches.jobId, job.id))
      .for('update', { of: replyWatches });
    if (!watch) return;
    const output = job.state === 'succeeded' ? ReadRepliesOutput.safeParse(job.output) : null;
    let outcome: CheckOutcome = 'failed';
    if (output?.success) {
      outcome = output.data.state;
      if (outcome === 'ok') await this.storeReplies(watch.watch, output.data.replies);
    } else if (output) {
      this.logger.warn({ workspaceId: this.tenant.workspaceId, jobId: job.id }, 'tracking: a reply check returned output that does not parse');
    } else if (job.error && SIGNED_OUT_CODES.has(job.error.code)) {
      outcome = 'signed_out';
    }
    const now = new Date();
    const next = afterCheck(
      { postedAt: watch.postedAt, step: watch.watch.step, missingSeen: watch.watch.missingSeen, failures: watch.watch.failures },
      outcome,
      this.offsets,
      now,
    );
    await tx
      .update(replyWatches)
      .set({
        step: next.step,
        missingSeen: next.missingSeen,
        failures: next.failures,
        nextCheckAt: next.nextCheckAt,
        stoppedReason: next.stoppedReason,
        jobId: null,
        lastCheckedAt: now,
        ...(next.commentDeleted && { commentDeletedAt: now }),
      })
      .where(eq(replyWatches.postedCommentId, watch.watch.postedCommentId));
  }

  /**
   * Stores the replies not seen before (the unique key decides, so a job reported again adds
   * nothing) and, for those only, announces them and queues them for the lead's member.
   */
  private async storeReplies(watch: typeof replyWatches.$inferSelect, replies: readonly ReplyRow[]): Promise<void> {
    if (replies.length === 0) return;
    const tx = this.tenant.tx;
    const workspaceId = this.tenant.workspaceId;
    const byKey = new Map<string, ReplyRow>();
    for (const reply of replies) {
      const key = replyDedupeKey(reply, sha256);
      if (!byKey.has(key)) byKey.set(key, reply);
    }
    const inserted = await tx
      .insert(commentReplies)
      .values(
        [...byKey].map(([dedupeKey, reply]) => ({
          workspaceId,
          postedCommentId: watch.postedCommentId,
          leadId: watch.leadId,
          accountId: watch.accountId,
          platform: watch.platform,
          nativeId: reply.nativeId === null ? null : storableText(reply.nativeId),
          dedupeKey,
          author: storableText(reply.author),
          authorUrl: reply.authorUrl,
          text: storableText(reply.text),
          url: reply.url,
          publishedAt: reply.publishedAt ? new Date(reply.publishedAt) : null,
        })),
      )
      .onConflictDoNothing()
      .returning({ id: commentReplies.id });
    if (inserted.length === 0) return;
    for (const row of inserted) await notify(tx, { type: 'reply.new', workspaceId, replyId: row.id, leadId: watch.leadId });
    const memberId = await this.recipient(watch.leadId);
    if (!memberId) return;
    const channels = [...new Set((await this.links.list(memberId)).map((link) => link.channel))];
    if (channels.length === 0) return;
    await tx
      .insert(replyNotifications)
      .values(inserted.flatMap((row) => channels.map((channel) => ({ workspaceId, replyId: row.id, memberId, channel }))))
      .onConflictDoNothing();
  }

  /**
   * Who hears of replies on the lead in chat: the member holding it, else the member who approved
   * it, as long as they are still in the workspace and may read leads. None for a lead posted
   * automatically that nobody holds (the web list still shows its replies).
   */
  private async recipient(leadId: string): Promise<string | null> {
    const tx = this.tenant.tx;
    const { rows } = await tx.execute<{ assignee: string | null; approver: string | null }>(sql`
      select assignee_member_id as assignee, approved_by as approver from leads where id = ${leadId}`);
    const lead = rows[0];
    const candidates = [lead?.assignee, lead?.approver].filter((id): id is string => typeof id === 'string');
    if (candidates.length === 0) return null;
    const { rows: members } = await tx.execute<{ id: string; role: string }>(sql`
      select id, role from member where organization_id = ${this.tenant.workspaceId}
        and id in (${sql.join(
          candidates.map((id) => sql`${id}::uuid`),
          sql`, `,
        )})`);
    const roles = new Map(members.map((member) => [member.id, member.role]));
    return candidates.find((id) => roles.has(id) && this.can(roles.get(id)!, READ_PERMISSION)) ?? null;
  }
}
