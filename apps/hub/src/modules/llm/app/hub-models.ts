import { LLM_TASKS, type LlmTask } from '@gomfeed/contracts';
import type { HubLlmConfig } from '../../../platform/config.ts';
import type { LlmClient } from '../../../platform/llm/llm-client.ts';
import { createAnthropicClient, createOllamaClient, createOpenAiCompatibleClient } from '../../../platform/llm/providers/index.ts';

/** The hub's own model of each task; a task without one does not run on the hub. */
export type HubModels = Partial<Record<LlmTask, LlmClient>>;

/**
 * One client per task from the operator's `HUB_LLM_*`. The endpoint is operator configuration,
 * so it has no URL guard.
 */
export function createHubModels(config: HubLlmConfig | null): HubModels {
  if (!config) return {};
  const clients = new Map<string, LlmClient>();
  const clientFor = (model: string): LlmClient => {
    let client = clients.get(model);
    if (!client) {
      client =
        config.kind === 'anthropic'
          ? createAnthropicClient({ apiKey: config.apiKey!, model })
          : config.kind === 'ollama'
            ? createOllamaClient({ baseUrl: config.baseUrl!, model, apiKey: config.apiKey })
            : createOpenAiCompatibleClient({ baseUrl: config.baseUrl!, model, apiKey: config.apiKey });
      clients.set(model, client);
    }
    return client;
  };
  return Object.fromEntries(Object.entries(config.models).map(([task, model]) => [task, clientFor(model)])) as HubModels;
}

/** The same client for every task (tests). */
export function everyTask(client: LlmClient): HubModels {
  return Object.fromEntries(LLM_TASKS.map((task) => [task, client])) as HubModels;
}
