import { Module, type DynamicModule } from '@nestjs/common';
import type { RuntimeConfig } from '../../platform/config.ts';
import type { Logger } from '../../platform/logger.ts';
import { createUrlGuard } from '../../platform/llm/ssrf-guard.ts';
import { HUB_CONFIG, LOGGER } from '../../platform/nest/tokens.ts';
import { LlmController } from './adapters/http/llm-controller.ts';
import { createHubModels, type HubModels } from './app/hub-models.ts';
import { LlmProviders } from './app/llm-providers.ts';
import { LLM_HUB_DEFAULT, LLM_NETWORK, LLM_WORKSPACE_ROUTING, LlmRouter } from './app/llm-router.ts';
import type { ProviderNetwork } from './app/provider-models.ts';

export interface LlmOptions {
  /** Replaces the hub's models (tests); `{}`: the hub runs no task. */
  hubModels?: HubModels;
  /** Replaces the network of workspace providers (tests). The URL guard still applies. */
  fetch?: typeof fetch;
}

/**
 * LLM: the providers each workspace configures, which one runs each task, and the call log.
 * Global, so the modules that run tasks (classify, leads) inject `LlmRouter` without importing it.
 */
@Module({})
export class LlmModule {
  static register(options: LlmOptions = {}): DynamicModule {
    return {
      module: LlmModule,
      global: true,
      controllers: [LlmController],
      providers: [
        LlmRouter,
        LlmProviders,
        options.hubModels !== undefined
          ? { provide: LLM_HUB_DEFAULT, useValue: options.hubModels }
          : {
              provide: LLM_HUB_DEFAULT,
              useFactory: (config: RuntimeConfig, logger: Logger): HubModels => {
                if (config.HUB_LLM?.legacy) {
                  logger.warn('HUB_OLLAMA_URL and HUB_CLASSIFY_MODEL are deprecated: set HUB_LLM_KIND=ollama, HUB_LLM_BASE_URL and HUB_LLM_MODEL_CLASSIFY');
                }
                return createHubModels(config.HUB_LLM);
              },
              inject: [HUB_CONFIG, LOGGER],
            },
        { provide: LLM_WORKSPACE_ROUTING, useFactory: (config: RuntimeConfig): boolean => config.WORKSPACE_LLM, inject: [HUB_CONFIG] },
        {
          provide: LLM_NETWORK,
          useFactory: (config: RuntimeConfig): ProviderNetwork => ({
            guard: createUrlGuard({ allowedHosts: config.LLM_ALLOWED_HOSTS }),
            ...(options.fetch ? { fetch: options.fetch } : {}),
          }),
          inject: [HUB_CONFIG],
        },
      ],
      exports: [LlmRouter],
    };
  }
}
