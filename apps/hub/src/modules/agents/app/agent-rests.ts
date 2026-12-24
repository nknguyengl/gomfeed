import { Injectable } from '@nestjs/common';
import { eq, sql, type SQL, type SQLWrapper } from 'drizzle-orm';
import { recordAudit } from '../../../platform/audit.ts';
import { notify } from '../../../platform/nest/notify-hub.ts';
import { TenantTx } from '../../../platform/nest/tenant-transaction.ts';
import { AGENT_REST_HOURS, REST_KEPT_DAYS } from '../domain/agent-rules.ts';
import { agentRests } from '../schema.ts';

export type AgentRest = Pick<typeof agentRests.$inferSelect, 'restUntil' | 'clearedAt' | 'accounts'>;

/** SQL: the agent takes no job now. `agentId` is a column or a value. */
export const isResting = (agentId: SQLWrapper | string): SQL<boolean> =>
  sql<boolean>`exists (select 1 from agent_rests rest where rest.agent_id = ${agentId} and rest.cleared_at is null and rest.rest_until > now())`;

/**
 * The rest of a whole machine after several of its accounts were asked to verify themselves close
 * together: the platforms look at the machine, not at one login, so none of its accounts reads or
 * posts for a while. Kept in its own table: a job's result holds the job and account rows, while a
 * revoke or an assignment takes the agent row first, so writing `agents` here could deadlock.
 */
@Injectable()
export class AgentRests {
  constructor(private readonly tenant: TenantTx) {}

  /** The agent's current or last rest; null when it had none lately. */
  async of(agentId: string): Promise<AgentRest | null> {
    const [row] = await this.tenant.tx
      .select({ restUntil: agentRests.restUntil, clearedAt: agentRests.clearedAt, accounts: agentRests.accounts })
      .from(agentRests)
      .where(eq(agentRests.agentId, agentId));
    return row ?? null;
  }

  /**
   * One transaction at a time decides about an agent's rest: two checkpoints committing together
   * would otherwise not see each other. Taken after every row lock of the transaction, never before.
   */
  async lock(agentId: string): Promise<void> {
    await this.tenant.tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`agent-rest:${agentId}`}, 0))`);
  }

  /**
   * Starts a rest, or lengthens the one under way. Members are told once per rest, through the
   * account whose checkpoint started it. `accounts`: how many accounts were asked to verify.
   */
  async begin(agentId: string, accountId: string, accounts: number): Promise<void> {
    const tx = this.tenant.tx;
    const workspaceId = this.tenant.workspaceId;
    const underWay = sql`(r.cleared_at is null and r.rest_until > now())`;
    const result = await tx.execute<{ started: boolean; rest_until: Date }>(sql`
      insert into agent_rests as r (agent_id, workspace_id, rest_until, accounts)
      values (${agentId}, ${workspaceId}, now() + make_interval(hours => ${AGENT_REST_HOURS}), ${accounts})
      on conflict (agent_id) do update set
        started_at = case when ${underWay} then r.started_at else now() end,
        rest_until = case when ${underWay} then greatest(r.rest_until, excluded.rest_until) else excluded.rest_until end,
        accounts = case when ${underWay} then greatest(r.accounts, excluded.accounts) else excluded.accounts end,
        cleared_at = null
      returning r.started_at = now() as started, r.rest_until`);
    const row = result.rows[0];
    if (!row?.started) return;
    await recordAudit(tx, {
      workspaceId,
      actor: { type: 'system', id: 'circuit_breaker' },
      action: 'agent.rest_started',
      target: agentId,
      metadata: { restUntil: new Date(row.rest_until).toISOString(), accounts, accountId },
    });
    await notify(tx, { type: 'account.alert', workspaceId, accountId, alert: 'agent_resting' });
  }

  /** An admin ends the rest now; false when the agent is not resting. */
  async clear(agentId: string, actorUserId: string): Promise<boolean> {
    const tx = this.tenant.tx;
    const cleared = await tx
      .update(agentRests)
      .set({ clearedAt: sql`now()` })
      .where(sql`${agentRests.agentId} = ${agentId} and ${agentRests.clearedAt} is null and ${agentRests.restUntil} > now()`)
      .returning({ restUntil: agentRests.restUntil });
    if (!cleared[0]) return false;
    await recordAudit(tx, {
      workspaceId: this.tenant.workspaceId,
      actor: { type: 'user', id: actorUserId },
      action: 'agent.rest_cleared',
      target: agentId,
      metadata: { restUntil: cleared[0].restUntil.toISOString() },
    });
    return true;
  }

  /** Forgets rests that ended long enough ago to matter to nothing, also those of deleted agents. */
  async prune(): Promise<void> {
    await this.tenant.tx.execute(sql`
      delete from agent_rests where coalesce(cleared_at, rest_until) < now() - make_interval(days => ${REST_KEPT_DAYS})`);
  }
}
