import { Inject, Injectable, Module, type BeforeApplicationShutdown, type DynamicModule, type OnModuleInit } from '@nestjs/common';
import { defineSchedule, type Jobs } from '../../platform/jobs.ts';
import { JOBS } from '../../platform/nest/tokens.ts';
import { AccountsModule } from '../accounts/index.ts';
import { AgentHooks } from '../agents/index.ts';
import { ItemsController } from './adapters/http/items-controller.ts';
import { SourcesController } from './adapters/http/sources-controller.ts';
import type { RsshubFetcher } from './adapters/rsshub-client.ts';
import { createRsshubSupervisor } from './adapters/rsshub-supervisor.ts';
import { CollectRunner, RSSHUB_FETCHER } from './app/collect-runner.ts';
import { ItemStore } from './app/item-store.ts';
import { PublicReadGates } from './app/public-read.ts';
import { TiktokSearchBudget, YoutubeSearchBudget } from './app/youtube-search-budget.ts';
import { PoolCollector } from './app/pool-collector.ts';
import { PoolDelivery } from './app/pool-delivery.ts';
import { PoolStore } from './app/pool-store.ts';
import { RsshubSlots } from './app/rsshub-slots.ts';
import { SourcesService } from './app/sources-service.ts';

/**
 * The scheduler tick and run-now reads, the pool tick, agent results into items, and on shutdown
 * the RSSHub worker stopped and the reads in flight stored (before the platform closes the pools).
 */
@Injectable()
class CollectLifecycle implements OnModuleInit, BeforeApplicationShutdown {
  constructor(
    @Inject(JOBS) private readonly jobs: Jobs,
    private readonly hooks: AgentHooks,
    private readonly runner: CollectRunner,
    private readonly pool: PoolCollector,
  ) {}

  onModuleInit(): void {
    const tick = defineSchedule({ name: 'collect.tick', cron: '* * * * *', run: (context) => this.runner.tick(context).then(() => undefined) });
    const poolTick = defineSchedule({ name: 'collect.pool-tick', cron: '* * * * *', run: () => this.pool.tick().then(() => undefined) });
    this.jobs.register({ jobs: [this.runner.fetchJob], schedules: [tick, poolTick] });
    this.hooks.register({ jobFinished: (job) => this.runner.jobFinished(job) });
  }

  async beforeApplicationShutdown(): Promise<void> {
    this.pool.stop();
    await this.runner.close();
    await this.pool.idle();
  }
}

export interface CollectOptions {
  /** Replaces the RSSHub worker (tests: a fake that never touches the network). */
  rsshub?: RsshubFetcher;
}

/** Collect: sources, runs, the scheduler, and the items the workspace collected. */
@Module({})
export class CollectModule {
  static register(options: CollectOptions = {}): DynamicModule {
    return {
      module: CollectModule,
      imports: [AccountsModule.register()],
      controllers: [SourcesController, ItemsController],
      providers: [
        ItemStore,
        SourcesService,
        RsshubSlots,
        CollectRunner,
        PoolStore,
        PoolDelivery,
        PoolCollector,
        YoutubeSearchBudget,
        TiktokSearchBudget,
        PublicReadGates,
        CollectLifecycle,
        options.rsshub ? { provide: RSSHUB_FETCHER, useValue: options.rsshub } : { provide: RSSHUB_FETCHER, useFactory: () => createRsshubSupervisor() },
      ],
      // Discovery imports this same definition for the reader and its slots (see DiscoveryModule).
      exports: [ItemStore, CollectRunner, RsshubSlots, RSSHUB_FETCHER],
    };
  }
}
