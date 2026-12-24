import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ApiKey, API_KEYS_PER_MEMBER, LEAD_MARKS_PER_DAY, type CreateApiKeyInput, type CreatedApiKey } from '@gomfeed/contracts';
import { and, count, desc, eq, gt, isNull, or, sql } from 'drizzle-orm';
import { recordAudit } from '../../../platform/audit.ts';
import { HubHttpError } from '../../../platform/nest/error-filter.ts';
import { TenantTx } from '../../../platform/nest/tenant-transaction.ts';
import { apiKeys, member, user, workspaceSettings } from '../schema.ts';
import { apiKeyHint, issueApiKey } from './api-key-secret.ts';

/** The signed-in member asking; `all`: they may see and revoke every member's keys. */
export interface ApiKeyCaller {
  memberId: string;
  userId: string;
  all: boolean;
}

/** API keys of the current workspace. The whole key exists only in the answer that creates it. */
@Injectable()
export class ApiKeys {
  constructor(private readonly tenant: TenantTx) {}

  async list(caller: ApiKeyCaller): Promise<ApiKey[]> {
    const rows = await this.tenant.tx
      .select({ key: apiKeys, memberName: user.name })
      .from(apiKeys)
      .innerJoin(user, eq(user.id, apiKeys.userId))
      .where(and(isNull(apiKeys.revokedAt), caller.all ? undefined : eq(apiKeys.memberId, caller.memberId)))
      .orderBy(desc(apiKeys.createdAt), desc(apiKeys.id));
    return rows.map(({ key, memberName }) =>
      ApiKey.parse({
        id: key.id,
        name: key.name,
        scopes: key.scopes,
        hint: apiKeyHint(key.id),
        memberId: key.memberId,
        memberName,
        mine: key.memberId === caller.memberId,
        createdAt: key.createdAt.toISOString(),
        expiresAt: key.expiresAt?.toISOString() ?? null,
        lastUsedAt: key.lastUsedAt?.toISOString() ?? null,
      }),
    );
  }

  async create(caller: ApiKeyCaller, input: CreateApiKeyInput): Promise<CreatedApiKey> {
    const tx = this.tenant.tx;
    const workspaceId = this.tenant.workspaceId;
    // The member row is locked, so two keys created at once cannot both take the last place.
    await tx.select({ id: member.id }).from(member).where(eq(member.id, caller.memberId)).for('update');
    const [held] = await tx
      .select({ n: count() })
      .from(apiKeys)
      .where(and(eq(apiKeys.memberId, caller.memberId), isNull(apiKeys.revokedAt), or(isNull(apiKeys.expiresAt), gt(apiKeys.expiresAt, sql`now()`))));
    if ((held?.n ?? 0) >= API_KEYS_PER_MEMBER) {
      throw new HubHttpError(409, 'CONFLICT', `You already have ${API_KEYS_PER_MEMBER} working API keys; revoke one first`);
    }
    const id = randomUUID();
    const issued = issueApiKey(id);
    await tx.insert(apiKeys).values({
      id,
      workspaceId,
      memberId: caller.memberId,
      userId: caller.userId,
      name: input.name,
      scopes: input.scopes,
      secretHash: issued.secretHash,
      expiresAt: input.expiresInDays === null ? null : sql`now() + make_interval(days => ${input.expiresInDays})`,
    });
    await recordAudit(tx, {
      workspaceId,
      actor: { type: 'user', id: caller.userId },
      action: 'api_key.created',
      target: id,
      metadata: { name: input.name, scopes: input.scopes, expiresInDays: input.expiresInDays },
    });
    const key = (await this.list({ ...caller, all: false })).find((k) => k.id === id);
    if (!key) throw new Error('a created API key is not listed');
    return { key, secret: issued.key };
  }

  async revoke(caller: ApiKeyCaller, id: string): Promise<void> {
    const [revoked] = await this.tenant.tx
      .update(apiKeys)
      .set({ revokedAt: sql`now()` })
      .where(and(eq(apiKeys.id, id), isNull(apiKeys.revokedAt), caller.all ? undefined : eq(apiKeys.memberId, caller.memberId)))
      .returning({ name: apiKeys.name, memberId: apiKeys.memberId });
    if (!revoked) throw new HubHttpError(404, 'NOT_FOUND', 'No such API key');
    await recordAudit(this.tenant.tx, {
      workspaceId: this.tenant.workspaceId,
      actor: { type: 'user', id: caller.userId },
      action: 'api_key.revoked',
      target: id,
      metadata: { name: revoked.name, memberId: revoked.memberId },
    });
  }

  /**
   * Counts one lead marked with the key today (the workspace's day), in the transaction marking
   * it, so a refused mark costs nothing. 429 `DAILY_LIMIT_REACHED` once the day is used up.
   */
  async spendMark(id: string): Promise<void> {
    const today = sql`(now() at time zone (select ${workspaceSettings.timezone} from ${workspaceSettings} where ${workspaceSettings.workspaceId} = ${this.tenant.workspaceId}))::date`;
    const [spent] = await this.tenant.tx
      .update(apiKeys)
      .set({
        marksDay: today,
        marksCount: sql`case when ${apiKeys.marksDay} = ${today} then ${apiKeys.marksCount} + 1 else 1 end`,
      })
      .where(eq(apiKeys.id, id))
      .returning({ n: apiKeys.marksCount });
    if (!spent) throw new Error('marking with an API key that is not in this workspace');
    if (spent.n > LEAD_MARKS_PER_DAY) {
      throw new HubHttpError(429, 'DAILY_LIMIT_REACHED', `This API key already marked ${LEAD_MARKS_PER_DAY} leads today`);
    }
  }
}
