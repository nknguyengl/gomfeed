import { Injectable } from '@nestjs/common';
import {
  ErrorCode,
  JobState,
  OutreachPost,
  OutreachPostState,
  WritePlatform,
  VerifyCommentOutput,
  type JobError,
  type OutreachPage,
  type OutreachQuery,
  type ResolveUnknownInput,
  UnknownPostList,
} from '@gomfeed/contracts';
import { and, asc, count, desc, eq, inArray, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { recordAudit } from '../../../platform/audit.ts';
import { HubHttpError } from '../../../platform/nest/error-filter.ts';
import { readPage, totalOver } from '../../../platform/paging.ts';
import { TenantTx } from '../../../platform/nest/tenant-transaction.ts';
import { socialAccounts } from '../../accounts/system.ts';
import { agentJobs, agentRests, restOpensAt, AgentJobsService, artifacts } from '../../agents/index.ts';
import { leads, type LeadRow } from '../../leads/index.ts';
import { budgetReservations, postedComments } from '../schema.ts';
import { PostTracker } from './post-tracker.ts';
import { WriteBudget } from './write-budget.ts';

/** The member acting on an unknown post. */
export interface OutreachActor {
  userId: string;
  memberId: string;
}

/**
 * The attempt's state as `postStateOf` (leads module) computes it, in SQL so the list can filter
 * on it. Keep both in step.
 */
const postState = sql<string>`case
  when ${agentJobs.state} = 'failed' and ${budgetReservations.state} = 'released' then 'failed'
  when ${postedComments.verifiedAt} is not null then 'verified'
  when ${postedComments.id} is not null then 'posted'
  when ${agentJobs.state} in ('queued', 'leased') then 'scheduled'
  when ${agentJobs.state} = 'started' then 'posting'
  when ${agentJobs.state} = 'succeeded' then 'posted'
  when ${agentJobs.state} = 'failed' then 'failed'
  when ${agentJobs.state} = 'cancelled' then 'cancelled'
  when ${agentJobs.state} = 'unknown' and ${budgetReservations.state} <> 'released' then 'unknown'
  when ${budgetReservations.state} = 'released' then 'failed'
  else 'unknown' end`;

const postColumns = {
  reservation: {
    leadId: budgetReservations.leadId,
    itemId: budgetReservations.itemId,
    attempt: budgetReservations.attempt,
    accountId: budgetReservations.accountId,
    postUrl: budgetReservations.postUrl,
    authorKey: budgetReservations.authorKey,
    text: budgetReservations.text,
    approvedBy: budgetReservations.approvedBy,
  },
  job: {
    id: agentJobs.id,
    input: agentJobs.input,
    state: agentJobs.state,
    notBefore: agentJobs.notBefore,
    startedAt: agentJobs.startedAt,
    finishedAt: agentJobs.finishedAt,
    output: agentJobs.output,
    observedUrl: agentJobs.observedUrl,
    error: agentJobs.error,
    lastHeartbeatAt: agentJobs.lastHeartbeatAt,
  },
  handle: socialAccounts.handle,
  commentUrl: postedComments.commentUrl,
  state: postState,
};

type PostRow = {
  reservation: Pick<typeof budgetReservations.$inferSelect, keyof typeof postColumns.reservation>;
  job: { id: string; input: unknown; state: string; notBefore: Date; startedAt: Date | null; finishedAt: Date | null; output: unknown; observedUrl: string | null; error: { code: string; message: string } | null; lastHeartbeatAt: Date | null };
  handle: string | null;
  commentUrl: string | null;
  state: string;
};

const WriteInputPlatform = z.object({ platform: OutreachPost.shape.platform });
const OutputUrl = z.object({ commentUrl: z.string().nullable() });
const RESOLVED: JobError = { code: 'INTERRUPTED', message: 'The post was resolved as not posted', retryable: false };
/** Unknown writes listed at once: more means something upstream is broken, not a queue to page through. */
const UNKNOWN_LIST_LIMIT = 200;

/**
 * The job's input names a platform, as `toPost` needs: a job whose input the hub did not write is
 * left out of the list (and its total) rather than failing it.
 */
const hasPlatform = inArray(sql`${agentJobs.input}->>'platform'`, WritePlatform.options);

const outreachSort = { createdAt: budgetReservations.createdAt, notBefore: agentJobs.notBefore, finishedAt: agentJobs.finishedAt };

/** Null for a job whose input the hub did not write (no platform); `hasPlatform` keeps those out of the list. */
function toPost(row: PostRow): OutreachPost | null {
  const { reservation: r, job } = row;
  const input = WriteInputPlatform.safeParse(job.input);
  if (!input.success) return null;
  const code = job.error ? ErrorCode.safeParse(job.error.code) : null;
  const output = OutputUrl.safeParse(job.output);
  return OutreachPost.parse({
    jobId: job.id,
    leadId: r.leadId,
    attempt: r.attempt,
    accountId: row.handle === null ? null : r.accountId,
    accountHandle: row.handle,
    platform: input.data.platform,
    postUrl: r.postUrl,
    text: r.text,
    state: OutreachPostState.parse(row.state),
    approvedBy: r.approvedBy,
    notBefore: job.notBefore.toISOString(),
    startedAt: job.startedAt?.toISOString() ?? null,
    finishedAt: job.finishedAt?.toISOString() ?? null,
    commentUrl: row.commentUrl ?? job.observedUrl ?? (output.success ? output.data.commentUrl : null),
    error: job.error ? { code: code?.success ? code.data : 'INTERNAL', message: String(job.error.message) } : null,
  });
}

/** Posting attempts of the workspace, the `unknown` ones people must resolve, and their resolution. */
@Injectable()
export class OutreachPosts {
  constructor(
    private readonly tenant: TenantTx,
    private readonly jobs: AgentJobsService,
    private readonly budget: WriteBudget,
    private readonly tracker: PostTracker,
  ) {}

  private select(where: SQL | undefined) {
    return this.tenant.tx
      .select(postColumns)
      .from(budgetReservations)
      .innerJoin(agentJobs, eq(agentJobs.id, budgetReservations.jobId))
      .leftJoin(socialAccounts, eq(socialAccounts.id, budgetReservations.accountId))
      .leftJoin(postedComments, eq(postedComments.jobId, budgetReservations.jobId))
      .where(where);
  }

  /** One page, newest first by default. */
  async list(query: OutreachQuery): Promise<OutreachPage> {
    const where: SQL[] = [hasPlatform];
    if (query.state) where.push(inArray(postState, query.state));
    if (query.accountId) where.push(eq(budgetReservations.accountId, query.accountId));
    const { rows, total } = await readPage(this.tenant.tx, query, {
      where: and(...where),
      sort: outreachSort,
      id: budgetReservations.id,
      rows: async (filters, page) =>
        (await this.tenant.tx
          .select({ ...postColumns, total: totalOver() })
          .from(budgetReservations)
          .innerJoin(agentJobs, eq(agentJobs.id, budgetReservations.jobId))
          .leftJoin(socialAccounts, eq(socialAccounts.id, budgetReservations.accountId))
          .leftJoin(postedComments, eq(postedComments.jobId, budgetReservations.jobId))
          .where(filters)
          .orderBy(...page.orderBy)
          .limit(page.limit)
          .offset(page.offset)) as (PostRow & { total: number })[],
      count: async (filters) => {
        // The joins `postState` reads; the account join changes no count.
        const [row] = await this.tenant.tx
          .select({ n: count() })
          .from(budgetReservations)
          .innerJoin(agentJobs, eq(agentJobs.id, budgetReservations.jobId))
          .leftJoin(postedComments, eq(postedComments.jobId, budgetReservations.jobId))
          .where(filters);
        return row?.n ?? 0;
      },
    });
    return { items: rows.flatMap((row) => toPost(row) ?? []), total, page: query.page, perPage: query.perPage };
  }

  private async post(jobId: string): Promise<PostRow | null> {
    const [row] = (await this.select(eq(budgetReservations.jobId, jobId))) as PostRow[];
    return row ?? null;
  }

  /** Verifications of these writes, newest first. */
  private async verifications(writeJobIds: readonly string[]) {
    if (writeJobIds.length === 0) return [];
    return this.tenant.tx
      .select({
        id: agentJobs.id,
        parentJobId: agentJobs.parentJobId,
        state: agentJobs.state,
        rest: agentRests,
        output: agentJobs.output,
        observedUrl: agentJobs.observedUrl,
        finishedAt: agentJobs.finishedAt,
      })
      .from(agentJobs)
      .leftJoin(agentRests, eq(agentRests.agentId, agentJobs.agentId))
      .where(and(eq(agentJobs.kind, 'verify.comment'), inArray(agentJobs.parentJobId, [...writeJobIds])))
      .orderBy(desc(agentJobs.createdAt));
  }

  /**
   * "Not posted" needs proof: the write's latest finished check found nothing and finished after
   * the write's last sign of life. An older check that found nothing proves nothing once a newer one ran.
   */
  private static provesNotPosted(
    checks: readonly { parentJobId: string | null; state: string; output: unknown; finishedAt: Date | null }[],
    write: { id: string; lastHeartbeatAt: Date | null; startedAt: Date | null },
  ): boolean {
    const latest = checks
      .filter((c) => c.parentJobId === write.id && c.state === 'succeeded' && c.finishedAt !== null)
      .reduce<(typeof checks)[number] | null>((best, c) => (best === null || c.finishedAt! > best.finishedAt! ? c : best), null);
    if (!latest?.finishedAt) return false;
    const output = VerifyCommentOutput.safeParse(latest.output);
    const lastSign = write.lastHeartbeatAt ?? write.startedAt;
    return output.success && !output.data.found && (lastSign === null || latest.finishedAt > lastSign);
  }

  /** Writes still `unknown` (not resolved yet), oldest first, at most `UNKNOWN_LIST_LIMIT`. */
  async unknown(): Promise<UnknownPostList> {
    const rows = (await this.select(sql`${postState} = 'unknown'`)
      .orderBy(asc(budgetReservations.createdAt), asc(budgetReservations.id))
      .limit(UNKNOWN_LIST_LIMIT)) as PostRow[];
    const ids = rows.map((r) => r.job.id);
    const checks = await this.verifications(ids);
    const files =
      ids.length === 0
        ? []
        : await this.tenant.tx
            .select({ id: artifacts.id, contentType: artifacts.contentType, jobId: artifacts.jobId, parentJobId: agentJobs.parentJobId })
            .from(artifacts)
            .innerJoin(agentJobs, eq(agentJobs.id, artifacts.jobId))
            .where(sql`${artifacts.jobId} in ${ids} or ${agentJobs.parentJobId} in ${ids}`)
            .orderBy(asc(artifacts.createdAt));
    return UnknownPostList.parse({
      items: rows.flatMap((row) => {
        const post = toPost(row);
        if (!post) return [];
        const mine = checks.filter((c) => c.parentJobId === row.job.id);
        const latest = mine[0];
        const latestVerify = latest
          ? {
              jobId: latest.id,
              state: JobState.parse(latest.state),
              found: latest.state === 'succeeded' ? (VerifyCommentOutput.safeParse(latest.output).data?.found ?? null) : null,
              commentUrl: VerifyCommentOutput.safeParse(latest.output).data?.commentUrl ?? latest.observedUrl,
              finishedAt: latest.finishedAt?.toISOString() ?? null,
            }
          : null;
        // By the clock of the machine's rest, not by the posting clock: the check waits in the job queue.
        const opensAt = latest?.state === 'queued' && latest.rest ? restOpensAt(latest.rest, row.reservation.accountId) : null;
        return {
          post,
          lastHeartbeatAt: row.job.lastHeartbeatAt?.toISOString() ?? null,
          latestVerify,
          artifacts: files
            .filter((f) => f.jobId === row.job.id || f.parentJobId === row.job.id)
            .map((f) => ({ id: f.id, contentType: f.contentType, jobId: f.jobId })),
          canMarkNotPosted: OutreachPosts.provesNotPosted(mine, row.job),
          checkWaitsUntil: opensAt && opensAt > new Date() ? opensAt.toISOString() : null,
        };
      }),
    });
  }

  /**
   * The unknown write, locked, with its slot and its lead (also locked); 409 once it is resolved.
   * `superseded`: another attempt of the lead posted meanwhile, so this one only settles its own
   * slot (and, posted, a second comment on the page).
   */
  private async unresolved(jobId: string): Promise<{ row: PostRow; lead: LeadRow; superseded: boolean }> {
    const tx = this.tenant.tx;
    const [job] = await tx.select({ kind: agentJobs.kind, state: agentJobs.state }).from(agentJobs).where(eq(agentJobs.id, jobId)).for('update');
    const row = job?.kind === 'write.comment' ? await this.post(jobId) : null;
    if (!row) throw new HubHttpError(404, 'NOT_FOUND', 'No such post in this workspace');
    const [lead] = await tx.select().from(leads).where(eq(leads.id, row.reservation.leadId)).for('update');
    const current = lead?.postJobId === jobId && lead.status === 'unknown';
    const superseded = lead !== undefined && lead.postJobId !== jobId && (lead.status === 'posted' || lead.status === 'verified');
    if (row.state !== 'unknown' || !lead || (!current && !superseded)) {
      throw new HubHttpError(409, 'CONFLICT', 'The post is no longer unknown; reload');
    }
    return { row, lead, superseded };
  }

  /**
   * A person settles an `unknown` write. `posted`: proof like any other (`PostTracker.settlePosted`).
   * `not_posted`: only with a check proving it (else 409 `CONFLICT`); its open checks are
   * cancelled, the slot goes back and the lead gets a new attempt with a new slot (409
   * `BUDGET_EXHAUSTED` when there is none), unless another attempt posted meanwhile.
   */
  async resolve(actor: OutreachActor, jobId: string, input: ResolveUnknownInput): Promise<OutreachPost> {
    const { row, lead, superseded } = await this.unresolved(jobId);
    const r = row.reservation;
    let nextJobId: string | null = null;
    if (input.outcome === 'posted') {
      await this.tracker.settlePosted(jobId, { commentUrl: input.commentUrl ?? null, verified: false, kind: 'unknown_resolved', actor: actor.memberId });
    } else {
      if (!OutreachPosts.provesNotPosted(await this.verifications([jobId]), row.job)) {
        throw new HubHttpError(409, 'CONFLICT', 'No check after the last sign of life found the comment missing; verify first');
      }
      await this.jobs.cancelVerifies(jobId, RESOLVED);
      await this.budget.release(jobId);
      if (!superseded) {
        const attempt = lead.postAttempt + 1;
        const next = await this.budget.reserve({
          leadId: lead.id,
          itemId: r.itemId,
          postUrl: r.postUrl,
          authorKey: r.authorKey,
          text: r.text,
          accountId: r.accountId,
          attempt,
          approvedBy: r.approvedBy,
          // Already approved: with posting off on the machine it waits, and expires like any write.
          requireWrites: false,
        });
        nextJobId = next.jobId;
        await this.tracker.moveLead(lead, 'approved', 'unknown_resolved', { postAttempt: attempt, postJobId: next.jobId }, actor.memberId);
      }
    }
    await recordAudit(this.tenant.tx, {
      workspaceId: this.tenant.workspaceId,
      actor: { type: 'user', id: actor.userId },
      action: 'outreach.unknown_resolved',
      target: jobId,
      metadata: { memberId: actor.memberId, leadId: lead.id, outcome: input.outcome, attempt: r.attempt, nextJobId },
    });
    await this.budget.changed();
    const result = await this.post(nextJobId ?? jobId);
    const post = result ? toPost(result) : null;
    if (!post) throw new HubHttpError(500, 'INTERNAL', 'The post could not be read back');
    return post;
  }

  /** Queues another check of an unknown write on the page; a check already waiting is enough. */
  async verify(actor: OutreachActor, jobId: string): Promise<void> {
    const { lead } = await this.unresolved(jobId);
    const queued = await this.jobs.verifyWrite(jobId);
    if (queued === null) {
      const open = (await this.verifications([jobId])).some((c) => ['queued', 'leased', 'started'].includes(c.state));
      if (!open) throw new HubHttpError(409, 'AGENT_OFFLINE', 'The agent that ran the write is gone; resolve it by hand');
    }
    await recordAudit(this.tenant.tx, {
      workspaceId: this.tenant.workspaceId,
      actor: { type: 'user', id: actor.userId },
      action: 'outreach.verify_requested',
      target: jobId,
      metadata: { memberId: actor.memberId, leadId: lead.id, verifyJobId: queued },
    });
    await this.budget.changed();
  }
}
