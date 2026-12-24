import { Inject, Injectable } from '@nestjs/common';
import {
  AgentIdentityResponse,
  AgentSummary,
  CliAuthorizationCreated,
  EnrollmentCreated,
  type AgentList,
  type AgentPage,
  type AgentQuery,
  type CreateCliAuthorizationInput,
  type JobKind,
} from '@gomfeed/contracts';
import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { recordAudit } from '../../../platform/audit.ts';
import type { RuntimeConfig } from '../../../platform/config.ts';
import { HubHttpError } from '../../../platform/nest/error-filter.ts';
import { pageInMemory, timeOf, type InMemorySort } from '../../../platform/paging.ts';
import { notify } from '../../../platform/nest/notify-hub.ts';
import { signal } from '../../../platform/signals.ts';
import { TenantTx } from '../../../platform/nest/tenant-transaction.ts';
import type { Logger } from '../../../platform/logger.ts';
import { HUB_CONFIG, LOGGER } from '../../../platform/nest/tokens.ts';
import { ARTIFACT_STORE, type ArtifactStore } from '../adapters/artifact-store.ts';
import { CLI_AUTHORIZATION_TTL_SECONDS, ENROLLMENT_TTL_SECONDS, isOutdated, ROTATE_AFTER_DAYS } from '../domain/agent-rules.ts';
import { agentCliAuthorizations, agentJobs, agentProfiles, agentRests, agents, artifacts, enrollmentTokens } from '../schema.ts';
import { AgentHooks } from './agent-hooks.ts';
import { AgentJobsService, OPEN_STATES } from './agent-jobs.ts';
import { AgentRests } from './agent-rests.ts';
import { hashCliLoginCode, hashDeviceSecret, hashEnrollmentToken, newCliLoginCode, newDeviceSecret, newEnrollmentToken } from './key-hashing.ts';

export type Actor = { type: 'user'; id: string } | { type: 'system'; id: null } | { type: 'agent'; id: string };

/** Quote for a POSIX shell: the hub URL comes from configuration, never from a request. */
const shellQuote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;

const agentSort: InMemorySort<AgentSummary, NonNullable<AgentQuery['sort']>['field']> = {
  id: (a) => a.id,
  lastSeenAt: (a) => timeOf(a.lastSeenAt),
  createdAt: (a) => timeOf(a.createdAt),
  hostname: (a) => a.hostname,
};

/** Agents of the current workspace: presence, enrollment, revocation and secret rotation. */
@Injectable()
export class AgentRegistry {
  constructor(
    private readonly tenant: TenantTx,
    private readonly jobs: AgentJobsService,
    private readonly hooks: AgentHooks,
    private readonly rests: AgentRests,
    @Inject(HUB_CONFIG) private readonly config: Pick<RuntimeConfig, 'BETTER_AUTH_URL' | 'HUB_MIN_AGENT_VERSION'>,
    @Inject(ARTIFACT_STORE) private readonly store: ArtifactStore,
    @Inject(LOGGER) private readonly logger: Logger,
  ) {}

  /**
   * The agent was heard from (poll, start, heartbeat). Announces `online` when it was offline;
   * returns whether it must rotate its secret (asked by an admin, or older than the period).
   * `writes` is the posting switch of the machine, sent with each poll; left out, it stays.
   * `kinds` are the job kinds the agent runs: a poll always passes them (none when its hello lists
   * none, so an agent downgraded to a version without them stops getting new kinds); left out
   * (start, heartbeat), they stay.
   */
  async touch(agentId: string, version?: string, writes?: boolean, kinds?: readonly JobKind[]): Promise<{ rotate: boolean }> {
    const tx = this.tenant.tx;
    // Job kinds are a closed set of `a.b` names, so the array literal needs no quoting.
    const kindList = kinds ? `{${kinds.join(',')}}` : null;
    const result = await tx.execute<{ was_online: boolean; rotate: boolean }>(sql`
      update agents set last_seen_at = now(), online = true, version = coalesce(${version ?? null}, agents.version),
        writes = coalesce(${writes ?? null}::boolean, agents.writes),
        kinds = coalesce(${kindList}::text[], agents.kinds)
      from agents previous
      where previous.id = agents.id and agents.id = ${agentId} and agents.revoked_at is null
      returning previous.online as was_online,
        agents.rotate_requested or agents.secret_rotated_at < now() - make_interval(days => ${ROTATE_AFTER_DAYS}) as rotate`);
    const row = result.rows[0];
    if (!row) throw new HubHttpError(401, 'NEED_LOGIN', 'Agent credential required');
    if (!row.was_online) {
      await notify(tx, { type: 'agent.status', workspaceId: this.tenant.workspaceId, agentId, status: 'online' });
      await signal(tx, { kind: 'agent', workspaceId: this.tenant.workspaceId, agentId, status: 'online' }, this.logger);
    }
    return { rotate: row.rotate };
  }

  async createEnrollment(actorUserId: string, ownerUserId: string | undefined): Promise<EnrollmentCreated> {
    const tx = this.tenant.tx;
    const workspaceId = this.tenant.workspaceId;
    const owner = ownerUserId ?? actorUserId;
    // better-auth's member table has no RLS: the workspace filter is explicit.
    const member = await tx.execute(sql`select 1 from member where organization_id = ${workspaceId} and user_id = ${owner}`);
    if (member.rows.length === 0) throw new HubHttpError(400, 'BAD_INPUT', 'The owner must be a member of this workspace');

    const token = newEnrollmentToken();
    const [row] = await tx
      .insert(enrollmentTokens)
      .values({
        workspaceId,
        hash: await hashEnrollmentToken(token),
        ownerUserId: owner,
        createdBy: actorUserId,
        expiresAt: sql`now() + make_interval(secs => ${ENROLLMENT_TTL_SECONDS})`,
      })
      .returning({ id: enrollmentTokens.id, expiresAt: enrollmentTokens.expiresAt });
    await recordAudit(tx, {
      workspaceId,
      actor: { type: 'user', id: actorUserId },
      action: 'agent.enrollment_created',
      target: row!.id,
      metadata: { ownerUserId: owner },
    });
    return EnrollmentCreated.parse({
      id: row!.id,
      token,
      expiresAt: row!.expiresAt.toISOString(),
      // The token is pasted at the prompt `--token` opens, so it never lands in shell history. The CLI
      // names the profile `Default` unless the member adds `--profile <name>` (repeatable).
      command: `gomfeed login --url ${shellQuote(this.config.BETTER_AUTH_URL)} --token`,
    });
  }

  /**
   * The member approves `gomfeed login` on a machine: a one-time code for the CLI's loopback, bound
   * to the CLI's PKCE challenge. The member owns the agent the CLI then enrolls.
   */
  async createCliAuthorization(actorUserId: string, input: CreateCliAuthorizationInput): Promise<CliAuthorizationCreated> {
    const tx = this.tenant.tx;
    const workspaceId = this.tenant.workspaceId;
    const code = newCliLoginCode();
    const [row] = await tx
      .insert(agentCliAuthorizations)
      .values({
        workspaceId,
        ownerUserId: actorUserId,
        codeHash: hashCliLoginCode(code),
        challenge: input.challenge,
        hostname: input.hostname,
        os: input.os,
        expiresAt: sql`now() + make_interval(secs => ${CLI_AUTHORIZATION_TTL_SECONDS})`,
      })
      .returning({ id: agentCliAuthorizations.id, expiresAt: agentCliAuthorizations.expiresAt });
    await recordAudit(tx, {
      workspaceId,
      actor: { type: 'user', id: actorUserId },
      action: 'agent.cli_authorized',
      target: row!.id,
      metadata: { hostname: input.hostname, os: input.os },
    });
    return CliAuthorizationCreated.parse({ code, expiresAt: row!.expiresAt.toISOString() });
  }

  /** The workspace's agents, newest first unless sorted; one page when `query.page` is set. */
  async list(query: AgentQuery): Promise<AgentList | AgentPage> {
    const tx = this.tenant.tx;
    const workspaceId = this.tenant.workspaceId;
    const rows = await tx.select().from(agents).orderBy(desc(agents.createdAt), desc(agents.id));
    const profiles = await tx.select().from(agentProfiles).orderBy(asc(agentProfiles.name));
    const owners = await tx.execute<{ id: string; name: string | null }>(
      sql`select id, name from "user" where id in (select user_id from member where organization_id = ${workspaceId})`,
    );
    const ownerName = new Map(owners.rows.map((o) => [o.id, o.name]));
    const rests = await tx.select().from(agentRests).where(sql`${agentRests.clearedAt} is null and ${agentRests.restUntil} > now()`);
    const restOf = new Map(rests.map((rest) => [rest.agentId, { until: rest.restUntil.toISOString(), accounts: rest.accounts }]));
    const minVersion = this.config.HUB_MIN_AGENT_VERSION;
    const items = rows.map((row) =>
        AgentSummary.parse({
          id: row.id,
          hostname: row.hostname,
          os: row.os,
          version: row.version,
          owner: { userId: row.ownerUserId, name: ownerName.get(row.ownerUserId) ?? null },
          profiles: profiles.filter((p) => p.agentId === row.id).map((p) => p.name),
          status: row.revokedAt ? 'revoked' : row.online ? 'online' : 'offline',
          outdated: isOutdated(row.version, minVersion),
          writes: row.writes,
          rest: row.revokedAt ? null : (restOf.get(row.id) ?? null),
          lastSeenAt: row.lastSeenAt?.toISOString() ?? null,
          createdAt: row.createdAt.toISOString(),
          revokedAt: row.revokedAt?.toISOString() ?? null,
        }),
      );
    const { status, writes } = query;
    const page = pageInMemory(items, query, agentSort, [
      status ? (a) => status.includes(a.status) : undefined,
      writes === undefined ? undefined : (a) => a.writes === writes,
    ]);
    return { ...page, minVersion };
  }

  /**
   * Revoke for good: the credential stops working at once (agent_auth refuses it), queued and
   * leased jobs are cancelled, started ones are asked to stop, accounts are unassigned. False
   * when the agent does not exist or was already revoked.
   */
  async revoke(agentId: string, actor: Actor, reason: string): Promise<boolean> {
    const tx = this.tenant.tx;
    const workspaceId = this.tenant.workspaceId;
    const [row] = await tx
      .update(agents)
      .set({ revokedAt: sql`now()`, online: false, pendingSecretHash: null, rotateRequested: false })
      .where(and(eq(agents.id, agentId), isNull(agents.revokedAt)))
      .returning({ id: agents.id, hostname: agents.hostname, ownerUserId: agents.ownerUserId });
    if (!row) return false;
    // Accounts before jobs, the order assignments take (agent, accounts, jobs): no deadlock between them.
    await this.hooks.agentRevoked(agentId);
    await this.jobs.cancelOpen({ agentId });
    await recordAudit(tx, {
      workspaceId,
      actor,
      action: 'agent.revoked',
      target: agentId,
      metadata: { hostname: row.hostname, ownerUserId: row.ownerUserId, reason },
    });
    await notify(tx, { type: 'agent.status', workspaceId, agentId, status: 'revoked' });
    await signal(tx, { kind: 'agent', workspaceId, agentId, status: 'revoked' }, this.logger);
    return true;
  }

  /** The calling agent's workspace and owner, by name, for the desktop app. */
  async identity(agentId: string): Promise<AgentIdentityResponse> {
    const tx = this.tenant.tx;
    const workspaceId = this.tenant.workspaceId;
    // better-auth's organization and user tables have no RLS: both lookups are by id.
    const result = await tx.execute<{ workspace_name: string; owner_name: string | null }>(sql`
      select o.name as workspace_name, u.name as owner_name
      from agents a
      join organization o on o.id = a.workspace_id
      left join "user" u on u.id = a.owner_user_id
      where a.id = ${agentId} and a.workspace_id = ${workspaceId}`);
    const row = result.rows[0];
    if (!row) throw new HubHttpError(401, 'NEED_LOGIN', 'Agent credential required');
    return AgentIdentityResponse.parse({ agentId, workspaceId, workspaceName: row.workspace_name, ownerName: row.owner_name || null });
  }

  /**
   * Replace the calling agent's Chrome profiles with `names`. A dropped profile loses its account
   * assignments (the foreign key clears them) and its open jobs; the agent keeps its id. Returns
   * the new list by name.
   */
  async setProfiles(agentId: string, names: readonly string[]): Promise<string[]> {
    if (new Set(names.map((n) => n.toLowerCase())).size !== names.length) {
      throw new HubHttpError(400, 'BAD_INPUT', 'Each profile name may be given only once (case is ignored)');
    }
    const tx = this.tenant.tx;
    const workspaceId = this.tenant.workspaceId;
    // The agent first, the order assignments take (agent, accounts, jobs): no deadlock between them.
    const [agent] = await tx
      .select({ id: agents.id })
      .from(agents)
      .where(and(eq(agents.id, agentId), isNull(agents.revokedAt)))
      .for('update');
    if (!agent) throw new HubHttpError(401, 'NEED_LOGIN', 'Agent credential required');
    const current = (await tx.select({ name: agentProfiles.name }).from(agentProfiles).where(eq(agentProfiles.agentId, agentId))).map((p) => p.name);
    const removed = current.filter((name) => !names.includes(name));
    const added = names.filter((name) => !current.includes(name));
    if (removed.length) {
      // Accounts on these profiles are unassigned by the foreign key, before the jobs are stopped.
      await tx.delete(agentProfiles).where(and(eq(agentProfiles.agentId, agentId), inArray(agentProfiles.name, removed)));
      await this.jobs.cancelOpen({ agentId, profiles: removed });
    }
    if (added.length) await tx.insert(agentProfiles).values(added.map((name) => ({ workspaceId, agentId, name })));
    if (removed.length || added.length) {
      await recordAudit(tx, { workspaceId, actor: { type: 'agent', id: agentId }, action: 'agent.profiles_changed', target: agentId, metadata: { added, removed } });
      // The web app refetches the agent, its jobs and the accounts on this event; the status is unchanged.
      const [row] = await tx.select({ online: agents.online }).from(agents).where(eq(agents.id, agentId));
      await notify(tx, { type: 'agent.status', workspaceId, agentId, status: row?.online ? 'online' : 'offline' });
    }
    return [...names].sort((a, b) => a.localeCompare(b));
  }

  /** The calling agent leaves its workspace: revoked like an admin would, by itself. */
  async leave(agentId: string): Promise<void> {
    if (!(await this.revoke(agentId, { type: 'agent', id: agentId }, 'left'))) {
      throw new HubHttpError(401, 'NEED_LOGIN', 'Agent credential required');
    }
  }

  /**
   * Delete a revoked agent for good: its profiles, jobs and artifacts go with it (the foreign keys
   * cascade), the artifact files once the transaction commits. Comments it made, settled budget
   * reservations and leads stay, without the job. `not_found` for an id the workspace does not
   * have; `live` while the agent is not revoked; `busy` while a job of it is still open or a write
   * of it is unresolved, which needs the job to be settled.
   */
  async delete(agentId: string, actorUserId: string): Promise<'deleted' | 'not_found' | 'live' | 'busy'> {
    const tx = this.tenant.tx;
    const [agent] = await tx.select({ revokedAt: agents.revokedAt }).from(agents).where(eq(agents.id, agentId)).for('update');
    if (!agent) return 'not_found';
    if (!agent.revokedAt) return 'live';
    const [open] = await tx
      .select({ id: agentJobs.id })
      .from(agentJobs)
      .where(and(eq(agentJobs.agentId, agentId), inArray(agentJobs.state, OPEN_STATES)))
      .limit(1);
    if (open || (await this.hooks.holdsAgent(agentId))) return 'busy';
    const files = await tx
      .select({ key: artifacts.key })
      .from(artifacts)
      .innerJoin(agentJobs, eq(agentJobs.id, artifacts.jobId))
      .where(eq(agentJobs.agentId, agentId));
    const [row] = await tx.delete(agents).where(eq(agents.id, agentId)).returning({ hostname: agents.hostname, ownerUserId: agents.ownerUserId });
    if (!row) return 'not_found';
    await recordAudit(tx, {
      workspaceId: this.tenant.workspaceId,
      actor: { type: 'user', id: actorUserId },
      action: 'agent.deleted',
      target: agentId,
      metadata: { hostname: row.hostname, ownerUserId: row.ownerUserId },
    });
    if (files.length) {
      this.tenant.afterCommit(() => {
        for (const { key } of files) {
          this.store.remove(key).catch((err: unknown) => this.logger.warn({ err, key }, 'could not remove a file of a deleted agent'));
        }
      });
    }
    return 'deleted';
  }

  /** An admin lets a resting agent work again; false when there is no such agent, or it is not resting. */
  async endRest(agentId: string, actorUserId: string): Promise<boolean> {
    if (!(await this.rests.clear(agentId, actorUserId))) return false;
    // The web app refetches the agent and the accounts on this event; the status is unchanged.
    const tx = this.tenant.tx;
    const [row] = await tx.select({ online: agents.online }).from(agents).where(eq(agents.id, agentId));
    await notify(tx, { type: 'agent.status', workspaceId: this.tenant.workspaceId, agentId, status: row?.online ? 'online' : 'offline' });
    return true;
  }

  /** Every live agent owned by `userId`, after that member left the workspace. */
  async revokeOwnedBy(userId: string): Promise<number> {
    const owned = await this.tenant.tx
      .select({ id: agents.id })
      .from(agents)
      .where(and(eq(agents.ownerUserId, userId), isNull(agents.revokedAt)));
    let revoked = 0;
    for (const { id } of owned) {
      if (await this.revoke(id, { type: 'system', id: null }, 'owner_removed')) revoked++;
    }
    return revoked;
  }

  /** The agent is told `rotate: true` on its next poll. */
  async requestRotation(agentId: string, actorUserId: string): Promise<boolean> {
    const tx = this.tenant.tx;
    const [row] = await tx
      .update(agents)
      .set({ rotateRequested: true })
      .where(and(eq(agents.id, agentId), isNull(agents.revokedAt)))
      .returning({ id: agents.id });
    if (!row) return false;
    await recordAudit(tx, {
      workspaceId: this.tenant.workspaceId,
      actor: { type: 'user', id: actorUserId },
      action: 'agent.rotation_requested',
      target: agentId,
    });
    return true;
  }

  /**
   * A new device secret for the calling agent, kept as pending: the current one stays valid until
   * the new one is first used, so a lost response does not lock the agent out.
   */
  async rotateSecret(agentId: string): Promise<string> {
    const secret = newDeviceSecret();
    const tx = this.tenant.tx;
    const [row] = await tx
      .update(agents)
      .set({ pendingSecretHash: await hashDeviceSecret(secret) })
      .where(and(eq(agents.id, agentId), isNull(agents.revokedAt)))
      .returning({ id: agents.id });
    if (!row) throw new HubHttpError(401, 'NEED_LOGIN', 'Agent credential required');
    await recordAudit(tx, {
      workspaceId: this.tenant.workspaceId,
      actor: { type: 'agent', id: agentId },
      action: 'agent.secret_issued',
      target: agentId,
    });
    return secret;
  }
}
