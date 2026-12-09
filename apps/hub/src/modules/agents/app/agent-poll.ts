import { Inject, Injectable } from '@nestjs/common';
import type { AgentHello, HubEvent, Job, PollResponse } from '@gomfeed/contracts';
import { sql } from 'drizzle-orm';
import { filter, firstValueFrom, fromEvent, map, race, Subject, takeUntil, timer } from 'rxjs';
import { recordAudit } from '../../../platform/audit.ts';
import type { RuntimeConfig } from '../../../platform/config.ts';
import { HubHttpError } from '../../../platform/nest/error-filter.ts';
import { NotifyHub } from '../../../platform/nest/notify-hub.ts';
import { TenantTx } from '../../../platform/nest/tenant-transaction.ts';
import { HUB_CONFIG } from '../../../platform/nest/tokens.ts';
import { isOutdated } from '../domain/agent-rules.ts';
import { AgentAccess } from './agent-access.ts';
import { AgentJobsService } from './agent-jobs.ts';
import { AgentRegistry } from './agent-registry.ts';
import { sqlStateOf, UNIQUE_VIOLATION } from './sql-errors.ts';

export interface AgentPrincipal {
  workspaceId: string;
  agentId: string;
}

const draining = () => new HubHttpError(503, 'BUSY', 'Shutting down');

/** Claims tried in one go when another poll leases a job of the same account first. */
const CLAIM_TRIES = 3;

/** Events that may make a job claimable for this agent, or end its wait. */
const wakesAgent = (agentId: string) => (event: HubEvent) =>
  event.type === 'resync' ||
  (event.type === 'agent.job' && event.agentId === agentId) ||
  (event.type === 'agent.status' && event.agentId === agentId && event.status === 'revoked');

/**
 * The agent long-poll. No transaction and no pooled connection is held while it waits: it
 * subscribes to the workspace's events first, then claims in a short transaction, then waits, then
 * claims once more. Subscribing before the first claim means a job committed in between still
 * wakes the wait; the second claim is what actually hands it out. When the client goes away
 * (`gone` aborts) the wait ends and nothing is claimed: a job leased to a closed socket would sit
 * out its lease and burn an attempt.
 */
@Injectable()
export class AgentPoll {
  constructor(
    private readonly access: AgentAccess,
    private readonly jobs: AgentJobsService,
    private readonly registry: AgentRegistry,
    private readonly hub: NotifyHub,
    private readonly tenant: TenantTx,
    @Inject(HUB_CONFIG) private readonly config: Pick<RuntimeConfig, 'HUB_MIN_AGENT_VERSION'>,
  ) {}

  async poll(agent: AgentPrincipal, hello: AgentHello, gone: AbortSignal = new AbortController().signal): Promise<PollResponse> {
    if (this.hub.isDraining) throw draining();
    const minVersion = this.config.HUB_MIN_AGENT_VERSION;
    const { rotate } = await this.access.inTenant(agent.workspaceId, async () => {
      const touched = await this.registry.touch(agent.agentId, hello.version, hello.writes, hello.kinds ?? []);
      if (hello.updateFailure) await this.recordRollback(agent.agentId, hello.updateFailure);
      return touched;
    });
    const idle: PollResponse = { job: null, minVersion, rotate };

    const cancel = new Subject<void>();
    const outdated = isOutdated(hello.version, minVersion);
    const wake = this.wait(agent, hello.waitMs, cancel, outdated, gone);
    try {
      if (gone.aborted) return idle;
      // An outdated agent gets no work: it waits out the poll so it does not spin, then updates.
      if (outdated) {
        await wake;
        if (this.hub.isDraining) throw draining();
        return idle;
      }
      const first = await this.claim(agent);
      if (first) return { job: first, minVersion, rotate };
      await wake;
      if (this.hub.isDraining) throw draining();
      if (gone.aborted) return idle;
      return { job: await this.claim(agent), minVersion, rotate };
    } finally {
      cancel.next();
      cancel.complete();
    }
  }

  /**
   * The agent's launcher rolled back a version that failed to start. The agent repeats the report
   * until a poll succeeds, so a poll whose response was lost reports the same failure again: one
   * audit row per failure, keyed by the agent and the failure's `at`. Polls of one agent cannot
   * race past the check: `touch` has locked the agent's row until this transaction ends.
   */
  private async recordRollback(agentId: string, failure: NonNullable<AgentHello['updateFailure']>): Promise<void> {
    const tx = this.tenant.tx;
    const recorded = await tx.execute(sql`
      select 1 from audit_log
      where workspace_id = ${this.tenant.workspaceId} and action = 'agent.update_rolled_back'
        and target = ${agentId} and metadata->>'at' = ${failure.at}
      limit 1`);
    if (recorded.rows.length > 0) return;
    await recordAudit(tx, {
      workspaceId: this.tenant.workspaceId,
      actor: { type: 'agent', id: agentId },
      action: 'agent.update_rolled_back',
      target: agentId,
      metadata: { failedVersion: failure.version, reason: failure.reason, at: failure.at },
    });
  }

  /** Resolves on a wake-up event, after `ms`, on shutdown (the stream completes), on cancel, or when the client is gone. */
  private wait(agent: AgentPrincipal, ms: number, cancel: Subject<void>, timerOnly: boolean, gone: AbortSignal): Promise<unknown> {
    const events = this.hub.stream(agent.workspaceId).pipe(filter(timerOnly ? () => false : wakesAgent(agent.agentId)));
    const stop = race(cancel, fromEvent(gone, 'abort'));
    return firstValueFrom(race(events, timer(ms).pipe(map(() => null))).pipe(takeUntil(stop)), { defaultValue: null });
  }

  /**
   * Another poll of the same agent leasing a job of the same account first fails the claim on the
   * one-running-per-account index. That poll has committed by then, so a fresh claim skips the
   * account and can lease the next queued job.
   */
  private async claim(agent: AgentPrincipal): Promise<Job | null> {
    for (let tries = 1; ; tries++) {
      try {
        return await this.access.inTenant(agent.workspaceId, () => this.jobs.claim(agent.agentId));
      } catch (err) {
        if (sqlStateOf(err) !== UNIQUE_VIOLATION) throw err;
        if (tries >= CLAIM_TRIES) return null;
      }
    }
  }
}
