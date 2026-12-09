import { Inject, Injectable } from '@nestjs/common';
import { CliExchangeResponse, EnrollResponse, type CliExchangeRequest, type EnrollRequest } from '@gomfeed/contracts';
import { and, eq, isNull, sql } from 'drizzle-orm';
import type pg from 'pg';
import { recordAudit } from '../../../platform/audit.ts';
import type { RuntimeConfig } from '../../../platform/config.ts';
import type { TenantDb } from '../../../platform/db/with-tenant.ts';
import { HubHttpError } from '../../../platform/nest/error-filter.ts';
import { APP_POOL, TENANT_DB } from '../../../platform/nest/db-tokens.ts';
import { TenantTx } from '../../../platform/nest/tenant-transaction.ts';
import { HUB_CONFIG, type AgentAuthenticator } from '../../../platform/nest/tokens.ts';
import { RateLimiter } from '../../../platform/rate-limiter.ts';
import { agents } from '../schema.ts';
import { AgentRegistry } from './agent-registry.ts';
import { hashCliLoginCode, hashDeviceSecret, hashEnrollmentToken, newDeviceSecret, parseAgentBearer, pkceMatches, verifyDeviceSecret } from './key-hashing.ts';
import { VerifiedSecrets } from './verified-secrets.ts';

interface AgentAuthRow {
  workspace_id: string;
  secret_hash: string;
  pending_secret_hash: string | null;
  revoked: boolean;
  owner_is_member: boolean;
  workspace_deleted: boolean;
}

/** Spent on an unknown agent id so its answer takes as long as a wrong secret. */
let decoyHash: Promise<string> | undefined;
const decoy = () => (decoyHash ??= hashDeviceSecret(newDeviceSecret()));

const rateLimited = () => new HubHttpError(429, 'RATE_LIMITED', 'Too many attempts from this address, retry in a minute');

/**
 * Agent credentials before any tenant is known: the bearer resolves to its workspace through the
 * `lookup.*` definer functions (the only reads that bypass RLS), then every write happens under
 * `withTenant` of that workspace. scrypt is costly on purpose, so per client IP the enrollments
 * and the failed authentications are rate limited, and a verified secret is remembered briefly.
 */
@Injectable()
export class AgentAccess {
  private readonly verified = new VerifiedSecrets();
  private readonly enrollLimit: RateLimiter;
  private readonly authFailureLimit: RateLimiter;
  private readonly exchangeLimit: RateLimiter;

  constructor(
    @Inject(APP_POOL) private readonly pool: pg.Pool,
    @Inject(TENANT_DB) private readonly tenantDb: TenantDb,
    private readonly tenant: TenantTx,
    private readonly registry: AgentRegistry,
    @Inject(HUB_CONFIG) config: Pick<RuntimeConfig, 'HUB_AGENT_AUTH_LIMIT_PER_MINUTE'>,
  ) {
    this.enrollLimit = new RateLimiter(config.HUB_AGENT_AUTH_LIMIT_PER_MINUTE);
    this.authFailureLimit = new RateLimiter(config.HUB_AGENT_AUTH_LIMIT_PER_MINUTE);
    this.exchangeLimit = new RateLimiter(config.HUB_AGENT_AUTH_LIMIT_PER_MINUTE);
  }

  /**
   * `Authorization: Bearer {agentId}:{secret}`. Refuses revoked agents and agents whose owner left
   * the workspace; an agent of a deleted workspace gets 423 `WORKSPACE_DELETED` (retried, not revoked). The first use of a rotated (pending) secret promotes it and retires the old one.
   * Cookies are never read here. An address whose failures used up its budget gets 429 before any
   * hashing; each failure spends from it, a success does not.
   */
  readonly authenticate: AgentAuthenticator = async ({ headers, ip }) => {
    if (this.authFailureLimit.exhausted(ip)) throw rateLimited();
    const principal = await this.verify(headers.authorization);
    if (!principal) this.authFailureLimit.take(ip);
    return principal;
  };

  private async verify(authorization: string | undefined): Promise<{ workspaceId: string; agentId: string } | null> {
    const bearer = parseAgentBearer(authorization);
    if (!bearer) return null;
    const { rows } = await this.pool.query<AgentAuthRow>(
      'select workspace_id, secret_hash, pending_secret_hash, revoked, owner_is_member, workspace_deleted from lookup.agent_auth($1)',
      [bearer.agentId],
    );
    const row = rows[0];
    if (!row) {
      await verifyDeviceSecret(bearer.secret, await decoy());
      return null;
    }
    if (row.revoked || !row.owner_is_member) return null;
    if (row.workspace_deleted) {
      // Only an agent proving its secret learns the workspace is deleted; it waits for a restore.
      const known = (await verifyDeviceSecret(bearer.secret, row.secret_hash)) || (row.pending_secret_hash !== null && (await verifyDeviceSecret(bearer.secret, row.pending_secret_hash)));
      if (!known) return null;
      throw new HubHttpError(423, 'WORKSPACE_DELETED', 'The workspace is deleted; the agent waits in case it is restored');
    }
    const principal = { workspaceId: row.workspace_id, agentId: bearer.agentId };
    if (this.verified.has(bearer.agentId, bearer.secret, row.secret_hash)) return principal;
    if (await verifyDeviceSecret(bearer.secret, row.secret_hash)) {
      this.verified.remember(bearer.agentId, bearer.secret, row.secret_hash);
      return principal;
    }
    const pendingHash = row.pending_secret_hash;
    if (!pendingHash || !(await verifyDeviceSecret(bearer.secret, pendingHash))) return null;

    const promoted = await this.inTenant(row.workspace_id, async () => {
      const tx = this.tenant.tx;
      const [updated] = await tx
        .update(agents)
        .set({
          secretHash: sql`${agents.pendingSecretHash}`,
          pendingSecretHash: null,
          secretRotatedAt: sql`now()`,
          rotateRequested: false,
        })
        .where(and(eq(agents.id, bearer.agentId), eq(agents.pendingSecretHash, pendingHash), isNull(agents.revokedAt)))
        .returning({ id: agents.id });
      if (!updated) return false;
      await recordAudit(tx, {
        workspaceId: row.workspace_id,
        actor: { type: 'agent', id: bearer.agentId },
        action: 'agent.secret_rotated',
        target: bearer.agentId,
      });
      return true;
    });
    // Losing the race to a concurrent request that promoted the same secret is fine: re-check.
    if (promoted) {
      this.verified.remember(bearer.agentId, bearer.secret, pendingHash);
      return principal;
    }
    const again = await this.pool.query<AgentAuthRow>('select secret_hash, revoked, owner_is_member, workspace_deleted from lookup.agent_auth($1)', [
      bearer.agentId,
    ]);
    const now = again.rows[0];
    if (!now || now.revoked || !now.owner_is_member || now.workspace_deleted) return null;
    if (!(await verifyDeviceSecret(bearer.secret, now.secret_hash))) return null;
    this.verified.remember(bearer.agentId, bearer.secret, now.secret_hash);
    return principal;
  }

  /**
   * Trade a one-time enrollment token for an agent id and a device secret. The token is marked
   * used in the same statement that creates the agent, so it works once. Every attempt spends
   * from the client address' budget (each costs two scrypt hashes).
   */
  async enroll(request: EnrollRequest, ip: string): Promise<EnrollResponse> {
    if (!this.enrollLimit.take(ip)) throw rateLimited();
    const deviceSecret = newDeviceSecret();
    const { rows } = await this.pool.query<{ workspace_id: string; agent_id: string; enrollment_id: string }>(
        'select workspace_id, agent_id, enrollment_id from lookup.redeem_enrollment($1, $2, $3, $4, $5, $6)',
        [
          await hashEnrollmentToken(request.token),
          request.hostname,
          request.os,
          request.version,
          request.profiles,
          await hashDeviceSecret(deviceSecret),
        ],
    );
    const redeemed = rows[0];
    if (!redeemed) throw new HubHttpError(401, 'NEED_LOGIN', 'The enrollment token is invalid, used or expired');
    const { workspace_id: workspaceId, agent_id: agentId, enrollment_id: enrollmentId } = redeemed;
    await this.inTenant(workspaceId, () =>
      recordAudit(this.tenant.tx, {
        workspaceId,
        actor: { type: 'agent', id: agentId },
        action: 'agent.enrolled',
        target: agentId,
        metadata: { enrollmentId, hostname: request.hostname, os: request.os, version: request.version, profiles: request.profiles },
      }),
    );
    return EnrollResponse.parse({ agentId, workspaceId, deviceSecret });
  }

  /**
   * `gomfeed login` in the browser: trades the one-time code the member's approval produced, plus
   * the PKCE verifier only the CLI that asked holds, for an ordinary enrollment token owned by that
   * member. The first attempt spends the code, right verifier or not. Rate limited per address.
   */
  async exchangeCliCode(request: CliExchangeRequest, ip: string): Promise<CliExchangeResponse> {
    if (!this.exchangeLimit.take(ip)) throw rateLimited();
    const { rows } = await this.pool.query<{ workspace_id: string; owner_user_id: string; challenge: string }>(
      'select workspace_id, owner_user_id, challenge from lookup.claim_cli_authorization($1)',
      [hashCliLoginCode(request.code)],
    );
    const claimed = rows[0];
    if (!claimed || !pkceMatches(request.verifier, claimed.challenge)) {
      throw new HubHttpError(401, 'NEED_LOGIN', 'The login code is invalid, used or expired: run `gomfeed login` again');
    }
    const enrollment = await this.inTenant(claimed.workspace_id, () => this.registry.createEnrollment(claimed.owner_user_id, claimed.owner_user_id));
    return CliExchangeResponse.parse({ token: enrollment.token, expiresAt: enrollment.expiresAt });
  }

  /** A short tenant transaction, visible to services through `TenantTx`. */
  inTenant<T>(workspaceId: string, fn: () => Promise<T>): Promise<T> {
    return this.tenantDb.withTenant(workspaceId, (tx) => this.tenant.run(workspaceId, tx, fn));
  }
}
