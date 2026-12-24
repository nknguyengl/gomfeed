import { Inject, Injectable } from '@nestjs/common';
import { JobKind } from '@gomfeed/contracts';
import { and, inArray, lte, or, isNull, eq, sql, lt } from 'drizzle-orm';
import type pg from 'pg';
import { recordAudit } from '../../../platform/audit.ts';
import type { ScheduleContext } from '../../../platform/jobs.ts';
import type { Logger } from '../../../platform/logger.ts';
import { APP_POOL } from '../../../platform/nest/db-tokens.ts';
import { notify } from '../../../platform/nest/notify-hub.ts';
import { signal } from '../../../platform/signals.ts';
import { TenantTx } from '../../../platform/nest/tenant-transaction.ts';
import { LOGGER } from '../../../platform/nest/tokens.ts';
import { expiredLeaseAction, OFFLINE_AFTER_SECONDS, OFFLINE_ALERT_AFTER_MINUTES, requeueDelaySeconds } from '../domain/agent-rules.ts';
import { agentJobs, agents } from '../schema.ts';
import { AgentAccess } from './agent-access.ts';
import { AgentJobsService } from './agent-jobs.ts';
import { AgentRests } from './agent-rests.ts';

export interface ReapSummary {
  requeued: number;
  cancelled: number;
  unknown: number;
  failed: number;
  offline: number;
  /** Agents announced to members because writes wait on them (once per absence). */
  offlineAlerts: number;
  /** Queued writes cancelled because they waited too long past their slot. */
  expired: number;
}

/**
 * Runs every minute (pg-boss schedule, one tick across all hub processes). Per workspace, in its
 * own tenant transaction: jobs whose lease ran out are queued again under their account's current
 * assignment, cancelled (stop requested, account deleted or unassigned, agent revoked), failed, or
 * (a write that started) marked `unknown` and verified; agents not heard from for two minutes are
 * announced offline once; members are alerted, once per absence, about each account whose
 * comments wait on an agent gone for `OFFLINE_ALERT_AFTER_MINUTES`; queued writes past their
 * deadline (the hooks say which) are cancelled.
 */
@Injectable()
export class AgentReaper {
  constructor(
    @Inject(APP_POOL) private readonly pool: pg.Pool,
    @Inject(LOGGER) private readonly logger: Logger,
    private readonly tenant: TenantTx,
    private readonly jobs: AgentJobsService,
    private readonly access: AgentAccess,
    private readonly rests: AgentRests,
  ) {}

  /** Without a context (tests, manual runs) each workspace gets a short transaction on the app pool. */
  async reap(context?: ScheduleContext): Promise<ReapSummary> {
    const withTenant: ScheduleContext['withTenant'] =
      context?.withTenant ?? ((workspaceId, fn) => this.access.inTenant(workspaceId, () => fn(this.tenant.tx)));
    // better-auth's organization table has no RLS; it is the list of workspaces (deleted ones are gone).
    const { rows } = await this.pool.query<{ id: string }>('select id from organization where deleted_at is null order by id');
    const total: ReapSummary = { requeued: 0, cancelled: 0, unknown: 0, failed: 0, offline: 0, offlineAlerts: 0, expired: 0 };
    for (const { id } of rows) {
      try {
        const summary = await withTenant(id, () => this.reapWorkspace());
        for (const key of Object.keys(total) as (keyof ReapSummary)[]) total[key] += summary[key];
      } catch (err) {
        this.logger.error({ err, workspaceId: id }, 'agent reaper failed for a workspace');
      }
    }
    return total;
  }

  private async reapWorkspace(): Promise<ReapSummary> {
    const tx = this.tenant.tx;
    const workspaceId = this.tenant.workspaceId;
    const summary: ReapSummary = { requeued: 0, cancelled: 0, unknown: 0, failed: 0, offline: 0, offlineAlerts: 0, expired: 0 };

    const expired = await tx
      .select()
      .from(agentJobs)
      .where(and(inArray(agentJobs.state, ['leased', 'started']), lte(agentJobs.leaseUntil, sql`now()`)))
      .for('update', { skipLocked: true });
    for (const job of expired) {
      const state = job.state === 'started' ? 'started' : 'leased';
      const action = expiredLeaseAction(JobKind.parse(job.kind), state, job.attempt);
      if (action === 'unknown') {
        await this.jobs.complete(job, 'unknown', {
          error: { code: 'WRITE_UNKNOWN', message: 'The lease ran out after the write started', retryable: false },
        });
        summary.unknown++;
        continue;
      }
      const next = await this.jobs.nextRun(job);
      if ('cancel' in next) {
        await this.jobs.cancel(job, next.cancel);
        summary.cancelled++;
      } else if (action === 'fail') {
        await this.jobs.complete(job, 'failed', {
          error: { code: 'LEASE_EXPIRED', message: 'The lease ran out too many times', retryable: false },
        });
        summary.failed++;
      } else {
        await this.jobs.requeue(job, next.requeue, requeueDelaySeconds(job.attempt, Math.random()));
        summary.requeued++;
      }
    }

    const gone = await tx
      .update(agents)
      .set({ online: false })
      .where(
        and(
          eq(agents.online, true),
          or(isNull(agents.lastSeenAt), lt(agents.lastSeenAt, sql`now() - make_interval(secs => ${OFFLINE_AFTER_SECONDS})`)),
        ),
      )
      .returning({ id: agents.id });
    for (const { id } of gone) {
      await notify(tx, { type: 'agent.status', workspaceId, agentId: id, status: 'offline' });
      await signal(tx, { kind: 'agent', workspaceId, agentId: id, status: 'offline' }, this.logger);
    }
    summary.offline = gone.length;
    summary.offlineAlerts = await this.alertWaitingWrites();
    summary.expired = await this.jobs.cancelExpiredWrites();
    await this.rests.prune();
    return summary;
  }

  private async alertWaitingWrites(): Promise<number> {
    const tx = this.tenant.tx;
    const workspaceId = this.tenant.workspaceId;
    const alerted = await tx
      .update(agents)
      .set({ offlineAlertedAt: sql`now()` })
      .where(
        and(
          lt(agents.lastSeenAt, sql`now() - make_interval(mins => ${OFFLINE_ALERT_AFTER_MINUTES})`),
          or(isNull(agents.offlineAlertedAt), lt(agents.offlineAlertedAt, agents.lastSeenAt)),
          sql`exists (select 1 from ${agentJobs} j where j.agent_id = ${agents.id} and j.kind = 'write.comment' and j.state = 'queued')`,
        ),
      )
      .returning({ id: agents.id, lastSeenAt: agents.lastSeenAt });
    for (const agent of alerted) {
      const waiting = await tx
        .selectDistinct({ socialAccountId: agentJobs.socialAccountId })
        .from(agentJobs)
        .where(and(eq(agentJobs.agentId, agent.id), eq(agentJobs.kind, 'write.comment'), eq(agentJobs.state, 'queued')));
      const accountIds = waiting.flatMap((w) => (w.socialAccountId ? [w.socialAccountId] : []));
      await recordAudit(tx, {
        workspaceId,
        actor: { type: 'system', id: 'reaper' },
        action: 'agent.offline_alerted',
        target: agent.id,
        metadata: { lastSeenAt: agent.lastSeenAt?.toISOString() ?? null, accountIds },
      });
      for (const accountId of accountIds) {
        await notify(tx, { type: 'account.alert', workspaceId, accountId, alert: 'agent_offline' });
      }
    }
    return alerted.length;
  }
}
