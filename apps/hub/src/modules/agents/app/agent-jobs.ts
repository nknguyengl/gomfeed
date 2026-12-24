import { Inject, Injectable } from '@nestjs/common';
import {
  AgentJobSummary,
  ErrorCode,
  Job,
  JOB_KINDS,
  JobKind,
  JobState,
  LEASE_SECONDS,
  VerifyCommentInput,
  isWriteKind,
  type AgentJobList,
  type AgentJobQuery,
  type JobError,
  type JobResult,
  type LeaseResponse,
} from '@gomfeed/contracts';
import { and, asc, count, desc, eq, getTableColumns, gt, inArray, isNotNull, isNull, lte, sql, type SQL } from 'drizzle-orm';
import { HubHttpError } from '../../../platform/nest/error-filter.ts';
import { notify } from '../../../platform/nest/notify-hub.ts';
import { TenantTx } from '../../../platform/nest/tenant-transaction.ts';
import { readPage, totalOver } from '../../../platform/paging.ts';
import { ARTIFACT_STORE, type ArtifactStore } from '../adapters/artifact-store.ts';
import { isTerminal, restOpensAt, retryDelaySeconds, shouldRetryFailure } from '../domain/agent-rules.ts';
import { agentJobs, agentProfiles, agents, artifacts } from '../schema.ts';
import { AgentHooks, type FinishedJob } from './agent-hooks.ts';
import { AgentRests, isResting } from './agent-rests.ts';

export interface EnqueueJob {
  kind: JobKind;
  input: unknown;
  agentId: string;
  profile: string;
  socialAccountId?: string | null;
  traceId?: string | null;
  parentJobId?: string | null;
  /** Not run before this instant (default: now). */
  notBefore?: Date;
}

type JobRow = typeof agentJobs.$inferSelect;

export interface JobTarget {
  agentId: string;
  profile: string;
}

/** What happens to a job whose run ended without a result to record: run again there, or stop. */
export type NextRun = { requeue: JobTarget } | { cancel: JobError };

const LIVE_STATES = ['leased', 'started'] as const;
/** Write jobs refused or deferred at claim time in a row before `claim` gives up until the next poll. */
const CLAIM_ADMISSION_TRIES = 20;
export const OPEN_STATES = ['queued', 'leased', 'started'];
const stopError = (code: JobError['code'], message: string): JobError => ({ code, message, retryable: false });

/**
 * SET clause over open jobs: those in `cancelStates` are cancelled with `error`, the others keep
 * running and are asked to stop. By default a leased job is cancelled too: it has not touched the
 * platform yet.
 */
function stopOpen(error: JobError, cancelStates: readonly ('queued' | 'leased')[] = ['queued', 'leased']) {
  const cancels = inArray(agentJobs.state, [...cancelStates]);
  return {
    state: sql`case when ${cancels} then 'cancelled' else ${agentJobs.state} end`,
    leaseUntil: sql`case when ${cancels} then null else ${agentJobs.leaseUntil} end`,
    finishedAt: sql`case when ${cancels} then now() else ${agentJobs.finishedAt} end`,
    error: sql`case when ${cancels} then ${JSON.stringify(error)}::jsonb else ${agentJobs.error} end`,
    cancelRequested: sql`${agentJobs.cancelRequested} or not ${cancels}`,
    updatedAt: now(),
  };
}
/** What `stopped` needs of each row an UPDATE over open jobs changed. */
const STOPPED_COLUMNS = {
  id: agentJobs.id,
  agentId: agentJobs.agentId,
  state: agentJobs.state,
  kind: agentJobs.kind,
  socialAccountId: agentJobs.socialAccountId,
  error: agentJobs.error,
};
type StoppedRow = { id: string; agentId: string; state: string; kind: string; socialAccountId: string | null; error: JobRow['error'] };

const leaseUntilFromNow = () => sql`now() + make_interval(secs => ${LEASE_SECONDS})`;
const now = () => sql`now()`;

export const leaseExpired = (message = 'The job is not leased to this agent under this token') =>
  new HubHttpError(409, 'LEASE_EXPIRED', message);

/** Rows held by this agent under this token, with an unexpired lease. Timestamps are Postgres' clock. */
export function heldBy(agentId: string, jobId: string, leaseToken: string): SQL {
  return and(
    eq(agentJobs.id, jobId),
    eq(agentJobs.agentId, agentId),
    eq(agentJobs.leaseToken, leaseToken),
    gt(agentJobs.leaseUntil, now()),
    inArray(agentJobs.state, [...LIVE_STATES]),
  )!;
}

function summaryError(error: JobRow['error'], withMessage: boolean): AgentJobSummary['error'] {
  if (!error) return null;
  const code = ErrorCode.safeParse(error.code);
  return { code: code.success ? code.data : 'INTERNAL', message: withMessage ? String(error.message ?? '') : '' };
}

/**
 * The columns of `AgentJobSummary`. `input` and `output` stay in the database: `rowCount` is how many
 * rows a succeeded `read.feed` brought back, counted there.
 */
const summaryColumns = {
  id: agentJobs.id,
  kind: agentJobs.kind,
  state: agentJobs.state,
  agentId: agentJobs.agentId,
  profile: agentJobs.profile,
  socialAccountId: agentJobs.socialAccountId,
  attempt: agentJobs.attempt,
  error: agentJobs.error,
  rowCount: sql<number | null>`case when ${agentJobs.kind} = 'read.feed' and ${agentJobs.state} = 'succeeded' and jsonb_typeof(${agentJobs.output}->'rows') = 'array'
    then jsonb_array_length(${agentJobs.output}->'rows') end`,
  createdAt: agentJobs.createdAt,
  finishedAt: agentJobs.finishedAt,
};

/**
 * The agent job queue of the current workspace. Every method runs in the caller's tenant
 * transaction (`TenantTx`); state changes are fenced by conditional UPDATEs on the lessee, the
 * lease token and `lease_until > now()`, so a stale or foreign agent gets 409 and changes nothing.
 */
@Injectable()
export class AgentJobsService {
  constructor(
    private readonly tenant: TenantTx,
    private readonly hooks: AgentHooks,
    private readonly rests: AgentRests,
    @Inject(ARTIFACT_STORE) private readonly store: Pick<ArtifactStore, 'receivesUploads'>,
  ) {}

  /**
   * The agent exists, is not revoked and declared `profile` at enrollment; 400 otherwise. The agent
   * row is read `FOR SHARE`, so a concurrent revoke waits for this transaction and then sees (and
   * cancels or releases) whatever it assigned; a revoke that committed first makes this fail.
   */
  async assertAssignable(agentId: string, profile: string): Promise<void> {
    if (!(await this.isAssignable(agentId, profile, true))) {
      throw new HubHttpError(400, 'BAD_INPUT', 'No active agent with that profile in this workspace');
    }
  }

  /**
   * The profile names of an active agent, by name, with the agent share-locked as
   * `assertAssignable` does; null when there is no active agent with that id in the workspace.
   */
  async assignableProfiles(agentId: string): Promise<string[] | null> {
    const tx = this.tenant.tx;
    const [agent] = await tx
      .select({ id: agents.id })
      .from(agents)
      .where(and(eq(agents.id, agentId), isNull(agents.revokedAt)))
      .for('share');
    if (!agent) return null;
    const rows = await tx.select({ name: agentProfiles.name }).from(agentProfiles).where(eq(agentProfiles.agentId, agentId)).orderBy(asc(agentProfiles.name));
    return rows.map((row) => row.name);
  }

  /**
   * Without the lock for callers that already hold job rows (reaper, results): taking the agent
   * lock after a job lock would deadlock against revoke, which locks in the opposite order. Those
   * callers stay correct because every context change (revoke, reassign, delete) updates all open
   * jobs of its scope in one statement, which re-evaluates the row they leave behind.
   */
  private async isAssignable(agentId: string, profile: string, lock: boolean): Promise<boolean> {
    const query = this.tenant.tx
      .select({ agentId: agents.id })
      .from(agents)
      .innerJoin(agentProfiles, and(eq(agentProfiles.agentId, agents.id), eq(agentProfiles.name, profile)))
      .where(and(eq(agents.id, agentId), isNull(agents.revokedAt)))
      .limit(1);
    const [row] = lock ? await query.for('share', { of: agents }) : await query;
    return row !== undefined;
  }

  /** Queue a job for one (agent, profile) and wake that agent's long-poll on commit. */
  async enqueue(request: EnqueueJob): Promise<string> {
    const input = JOB_KINDS[request.kind].input.safeParse(request.input);
    if (!input.success) throw new HubHttpError(400, 'BAD_INPUT', `Input does not match ${request.kind}`);
    await this.assertAssignable(request.agentId, request.profile);
    return this.insertJob(request, input.data);
  }

  private async insertJob(request: EnqueueJob, input: unknown): Promise<string> {
    const tx = this.tenant.tx;
    const [row] = await tx
      .insert(agentJobs)
      .values({
        workspaceId: this.tenant.workspaceId,
        kind: request.kind,
        input,
        agentId: request.agentId,
        profile: request.profile,
        socialAccountId: request.socialAccountId ?? null,
        traceId: request.traceId ?? null,
        parentJobId: request.parentJobId ?? null,
        ...(request.notBefore && { notBefore: request.notBefore }),
      })
      .returning({ id: agentJobs.id });
    await this.announce(request.agentId, row!.id);
    return row!.id;
  }

  private announce(agentId: string, jobId: string): Promise<void> {
    return notify(this.tenant.tx, { type: 'agent.job', workspaceId: this.tenant.workspaceId, agentId, jobId });
  }

  /**
   * Lease the agent's next ready job: oldest `not_before` first, skipping rows another
   * transaction holds, accounts that already have a running job and accounts locked after a
   * checkpoint (their jobs wait for the lock to end). Null when none is ready, and always null for
   * a resting agent or a revoked one (a long-poll authenticated before the revoke may still claim). A write the
   * hooks refuse (`admitWrite`) is cancelled, one they defer goes back to waiting, and the next
   * job is tried.
   */
  async claim(agentId: string): Promise<Job | null> {
    for (let i = 0; i < CLAIM_ADMISSION_TRIES; i++) {
      const next = await this.claimNext(agentId);
      if (next !== 'not_admitted') return next;
    }
    return null;
  }

  private async claimNext(agentId: string): Promise<Job | null | 'not_admitted'> {
    const tx = this.tenant.tx;
    // Two statements on purpose: inside `UPDATE ... WHERE id IN (SELECT ... LIMIT 1 FOR UPDATE SKIP
    // LOCKED)` Postgres may evaluate the subquery more than once and lease several rows at once.
    // The row locked here stays locked until the transaction ends.
    const [next] = await tx
      .select()
      .from(agentJobs)
      .where(
        and(
          eq(agentJobs.agentId, agentId),
          eq(agentJobs.state, 'queued'),
          lte(agentJobs.notBefore, now()),
          // A comment waits, queued, while the machine's owner has posting turned off; a reply
          // check waits for an agent that said it runs one (an older agent would refuse it).
          sql`exists (select 1 from agents a where a.id = ${agentJobs.agentId} and a.revoked_at is null
            and (a.writes or ${agentJobs.kind} <> 'write.comment')
            and (${agentJobs.kind} <> 'read.replies' or 'read.replies' = any(a.kinds)))`,
          sql`not ${isResting(agentId)}`,
          sql`(${agentJobs.socialAccountId} is null or (
            not exists (
              select 1 from agent_jobs running
              where running.social_account_id = ${agentJobs.socialAccountId} and running.state in ('leased', 'started'))
            and not exists (
              select 1 from account_health health
              where health.social_account_id = ${agentJobs.socialAccountId} and health.locked_until > now())))`,
        ),
      )
      .orderBy(agentJobs.notBefore, agentJobs.createdAt)
      .limit(1)
      .for('update', { skipLocked: true });
    if (!next) return null;
    const opensAt = await this.opensAfterRest(agentId, next.socialAccountId);
    if (opensAt) {
      await tx.update(agentJobs).set({ notBefore: opensAt, updatedAt: now() }).where(eq(agentJobs.id, next.id));
      return 'not_admitted';
    }
    const kind = JobKind.safeParse(next.kind);
    if (kind.success && isWriteKind(kind.data)) {
      const admission = await this.hooks.admitWrite({ id: next.id, kind: kind.data, socialAccountId: next.socialAccountId });
      if (admission && 'refuse' in admission) {
        await this.cancel(next, admission.refuse);
        return 'not_admitted';
      }
      if (admission) {
        await tx.update(agentJobs).set({ notBefore: admission.defer, updatedAt: now() }).where(eq(agentJobs.id, next.id));
        return 'not_admitted';
      }
    }
    const [row] = await tx
      .update(agentJobs)
      .set({
        state: 'leased',
        attempt: sql`${agentJobs.attempt} + 1`,
        leaseToken: sql`gen_random_uuid()`,
        leaseUntil: leaseUntilFromNow(),
        updatedAt: now(),
      })
      .where(eq(agentJobs.id, next.id))
      .returning();
    if (!row) return null;
    const job = Job.safeParse({
      id: row.id,
      kind: row.kind,
      attempt: row.attempt,
      leaseToken: row.leaseToken,
      leaseUntil: row.leaseUntil?.toISOString(),
      profile: row.profile,
      traceId: row.traceId,
      input: row.input,
    });
    if (job.success) return job.data;
    // A row that no longer matches the protocol (bad input written by an older hub) can never
    // run; fail it instead of handing it out on every poll.
    await this.complete(row, 'failed', {
      error: { code: 'BAD_INPUT', message: 'Stored job does not match the protocol', retryable: false },
    });
    return null;
  }

  /** When the account's jobs may start after a rest of the agent; null when they may start now. */
  private async opensAfterRest(agentId: string, socialAccountId: string | null): Promise<Date | null> {
    if (!socialAccountId) return null;
    const rest = await this.rests.of(agentId);
    const opensAt = rest && restOpensAt(rest, socialAccountId);
    return opensAt && opensAt > new Date() ? opensAt : null;
  }

  /** The agent begins executing; a write job may touch the platform only after this answers 2xx. */
  async start(agentId: string, jobId: string, leaseToken: string): Promise<LeaseResponse> {
    return this.extend(agentId, jobId, leaseToken, true);
  }

  async heartbeat(agentId: string, jobId: string, leaseToken: string): Promise<LeaseResponse> {
    return this.extend(agentId, jobId, leaseToken, false);
  }

  private async extend(agentId: string, jobId: string, leaseToken: string, starting: boolean): Promise<LeaseResponse> {
    // Wall-clock time: a check that finished after this sign of life proves more than the
    // transaction start would.
    const lease = { leaseUntil: leaseUntilFromNow(), lastHeartbeatAt: sql`clock_timestamp()`, updatedAt: now() };
    const [row] = await this.tenant.tx
      .update(agentJobs)
      .set(starting ? { ...lease, state: 'started', startedAt: sql`coalesce(${agentJobs.startedAt}, now())` } : lease)
      .where(heldBy(agentId, jobId, leaseToken))
      .returning({
        leaseUntil: agentJobs.leaseUntil,
        cancel: agentJobs.cancelRequested,
        kind: agentJobs.kind,
        socialAccountId: agentJobs.socialAccountId,
      });
    if (!row?.leaseUntil) throw leaseExpired();
    if (starting) await this.hooks.jobStarted({ id: jobId, kind: JobKind.parse(row.kind), socialAccountId: row.socialAccountId });
    return { leaseUntil: row.leaseUntil.toISOString(), cancel: row.cancel };
  }

  /**
   * Record the outcome of the current attempt. A resend for a job already finished under the same
   * lease token is acknowledged without change, so an agent can replay its journal safely. A
   * failure is run again instead when the job was asked to stop because its account moved to
   * another profile, or when the agent marks it retryable (reads only).
   */
  async finish(agentId: string, jobId: string, result: JobResult): Promise<void> {
    const tx = this.tenant.tx;
    const [job] = await tx
      .select({ ...getTableColumns(agentJobs), live: sql<boolean>`${agentJobs.leaseUntil} > now()` })
      .from(agentJobs)
      .where(and(eq(agentJobs.id, jobId), eq(agentJobs.agentId, agentId)))
      .for('update');
    if (!job || job.leaseToken !== result.leaseToken) throw leaseExpired();
    const state = JobState.parse(job.state);
    const kind = JobKind.parse(job.kind);
    if (state === 'unknown' && isWriteKind(kind) && result.status !== 'unknown') {
      await this.settleUnknown(job, kind, result);
      return;
    }
    if (isTerminal(state)) return;
    if (!job.live) throw leaseExpired();
    if (isWriteKind(kind) && state !== 'started' && result.status !== 'failed') {
      throw leaseExpired('A write job reports success or an unknown outcome only after start');
    }

    const output = this.parseOutput(kind, result);
    await this.assertArtifacts(jobId, result.artifacts);
    if (result.status === 'failed') {
      // A write that started may have posted; it is never run again.
      const released = job.cancelRequested && (!isWriteKind(kind) || state !== 'started');
      if (released || shouldRetryFailure(kind, result.error.retryable, job.attempt)) {
        const next = await this.nextRun(job);
        if ('cancel' in next) await this.cancel(job, next.cancel);
        else await this.requeue(job, next.requeue, released ? 0 : retryDelaySeconds(job.attempt), result.error);
        return;
      }
    }
    await this.complete(job, result.status, {
      output,
      error: result.status === 'succeeded' ? null : result.error,
      observedUrl: result.observedUrl,
    });
  }

  private parseOutput(kind: JobKind, result: JobResult): unknown {
    if (result.status !== 'succeeded') return null;
    const parsed = JOB_KINDS[kind].output.safeParse(result.output);
    if (!parsed.success) throw new HubHttpError(422, 'BAD_INPUT', `Output does not match ${kind}`);
    return parsed.data;
  }

  /**
   * Every referenced artifact belongs to this job and, with the disk store, was uploaded. (With
   * S3 the bytes go straight to the bucket and the hub cannot tell.)
   */
  private async assertArtifacts(jobId: string, ids: readonly string[]): Promise<void> {
    if (ids.length === 0) return;
    const [found] = await this.tenant.tx
      .select({ n: count() })
      .from(artifacts)
      .where(
        and(
          eq(artifacts.jobId, jobId),
          inArray(artifacts.id, [...ids]),
          this.store.receivesUploads ? isNotNull(artifacts.uploadedAt) : undefined,
        ),
      );
    if ((found?.n ?? 0) !== new Set(ids).size) {
      throw new HubHttpError(422, 'BAD_INPUT', 'An artifact was not uploaded or does not belong to this job');
    }
  }

  /**
   * The real outcome of a write the reaper marked `unknown` (its lease ran out while the agent was
   * cut off) arrives under the attempt's lease token: record it and stop the verification, which
   * no longer has anything to find out. Account health already counted this run.
   */
  private async settleUnknown(job: JobRow, kind: JobKind, result: Extract<JobResult, { status: 'succeeded' | 'failed' }>): Promise<void> {
    const tx = this.tenant.tx;
    const output = this.parseOutput(kind, result);
    await this.assertArtifacts(job.id, result.artifacts);
    await tx
      .update(agentJobs)
      .set({
        state: result.status,
        output,
        error: result.status === 'succeeded' ? null : result.error,
        observedUrl: result.observedUrl ?? null,
        finishedAt: now(),
        updatedAt: now(),
      })
      .where(and(eq(agentJobs.id, job.id), eq(agentJobs.state, 'unknown')));
    const stopped = await tx
      .update(agentJobs)
      .set(stopOpen({ code: 'INTERRUPTED', message: 'The write reported its outcome', retryable: false }, ['queued']))
      .where(and(eq(agentJobs.parentJobId, job.id), inArray(agentJobs.state, OPEN_STATES)))
      .returning(STOPPED_COLUMNS);
    await this.stopped(stopped);
    await this.hooks.writeSettled({
      id: job.id,
      kind,
      state: result.status,
      agentId: job.agentId,
      socialAccountId: job.socialAccountId,
      output,
      error: result.status === 'succeeded' ? null : result.error,
    });
    await this.announce(job.agentId, job.id);
  }

  /** Announces jobs an UPDATE over open states changed, and tells the hooks which of them it cancelled. */
  private async stopped(rows: readonly StoppedRow[]): Promise<void> {
    for (const row of rows) {
      await this.announce(row.agentId, row.id);
      if (row.state !== 'cancelled' || !row.error) continue;
      const kind = JobKind.safeParse(row.kind);
      if (!kind.success) continue;
      const code = ErrorCode.safeParse(row.error.code);
      await this.hooks.jobCancelled({
        id: row.id,
        kind: kind.data,
        socialAccountId: row.socialAccountId,
        error: { code: code.success ? code.data : 'INTERNAL', message: String(row.error.message), retryable: false },
      });
    }
  }

  /**
   * Where a job whose run ended without a recordable result goes next. It follows its account's
   * current assignment; it is cancelled when the account was deleted or unassigned, when its
   * target agent is revoked, or when it was asked to stop and its assignment did not move (the
   * stop was meant for the job, not for the profile that ran it).
   */
  async nextRun(job: JobRow): Promise<NextRun> {
    let target: JobTarget = { agentId: job.agentId, profile: job.profile };
    if (job.socialAccountId) {
      const assignment = await this.hooks.accountAssignment(job.socialAccountId);
      if (assignment === 'deleted') return { cancel: stopError('NOT_FOUND', 'The social account was deleted') };
      if (assignment === 'unassigned') return { cancel: stopError('AGENT_OFFLINE', 'The social account is not assigned to an agent') };
      if (assignment) target = assignment;
    }
    const moved = target.agentId !== job.agentId || target.profile !== job.profile;
    if (job.cancelRequested && !moved) return { cancel: stopError('INTERRUPTED', 'The job was cancelled') };
    if (!(await this.isAssignable(target.agentId, target.profile, false))) {
      return { cancel: stopError('AGENT_OFFLINE', 'The agent of this job was revoked or lost the profile') };
    }
    return { requeue: target };
  }

  /** Back to `queued` on `target`; clearing the token fences the old lessee, the next claim issues a new one. */
  async requeue(job: JobRow, target: JobTarget, delaySeconds: number, lastError: JobError | null = null): Promise<void> {
    await this.tenant.tx
      .update(agentJobs)
      .set({
        state: 'queued',
        agentId: target.agentId,
        profile: target.profile,
        leaseToken: null,
        leaseUntil: null,
        startedAt: null,
        cancelRequested: false,
        error: lastError,
        notBefore: sql`now() + make_interval(secs => ${delaySeconds})`,
        updatedAt: now(),
      })
      .where(eq(agentJobs.id, job.id));
    await this.announce(target.agentId, job.id);
  }

  async cancel(job: JobRow, error: JobError): Promise<void> {
    await this.tenant.tx
      .update(agentJobs)
      .set({ state: 'cancelled', leaseUntil: null, finishedAt: now(), updatedAt: now(), error })
      .where(eq(agentJobs.id, job.id));
    await this.announce(job.agentId, job.id);
    await this.hooks.jobCancelled({ id: job.id, kind: JobKind.parse(job.kind), socialAccountId: job.socialAccountId, error });
  }

  /**
   * Move a job to a terminal state, tell the account hooks and the event stream, and queue the
   * verification of a write whose outcome is unknown.
   */
  async complete(
    job: JobRow,
    state: FinishedJob['state'],
    details: { output?: unknown; error?: JobError | null; observedUrl?: string | null },
  ): Promise<void> {
    const tx = this.tenant.tx;
    await tx
      .update(agentJobs)
      .set({
        state,
        output: details.output ?? null,
        error: details.error ?? null,
        observedUrl: details.observedUrl ?? null,
        finishedAt: now(),
        leaseUntil: null,
        updatedAt: now(),
      })
      .where(eq(agentJobs.id, job.id));
    const kind = JobKind.parse(job.kind);
    if (kind === 'write.comment' && state === 'unknown') await this.enqueueVerify(job);
    await this.hooks.jobFinished({
      id: job.id,
      kind,
      state,
      agentId: job.agentId,
      socialAccountId: job.socialAccountId,
      output: details.output ?? null,
      error: details.error ?? null,
    });
    await this.announce(job.agentId, job.id);
  }

  /**
   * Queue a check of a `write.comment` on the page (after it posted, or again for an `unknown`).
   * Null when the job is no write, or when a check of it is already open or cannot be routed.
   */
  async verifyWrite(writeJobId: string): Promise<string | null> {
    const [job] = await this.tenant.tx.select().from(agentJobs).where(eq(agentJobs.id, writeJobId));
    if (job?.kind !== 'write.comment') return null;
    const [open] = await this.tenant.tx
      .select({ id: agentJobs.id })
      .from(agentJobs)
      .where(and(eq(agentJobs.parentJobId, writeJobId), inArray(agentJobs.state, OPEN_STATES)))
      .limit(1);
    if (open) return null;
    return this.enqueueVerify(job);
  }

  /**
   * A `verify.comment` for the same post and account on the same profile. When that agent is gone
   * the write stays `unknown` for an operator to check by hand.
   */
  private async enqueueVerify(job: JobRow): Promise<string | null> {
    const input = VerifyCommentInput.safeParse(job.input);
    if (!input.success) return null;
    // Unlocked check: the caller holds the write's row lock (see `isAssignable`).
    if (!(await this.isAssignable(job.agentId, job.profile, false))) return null;
    const verify: VerifyCommentInput = {
      platform: input.data.platform,
      url: input.data.url,
      text: input.data.text,
      idempotencyKey: input.data.idempotencyKey,
      account: input.data.account,
    };
    return this.insertJob(
      {
        kind: 'verify.comment',
        input: verify,
        agentId: job.agentId,
        profile: job.profile,
        socialAccountId: job.socialAccountId,
        traceId: job.traceId,
        parentJobId: job.id,
      },
      verify,
    );
  }

  /**
   * Locks the open jobs of `scope` before one statement changes them all: running jobs first, then
   * the rest by id. A result holds its running job before it reaches the account's queued writes
   * (the checkpoint breaker), so a bulk change taking them in any other order could deadlock with it.
   */
  private async lockOpen(scope: SQL | undefined): Promise<SQL | undefined> {
    const open = and(scope, inArray(agentJobs.state, OPEN_STATES));
    await this.tenant.tx
      .select({ id: agentJobs.id })
      .from(agentJobs)
      .where(open)
      .orderBy(sql`${agentJobs.state} = 'queued'`, asc(agentJobs.id))
      .for('update');
    return open;
  }

  /**
   * The account moved to another assignment (or none). Queued jobs follow it, or are cancelled
   * when there is none; leased and started jobs are asked to stop (`cancel` on the next start or
   * heartbeat) and follow it once their run ends (see `nextRun`). One statement over every open
   * state, so a job the reaper or a result moves concurrently is re-evaluated in its new state.
   */
  async reroute(socialAccountId: string, assignment: JobTarget | null): Promise<void> {
    const queued = sql`${agentJobs.state} = 'queued'`;
    const stopRunning = { cancelRequested: sql`${agentJobs.cancelRequested} or ${agentJobs.state} in ('leased', 'started')` };
    const set = assignment
      ? {
          ...stopRunning,
          agentId: sql`case when ${queued} then ${assignment.agentId}::uuid else ${agentJobs.agentId} end`,
          profile: sql`case when ${queued} then ${assignment.profile} else ${agentJobs.profile} end`,
          updatedAt: now(),
        }
      : {
          ...stopRunning,
          state: sql`case when ${queued} then 'cancelled' else ${agentJobs.state} end`,
          finishedAt: sql`case when ${queued} then now() else ${agentJobs.finishedAt} end`,
          error: sql`case when ${queued} then ${JSON.stringify(stopError('AGENT_OFFLINE', 'The social account is not assigned to an agent'))}::jsonb else ${agentJobs.error} end`,
          updatedAt: now(),
        };
    const open = await this.lockOpen(eq(agentJobs.socialAccountId, socialAccountId));
    const changed = await this.tenant.tx
      .update(agentJobs)
      .set(set)
      .where(open)
      .returning(STOPPED_COLUMNS);
    await this.stopped(changed);
  }

  /**
   * Cancels a job that no agent has taken yet; false when it left `queued` meanwhile (an agent
   * leased it), which leaves it running. The caller closes what waited on it; the hooks hear of
   * the cancellation like any other.
   */
  async cancelQueued(jobId: string, error: JobError): Promise<boolean> {
    const [row] = await this.tenant.tx
      .update(agentJobs)
      .set({ state: 'cancelled', leaseUntil: null, finishedAt: now(), updatedAt: now(), error })
      .where(and(eq(agentJobs.id, jobId), eq(agentJobs.state, 'queued')))
      .returning(STOPPED_COLUMNS);
    if (!row) return false;
    await this.stopped([row]);
    return true;
  }

  /**
   * Stop work that has not reached the platform: queued and leased jobs are cancelled, started
   * ones are asked to stop (`cancel` on the next heartbeat) and left to the lease rules. One
   * statement, for the same reason as `reroute`. With `profiles`, only the agent's jobs on those.
   */
  async cancelOpen(filter: { agentId: string; profiles?: readonly string[] } | { socialAccountId: string }): Promise<void> {
    if ('agentId' in filter && filter.profiles?.length === 0) return;
    const owner =
      'agentId' in filter
        ? and(eq(agentJobs.agentId, filter.agentId), filter.profiles ? inArray(agentJobs.profile, [...filter.profiles]) : undefined)
        : eq(agentJobs.socialAccountId, filter.socialAccountId);
    const error =
      'socialAccountId' in filter
        ? stopError('NOT_FOUND', 'The social account was deleted')
        : filter.profiles
          ? stopError('NOT_FOUND', 'The profile was removed from the computer')
          : stopError('AGENT_OFFLINE', 'The agent was revoked');
    const open = await this.lockOpen(owner);
    const stopped = await this.tenant.tx
      .update(agentJobs)
      .set(stopOpen(error))
      .where(open)
      .returning(STOPPED_COLUMNS);
    await this.stopped(stopped);
  }

  /** Stops one job like `cancelOpen` (a started one is asked to stop); false when it is not open. */
  async cancelJob(jobId: string, error: JobError): Promise<boolean> {
    const stopped = await this.tenant.tx
      .update(agentJobs)
      .set(stopOpen(error))
      .where(and(eq(agentJobs.id, jobId), inArray(agentJobs.state, OPEN_STATES)))
      .returning(STOPPED_COLUMNS);
    await this.stopped(stopped);
    return stopped.length > 0;
  }

  /** Stops the open checks of a write like `cancelOpen` (a started one is asked to stop). */
  async cancelVerifies(writeJobId: string, error: JobError): Promise<void> {
    const stopped = await this.tenant.tx
      .update(agentJobs)
      .set(stopOpen(error))
      .where(and(eq(agentJobs.parentJobId, writeJobId), eq(agentJobs.kind, 'verify.comment'), inArray(agentJobs.state, OPEN_STATES)))
      .returning(STOPPED_COLUMNS);
    await this.stopped(stopped);
  }

  /** Cancels the queued writes the hooks report past their deadline; returns how many. */
  async cancelExpiredWrites(): Promise<number> {
    let cancelled = 0;
    for (const id of await this.hooks.expiredWrites()) {
      if (await this.cancelQueued(id, stopError('INTERRUPTED', 'The comment waited too long past its slot and was not posted'))) cancelled++;
    }
    return cancelled;
  }

  /**
   * Circuit breaker: the account must not post now. Its open `write.comment` jobs stop like in
   * `cancelOpen` (a started one is asked to stop); returns how many were cancelled outright.
   */
  async cancelWrites(socialAccountId: string, error: JobError): Promise<number> {
    const open = await this.lockOpen(and(eq(agentJobs.socialAccountId, socialAccountId), eq(agentJobs.kind, 'write.comment')));
    const stopped = await this.tenant.tx
      .update(agentJobs)
      .set(stopOpen(error))
      .where(open)
      .returning(STOPPED_COLUMNS);
    await this.stopped(stopped);
    return stopped.filter((row) => row.state === 'cancelled').length;
  }

  /**
   * One page of the workspace's whole job history, newest first by default. Without
   * `errorMessages`, a failed job carries its error code and an empty message.
   */
  async list(query: AgentJobQuery, { errorMessages }: { errorMessages: boolean }): Promise<AgentJobList> {
    const filters: SQL[] = [];
    if (query.state) filters.push(inArray(agentJobs.state, query.state));
    if (query.kind) filters.push(inArray(agentJobs.kind, query.kind));
    if (query.agentId) filters.push(eq(agentJobs.agentId, query.agentId));
    const tx = this.tenant.tx;
    const { rows, total } = await readPage(tx, query, {
      where: and(...filters),
      sort: { createdAt: agentJobs.createdAt, finishedAt: agentJobs.finishedAt },
      id: agentJobs.id,
      rows: (where, page) =>
        tx
          .select({ ...summaryColumns, total: totalOver() })
          .from(agentJobs)
          .where(where)
          .orderBy(...page.orderBy)
          .limit(page.limit)
          .offset(page.offset),
      count: async (where) => {
        const [row] = await tx.select({ n: count() }).from(agentJobs).where(where);
        return row?.n ?? 0;
      },
    });
    return {
      items: rows.map((row) =>
        AgentJobSummary.parse({
          id: row.id,
          kind: row.kind,
          state: row.state,
          agentId: row.agentId,
          profile: row.profile,
          socialAccountId: row.socialAccountId,
          attempt: row.attempt,
          error: summaryError(row.error, errorMessages),
          rowCount: row.rowCount,
          createdAt: row.createdAt.toISOString(),
          finishedAt: row.finishedAt?.toISOString() ?? null,
        }),
      ),
      total,
      page: query.page,
      perPage: query.perPage,
    };
  }
}
