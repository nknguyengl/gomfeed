import { Injectable } from '@nestjs/common';
import { type JobError, type LeadEventKind, type LeadStatus, VerifyCommentOutput, WriteCommentOutput } from '@gomfeed/contracts';
import { and, eq, inArray, lt, ne, or, sql } from 'drizzle-orm';
import { recordAudit } from '../../../platform/audit.ts';
import { TenantTx } from '../../../platform/nest/tenant-transaction.ts';
import { SocialAccounts } from '../../accounts/index.ts';
import { accountHealth, socialAccounts } from '../../accounts/system.ts';
import { agentJobs, AgentJobsService, agentRests, AgentRests, restExcusesDelay, type CancelledJob, type FinishedJob, type JobRef, type WriteAdmission } from '../../agents/index.ts';
import { hasPermissionName } from '../../identity/index.ts';
import { canTransition, leads, updateLead, type LeadChanges, type LeadRow } from '../../leads/index.ts';
import { expiredSlotsBefore } from '../domain/slot-rules.ts';
import { budgetReservations, outreachAutoAccounts, outreachSettings, postedComments } from '../schema.ts';
import { WriteBudget } from './write-budget.ts';

const refusal = (code: JobError['code'], message: string): JobError => ({ code, message, retryable: false });
const refuse = (code: JobError['code'], message: string): WriteAdmission => ({ refuse: refusal(code, message) });

/** How a proof that an attempt posted came in, for the lead's history. */
export interface PostedEvidence {
  commentUrl: string | null;
  /** A check found it on the page. */
  verified: boolean;
  kind?: LeadEventKind;
  /** The member who resolved it by hand. */
  actor?: string | null;
  /**
   * The attempt itself did not post: the agent found a comment of the account already on the post
   * (`DUPLICATE`, an earlier attempt or one posted by hand). Its slot stays given back.
   */
  alreadyThere?: boolean;
}

/**
 * Follows every `write.comment` an approval queued, from the agent's hooks and in their tenant
 * transaction: the last checks before it is leased, its lead along the job's progress, its budget
 * slot (given back when it ends without posting) and the comments known to be on the page.
 */
@Injectable()
export class PostTracker {
  constructor(
    private readonly tenant: TenantTx,
    private readonly budget: WriteBudget,
    private readonly jobs: AgentJobsService,
    private readonly accounts: SocialAccounts,
    private readonly rests: AgentRests,
  ) {}

  /** A write of the agent still holds its slot: posted or not, nobody knows yet. */
  async holdsAgent(agentId: string): Promise<boolean> {
    const [held] = await this.tenant.tx
      .select({ id: budgetReservations.id })
      .from(budgetReservations)
      .innerJoin(agentJobs, eq(agentJobs.id, budgetReservations.jobId))
      .where(and(eq(agentJobs.agentId, agentId), eq(budgetReservations.state, 'held')))
      .limit(1);
    return held !== undefined;
  }

  private async reservationOf(jobId: string) {
    const [row] = await this.tenant.tx.select().from(budgetReservations).where(eq(budgetReservations.jobId, jobId));
    return row ?? null;
  }

  /** The lead whose latest attempt is `jobId`, locked; null when a newer attempt replaced it. */
  private async leadOf(jobId: string): Promise<LeadRow | null> {
    const [lead] = await this.tenant.tx.select().from(leads).where(eq(leads.postJobId, jobId)).for('update');
    return lead ?? null;
  }

  /** Moves the lead when its state machine allows it; false otherwise (it already moved on). */
  async moveLead(lead: LeadRow, to: LeadStatus, kind: LeadEventKind, changes: LeadChanges = {}, actor: string | null = null): Promise<boolean> {
    if (!canTransition(lead.status as LeadStatus, to)) return false;
    const row = await updateLead(this.tenant.tx, lead, { status: to, ...changes }, { kind, fromStatus: lead.status as LeadStatus, toStatus: to, actor });
    return row !== null;
  }

  /** Records the comment once per lead and per post; `verified` also stamps a known one. */
  async recordComment(jobId: string, commentUrl: string | null, verified: boolean): Promise<void> {
    const reservation = await this.reservationOf(jobId);
    if (!reservation) return;
    const tx = this.tenant.tx;
    await tx
      .insert(postedComments)
      .values({
        workspaceId: this.tenant.workspaceId,
        leadId: reservation.leadId,
        itemId: reservation.itemId,
        jobId,
        accountId: reservation.accountId,
        authorKey: reservation.authorKey,
        commentUrl,
        text: reservation.text,
        ...(verified && { verifiedAt: sql`now()` }),
      })
      .onConflictDoNothing();
    if (verified) {
      await tx
        .update(postedComments)
        .set({ verifiedAt: sql`coalesce(${postedComments.verifiedAt}, now())`, commentUrl: sql`coalesce(${postedComments.commentUrl}, ${commentUrl})` })
        .where(eq(postedComments.jobId, jobId));
    }
  }

  /**
   * Last checks before an agent takes a queued write: the account is not locked, whoever approved
   * may still post with it (auto-post: still on, and still the platform's auto account); any
   * failing cancels it. Then its timing, against the
   * account's writes that really started: outside the hours, too close to the last one or past the
   * hourly or daily limit, it waits for the next instant that fits (see `WriteBudget.dispatchAt`).
   * A write the hub did not queue through an approval passes.
   */
  async admitWrite(job: JobRef): Promise<WriteAdmission> {
    if (job.kind !== 'write.comment') return null;
    const reservation = await this.reservationOf(job.id);
    if (!reservation) return null;
    const tx = this.tenant.tx;
    const now = this.budget.now();
    const [account] = await tx
      .select({ platform: socialAccounts.platform, agentId: socialAccounts.agentId, lockedUntil: accountHealth.lockedUntil })
      .from(socialAccounts)
      .leftJoin(accountHealth, eq(accountHealth.socialAccountId, socialAccounts.id))
      .where(eq(socialAccounts.id, reservation.accountId));
    if (!account) return refuse('NOT_FOUND', 'The social account was deleted');
    if (account.lockedUntil && account.lockedUntil > now) return refuse('CHECKPOINT', 'The account is locked after a checkpoint');
    const rest = account.agentId ? await this.rests.of(account.agentId) : null;
    if (reservation.slotAt < expiredSlotsBefore(now) && !(rest && restExcusesDelay(rest, now))) return refuse('INTERRUPTED', 'The comment waited too long past its slot and was not posted');

    if (reservation.approvedBy === null) {
      const [auto] = await tx
        .select({ enabled: outreachSettings.autoPostEnabled })
        .from(outreachSettings)
        .innerJoin(outreachAutoAccounts, eq(outreachAutoAccounts.workspaceId, outreachSettings.workspaceId))
        .where(and(eq(outreachAutoAccounts.platform, account.platform), eq(outreachAutoAccounts.accountId, reservation.accountId)));
      if (!auto?.enabled) return refuse('FORBIDDEN', 'Auto-post was turned off for this account');
    } else {
      // better-auth's member table has no RLS: the workspace filter is explicit.
      const member = await tx.execute<{ userId: string; role: string }>(
        sql`select user_id as "userId", role from member where id = ${reservation.approvedBy} and organization_id = ${this.tenant.workspaceId}`,
      );
      const approver = member.rows[0];
      if (!approver || !hasPermissionName(approver.role, 'draft:approve')) {
        return refuse('FORBIDDEN', 'The member who approved may no longer approve posts');
      }
      const allowed = await this.accounts.postAccounts(
        { userId: approver.userId, memberId: reservation.approvedBy, admin: hasPermissionName(approver.role, 'socialAccount:manage') },
        reservation.accountId,
      );
      if (allowed.length === 0) return refuse('FORBIDDEN', 'The member who approved may no longer post with this account');
    }

    const deferTo = await this.budget.dispatchAt(reservation.accountId, job.id);
    return deferTo ? { defer: deferTo } : null;
  }

  /**
   * Queued writes whose slot passed `WRITE_EXPIRES_AFTER_HOURS` ago: the post is stale by now. Not
   * those a rest of their agent held back.
   */
  async expiredWrites(): Promise<string[]> {
    const now = this.budget.now();
    const rows = await this.tenant.tx
      .select({ jobId: budgetReservations.jobId, rest: agentRests })
      .from(budgetReservations)
      .innerJoin(agentJobs, eq(agentJobs.id, budgetReservations.jobId))
      .leftJoin(agentRests, eq(agentRests.agentId, agentJobs.agentId))
      .where(and(eq(budgetReservations.state, 'held'), eq(agentJobs.state, 'queued'), lt(budgetReservations.slotAt, expiredSlotsBefore(now))));
    return rows.filter((r) => !(r.rest && restExcusesDelay(r.rest, now))).map((r) => r.jobId);
  }

  async jobStarted(job: JobRef): Promise<void> {
    if (job.kind !== 'write.comment') return;
    const lead = await this.leadOf(job.id);
    if (lead?.status === 'approved' && (await this.moveLead(lead, 'dispatched', 'dispatched'))) await this.budget.changed();
  }

  /** The write never ran: its slot goes back, and its lead back to `drafted` (the approval is gone). */
  async jobCancelled(job: CancelledJob): Promise<void> {
    if (job.kind !== 'write.comment') return;
    await this.budget.release(job.id);
    const lead = await this.leadOf(job.id);
    if (lead?.status !== 'approved') return;
    await this.moveLead(lead, 'drafted', 'dispatch_cancelled', {
      approvedAccountId: null,
      approvedBy: null,
      approvedAt: null,
      ...(lead.assigneeMemberId !== null && { claimedAt: new Date() }),
    });
  }

  async jobFinished(job: FinishedJob): Promise<void> {
    if (job.kind === 'write.comment') await this.writeFinished(job);
    else if (job.kind === 'verify.comment' && job.state === 'succeeded') await this.verifyFinished(job);
  }

  private async writeFinished(job: FinishedJob): Promise<void> {
    if (!(await this.reservationOf(job.id))) return;
    if (job.state === 'succeeded') {
      const output = WriteCommentOutput.safeParse(job.output);
      await this.settlePosted(job.id, { commentUrl: output.success ? output.data.commentUrl : null, verified: false });
      await this.jobs.verifyWrite(job.id);
      return;
    }
    if (job.state === 'failed' && job.error?.code === 'DUPLICATE') {
      await this.budget.release(job.id);
      await this.settlePosted(job.id, { commentUrl: null, verified: false, alreadyThere: true });
      return;
    }
    const lead = await this.leadOf(job.id);
    if (job.state === 'failed') {
      await this.budget.release(job.id);
      if (lead) await this.moveLead(lead, 'failed', 'post_failed');
    } else {
      // It may have posted: the slot stays held until someone resolves it.
      if (lead) await this.moveLead(lead, 'unknown', 'post_unknown');
      await this.budget.changed();
    }
  }

  /** A check found the comment: it is on the page, whatever the write reported. */
  private async verifyFinished(job: FinishedJob): Promise<void> {
    const output = VerifyCommentOutput.safeParse(job.output);
    if (!output.success) return;
    const [verify] = await this.tenant.tx.select({ parentJobId: agentJobs.parentJobId }).from(agentJobs).where(eq(agentJobs.id, job.id));
    const writeJobId = verify?.parentJobId;
    if (!writeJobId || !(await this.reservationOf(writeJobId))) return;
    if (!output.data.found) {
      await this.budget.changed();
      return;
    }
    await this.settlePosted(writeJobId, { commentUrl: output.data.commentUrl, verified: true });
  }

  /**
   * The real outcome of an `unknown` write arrived late. It is evidence: posted, it settles like
   * any proof (`settlePosted`); not posted, its slot goes back and a lead still waiting on it fails
   * (unless the account's comment was already there, `DUPLICATE`: the lead is posted all the same).
   * A late failure never takes back a comment known to be on the page.
   */
  async writeSettled(job: FinishedJob): Promise<void> {
    if (job.kind !== 'write.comment' || !(await this.reservationOf(job.id))) return;
    if (job.state === 'failed') {
      await this.budget.release(job.id);
      if (job.error?.code === 'DUPLICATE') {
        await this.settlePosted(job.id, { commentUrl: null, verified: false, alreadyThere: true });
        return;
      }
      const lead = await this.leadOf(job.id);
      if (lead?.status === 'unknown') await this.moveLead(lead, 'failed', 'post_failed');
      return;
    }
    const output = WriteCommentOutput.safeParse(job.output);
    await this.settlePosted(job.id, { commentUrl: output.success ? output.data.commentUrl : null, verified: false });
  }

  /**
   * Proof that attempt `jobId` posted: from its own result, a late result, a check that found it,
   * or a person. It always wins, whatever happened since:
   * - its lead points back at it (its attempt count never goes down) and becomes `posted`
   *   (`verified` when a check found it), unless another attempt's comment is already known;
   * - the lead's other attempts that have not posted are cancelled (one already started is asked
   *   to stop), their slots go back;
   * - its slot counts as used again, even one given back earlier;
   * - when another attempt posted too, the post has two comments, which only a person can clean
   *   up: audited as `outreach.double_post`.
   * A comment that was already there (`alreadyThere`) settles the lead the same way and is recorded
   * (the author cooldown counts it), but its attempt's slot stays given back and it is no double post.
   */
  async settlePosted(jobId: string, evidence: PostedEvidence): Promise<void> {
    const reservation = await this.reservationOf(jobId);
    if (!reservation) return;
    const tx = this.tenant.tx;
    const kind = evidence.kind ?? 'posted';
    const actor = evidence.actor ?? null;
    const [locked] = await tx.select().from(leads).where(eq(leads.id, reservation.leadId)).for('update');
    let lead: LeadRow | null = locked ?? null;
    if (lead && (lead.postJobId === jobId || (lead.status !== 'posted' && lead.status !== 'verified'))) {
      // The lead points at this attempt first, so cancelling the others below does not move it.
      const changes: LeadChanges = { postJobId: jobId, postAttempt: Math.max(lead.postAttempt, reservation.attempt) };
      const to = canTransition(lead.status as LeadStatus, 'posted') ? 'posted' : null;
      lead = await updateLead(tx, lead, to ? { status: to, ...changes } : changes, to ? { kind, fromStatus: lead.status as LeadStatus, toStatus: to, actor } : null);
      if (lead && evidence.verified && lead.status === 'posted') {
        lead = await updateLead(tx, lead, { status: 'verified' }, { kind: 'verified', fromStatus: 'posted', toStatus: 'verified', actor });
      }
      const others = await tx
        .select({ jobId: budgetReservations.jobId })
        .from(budgetReservations)
        .where(and(eq(budgetReservations.leadId, reservation.leadId), eq(budgetReservations.state, 'held'), ne(budgetReservations.jobId, jobId)));
      for (const other of others) await this.jobs.cancelJob(other.jobId, refusal('INTERRUPTED', 'Another attempt of this lead posted'));
    }

    if (evidence.alreadyThere) {
      await this.recordComment(jobId, null, false);
      await this.budget.changed();
      return;
    }
    const counted = reservation.state === 'used' || reservation.state === 'extra';
    await this.budget.use(jobId);
    await this.recordComment(jobId, evidence.commentUrl, evidence.verified);
    if (counted) return;
    const posted = await tx
      .select({ jobId: budgetReservations.jobId })
      .from(budgetReservations)
      .where(
        and(
          or(eq(budgetReservations.leadId, reservation.leadId), eq(budgetReservations.itemId, reservation.itemId)),
          inArray(budgetReservations.state, ['used', 'extra']),
          ne(budgetReservations.jobId, jobId),
        ),
      );
    if (posted.length > 0) {
      await recordAudit(tx, {
        workspaceId: this.tenant.workspaceId,
        actor: { type: 'system', id: 'outreach' },
        action: 'outreach.double_post',
        target: reservation.leadId,
        metadata: { jobId, otherJobIds: posted.map((p) => p.jobId), commentUrl: evidence.commentUrl },
      });
    }
  }
}
