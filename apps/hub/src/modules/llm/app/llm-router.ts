import { Inject, Injectable } from '@nestjs/common';
import { LLM_TASKS, type LlmTask } from '@gomfeed/contracts';
import { and, eq } from 'drizzle-orm';
import type { Tx } from '../../../platform/db/with-tenant.ts';
import { TenantTx } from '../../../platform/nest/tenant-transaction.ts';
import { SECRETS } from '../../../platform/nest/tokens.ts';
import type { Secrets } from '../../../platform/secrets.ts';
import { llmProviders, llmTaskRouting } from '../schema.ts';
import type { HubModels } from './hub-models.ts';
import type { RoutedModel } from './model-call.ts';
import { providerModel, type ProviderNetwork, type ProviderRow } from './provider-models.ts';

/** `HubModels`: the hub's own model of each task (`HUB_LLM_*`). */
export const LLM_HUB_DEFAULT = Symbol('LLM_HUB_DEFAULT');
/** `boolean`: workspaces may route tasks to their own providers (`HUB_WORKSPACE_LLM=on`). */
export const LLM_WORKSPACE_ROUTING = Symbol('LLM_WORKSPACE_ROUTING');
/** `ProviderNetwork` of the workspace providers: the URL guard and, in tests, a fake fetch. */
export const LLM_NETWORK = Symbol('LLM_NETWORK');

/** Who reads a provider key for a scheduled task (the `secret.read` audit actor). */
const ROUTER_ACTOR = { type: 'system', id: 'llm-router' } as const;

/**
 * Which model runs a task in the current workspace: the provider routed to it in
 * `llm_task_routing` (only with workspace routing on), else the hub's model of the task, else none
 * (the task does not run).
 */
@Injectable()
export class LlmRouter {
  constructor(
    private readonly tenant: TenantTx,
    @Inject(SECRETS) private readonly secrets: Secrets<Tx>,
    @Inject(LLM_HUB_DEFAULT) private readonly hubModels: HubModels,
    @Inject(LLM_WORKSPACE_ROUTING) readonly workspaceRouting: boolean,
    @Inject(LLM_NETWORK) private readonly network: ProviderNetwork,
  ) {}

  /** The hub's model name of `task`, or null when the hub does not run it. */
  hubModel(task: LlmTask): string | null {
    return this.hubModels[task]?.model ?? null;
  }

  /** `hubModel` of every task. */
  hubModelNames(): Record<LlmTask, string | null> {
    return Object.fromEntries(LLM_TASKS.map((task) => [task, this.hubModel(task)])) as Record<LlmTask, string | null>;
  }

  /**
   * Inside a tenant frame. The routed provider's key is decrypted now; call the model after the
   * transaction ends, and drop the returned client after the batch.
   */
  async forTask(task: LlmTask): Promise<RoutedModel | null> {
    if (this.workspaceRouting) {
      const [routed] = await this.tenant.tx
        .select({ provider: llmProviders })
        .from(llmTaskRouting)
        .innerJoin(llmProviders, and(eq(llmProviders.workspaceId, llmTaskRouting.workspaceId), eq(llmProviders.id, llmTaskRouting.providerId)))
        .where(eq(llmTaskRouting.task, task));
      if (routed) return this.forProvider(routed.provider);
    }
    return this.forHub(task);
  }

  /**
   * The hub's own model of `task`, never a workspace route: for work no workspace owns (the
   * industry pool). Needs no tenant frame.
   */
  forHub(task: LlmTask): RoutedModel | null {
    const hub = this.hubModels[task];
    return hub ? { providerId: null, model: hub.model, client: hub } : null;
  }

  /** A stored provider of the current workspace (the connection test). */
  forProvider(provider: ProviderRow, actor: { type: 'user' | 'system'; id: string } = ROUTER_ACTOR): Promise<RoutedModel> {
    return providerModel(this.tenant.tx, this.secrets, provider, { ...this.network, actor });
  }
}
