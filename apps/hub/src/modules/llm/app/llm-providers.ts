import { Inject, Injectable } from '@nestjs/common';
import {
  LLM_TASKS,
  LlmProvider,
  type CreateLlmProviderInput,
  type LlmProviderList,
  type LlmProviderPage,
  type LlmProviderQuery,
  type LlmRouting,
  type LlmRoutingInput,
  type LlmTestResult,
  type UpdateLlmProviderInput,
} from '@gomfeed/contracts';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { recordAudit } from '../../../platform/audit.ts';
import { pageInMemory, timeOf, type InMemorySort } from '../../../platform/paging.ts';
import { secrets as secretRows } from '../../../platform/db/platform-schema.ts';
import type { TenantDb, Tx } from '../../../platform/db/with-tenant.ts';
import { UnsafeUrlError } from '../../../platform/llm/ssrf-guard.ts';
import { TENANT_DB } from '../../../platform/nest/db-tokens.ts';
import { HubHttpError } from '../../../platform/nest/error-filter.ts';
import { TenantTx } from '../../../platform/nest/tenant-transaction.ts';
import { SECRETS } from '../../../platform/nest/tokens.ts';
import type { Secrets } from '../../../platform/secrets.ts';
import { llmProviders, llmTaskRouting } from '../schema.ts';
import { LLM_NETWORK, LlmRouter } from './llm-router.ts';
import { callModel, recordLlmCalls, zodReply } from './model-call.ts';
import { providerSecretName, type ProviderNetwork, type ProviderRow } from './provider-models.ts';

const providerSort: InMemorySort<LlmProvider, NonNullable<LlmProviderQuery['sort']>['field']> = {
  id: (p) => p.id,
  createdAt: (p) => timeOf(p.createdAt),
  name: (p) => p.name,
};

const notFound = () => new HubHttpError(404, 'NOT_FOUND', 'No such LLM provider in this workspace');

const TEST_SCHEMA = { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'], additionalProperties: false };
const TestReply = z.object({ ok: z.boolean() });

/** Workspace LLM providers (keys in `secrets`, never returned), the task routing, and the connection test. */
@Injectable()
export class LlmProviders {
  constructor(
    private readonly tenant: TenantTx,
    private readonly router: LlmRouter,
    @Inject(TENANT_DB) private readonly tenantDb: TenantDb,
    @Inject(SECRETS) private readonly secrets: Secrets<Tx>,
    @Inject(LLM_NETWORK) private readonly network: ProviderNetwork,
  ) {}

  private audit(action: string, userId: string, target: string, metadata: Record<string, unknown>): Promise<void> {
    return recordAudit(this.tenant.tx, { workspaceId: this.tenant.workspaceId, actor: { type: 'user', id: userId }, action, target, metadata });
  }

  /** Refuses a base URL that resolves to a private address the hub does not allow (`BAD_INPUT`). */
  private async checkUrl(baseUrl: string): Promise<void> {
    try {
      await this.network.guard.check(baseUrl);
    } catch (err) {
      if (err instanceof UnsafeUrlError) throw new HubHttpError(400, 'BAD_INPUT', err.message);
      throw err;
    }
  }

  private async load(id: string, lock: boolean): Promise<ProviderRow> {
    const query = this.tenant.tx.select().from(llmProviders).where(eq(llmProviders.id, id));
    const [row] = lock ? await query.for('update') : await query;
    if (!row) throw notFound();
    return row;
  }

  private async view(rows: readonly ProviderRow[]): Promise<LlmProvider[]> {
    if (rows.length === 0) return [];
    // Only the stored `last4` column: a listing never decrypts a key.
    const keys = await this.tenant.tx
      .select({ name: secretRows.name, last4: secretRows.last4 })
      .from(secretRows)
      .where(inArray(secretRows.name, rows.map((r) => providerSecretName(r.id))));
    const last4 = new Map(keys.map((k) => [k.name, k.last4]));
    return rows.map((row) => {
      const stored = last4.get(providerSecretName(row.id));
      return LlmProvider.parse({
        id: row.id,
        kind: row.kind,
        name: row.name,
        baseUrl: row.baseUrl,
        model: row.model,
        keyLast4: stored ? stored : null,
        hasKey: stored !== undefined,
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
      });
    });
  }

  /** The workspace's providers, oldest first unless sorted; one page when `query.page` is set. */
  async list(query: LlmProviderQuery): Promise<LlmProviderList | LlmProviderPage> {
    const rows = await this.tenant.tx.select().from(llmProviders).orderBy(asc(llmProviders.createdAt), asc(llmProviders.id));
    const { kind } = query;
    return pageInMemory(await this.view(rows), query, providerSort, [kind ? (p) => kind.includes(p.kind) : undefined]);
  }

  async create(userId: string, input: CreateLlmProviderInput): Promise<LlmProvider> {
    if (input.baseUrl !== undefined) await this.checkUrl(input.baseUrl);
    const tx = this.tenant.tx;
    const [row] = await tx
      .insert(llmProviders)
      .values({ workspaceId: this.tenant.workspaceId, kind: input.kind, name: input.name, baseUrl: input.baseUrl ?? null, model: input.model })
      .returning();
    if (!row) throw new Error('provider insert returned no row');
    if (input.apiKey !== undefined) await this.putKey(userId, row.id, input.apiKey);
    await this.audit('llm.provider_created', userId, row.id, {
      kind: row.kind,
      name: row.name,
      baseUrl: row.baseUrl,
      model: row.model,
      hasKey: input.apiKey !== undefined,
    });
    const [view] = await this.view([row]);
    if (!view) throw new Error('provider view missing');
    return view;
  }

  async update(userId: string, id: string, input: UpdateLlmProviderInput): Promise<LlmProvider> {
    const current = await this.load(id, true);
    if (current.kind === 'anthropic' && input.baseUrl !== undefined) {
      throw new HubHttpError(400, 'BAD_INPUT', 'An anthropic provider always calls the Anthropic API and takes no baseUrl');
    }
    if (current.kind === 'anthropic' && input.apiKey === null) {
      throw new HubHttpError(400, 'BAD_INPUT', 'An anthropic provider needs its key; replace it instead of removing it');
    }
    if (input.baseUrl !== undefined) await this.checkUrl(input.baseUrl);
    const tx = this.tenant.tx;
    const changes = {
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.baseUrl !== undefined ? { baseUrl: input.baseUrl } : {}),
      ...(input.model !== undefined ? { model: input.model } : {}),
    };
    const [row] = await tx
      .update(llmProviders)
      .set({ ...changes, updatedAt: sql`now()` })
      .where(eq(llmProviders.id, id))
      .returning();
    if (!row) throw notFound();
    if (typeof input.apiKey === 'string') await this.putKey(userId, id, input.apiKey);
    if (input.apiKey === null) await this.removeKey(id);
    await this.audit('llm.provider_updated', userId, id, {
      ...changes,
      ...(input.apiKey !== undefined ? { key: input.apiKey === null ? 'removed' : 'replaced' } : {}),
    });
    const [view] = await this.view([row]);
    if (!view) throw new Error('provider view missing');
    return view;
  }

  async remove(userId: string, id: string): Promise<void> {
    const tx = this.tenant.tx;
    // Routes to it go with it (FK cascade): those tasks fall back to the hub's default model.
    const [row] = await tx.delete(llmProviders).where(eq(llmProviders.id, id)).returning();
    if (!row) throw notFound();
    await this.removeKey(id);
    await this.audit('llm.provider_deleted', userId, id, { kind: row.kind, name: row.name });
  }

  private async putKey(userId: string, providerId: string, apiKey: string): Promise<void> {
    await this.secrets.put(this.tenant.tx, {
      workspaceId: this.tenant.workspaceId,
      name: providerSecretName(providerId),
      value: apiKey,
      actor: { type: 'user', id: userId },
    });
  }

  private async removeKey(providerId: string): Promise<void> {
    await this.tenant.tx.delete(secretRows).where(and(eq(secretRows.workspaceId, this.tenant.workspaceId), eq(secretRows.name, providerSecretName(providerId))));
  }

  async routing(): Promise<LlmRouting> {
    const rows = await this.tenant.tx.select().from(llmTaskRouting);
    const routes = Object.fromEntries(LLM_TASKS.map((task) => [task, rows.find((r) => r.task === task)?.providerId ?? null]));
    return { routes: routes as LlmRouting['routes'], hubModels: this.router.hubModelNames() };
  }

  async setRouting(userId: string, input: LlmRoutingInput): Promise<LlmRouting> {
    const tx = this.tenant.tx;
    const wanted = LLM_TASKS.flatMap((task) => (input.routes[task] ? [{ task, providerId: input.routes[task] }] : []));
    const ids = [...new Set(wanted.map((w) => w.providerId))];
    if (ids.length > 0) {
      const known = await tx.select({ id: llmProviders.id }).from(llmProviders).where(inArray(llmProviders.id, ids));
      if (known.length !== ids.length) throw new HubHttpError(400, 'BAD_INPUT', 'A route names a provider that is not in this workspace');
    }
    // Upsert the routed tasks and drop only those now on the hub default: a concurrent save cannot
    // hit the primary key the way a delete-then-insert of every row would.
    const toDefault = LLM_TASKS.filter((task) => !input.routes[task]);
    if (toDefault.length > 0) await tx.delete(llmTaskRouting).where(inArray(llmTaskRouting.task, toDefault));
    if (wanted.length > 0) {
      await tx
        .insert(llmTaskRouting)
        .values(wanted.map((w) => ({ workspaceId: this.tenant.workspaceId, ...w })))
        .onConflictDoUpdate({ target: [llmTaskRouting.workspaceId, llmTaskRouting.task], set: { providerId: sql`excluded.provider_id` } });
    }
    await this.audit('llm.routing_updated', userId, 'llm_task_routing', { routes: input.routes });
    return this.routing();
  }

  /**
   * One small JSON completion against a provider, outside any transaction (`@TenantOnly` route):
   * a short one loads the provider and its key, another records the call. Always a result, never
   * an error status; the message never repeats the key.
   */
  async test(workspaceId: string, userId: string, id: string): Promise<LlmTestResult> {
    const inTenant = <T>(fn: () => Promise<T>) => this.tenantDb.withTenant(workspaceId, (tx) => this.tenant.run(workspaceId, tx, fn));
    const routed = await inTenant(async () => this.router.forProvider(await this.load(id, false), { type: 'user', id: userId }));
    const result = await callModel(routed, {
      task: 'test',
      promptVersion: 'test@v1',
      request: {
        messages: [
          { role: 'system', content: 'You check a connection. Answer with the JSON object {"ok": true} and nothing else.' },
          { role: 'user', content: 'ping' },
        ],
        schema: TEST_SCHEMA,
        schemaName: 'connection_test',
      },
      parse: zodReply(TestReply),
    });
    await inTenant(() => recordLlmCalls(this.tenant.tx, workspaceId, [result.record]));
    return {
      ok: result.ok,
      latencyMs: result.record.latencyMs,
      errorCode: result.ok ? null : result.code,
      message: result.ok ? null : result.message,
    };
  }
}
