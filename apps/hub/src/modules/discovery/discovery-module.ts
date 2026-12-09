import { Inject, Injectable, Module, type BeforeApplicationShutdown, type DynamicModule, type OnModuleInit } from '@nestjs/common';
import type { RuntimeConfig } from '../../platform/config.ts';
import { defineSchedule, type Jobs } from '../../platform/jobs.ts';
import { GROUP_SEARCH_RUNNER, HUB_CONFIG, JOBS } from '../../platform/nest/tokens.ts';
import { bingEngine, duckDuckGoEngine, serperEngine, type GroupSearchEngine } from './adapters/group-search-engines.ts';
import { GROUP_SEARCH_ENGINES, GroupFinder, SEARCH_PAUSE, sleep, type SearchPause } from './app/group-finder.ts';
import { GroupNotices } from './app/group-notices.ts';
import { GroupProber } from './app/group-prober.ts';
import { GroupReviewer } from './app/group-reviewer.ts';
import { GroupStore } from './app/group-store.ts';

/** Registers discovery's schedules; on shutdown no new run starts and the ones in flight finish. */
@Injectable()
class DiscoveryLifecycle implements OnModuleInit, BeforeApplicationShutdown {
  constructor(
    @Inject(JOBS) private readonly jobs: Jobs,
    private readonly prober: GroupProber,
    private readonly finder: GroupFinder,
    private readonly reviewer: GroupReviewer,
  ) {}

  onModuleInit(): void {
    const probeTick = defineSchedule({ name: 'discovery.probe-tick', cron: '*/2 * * * *', run: () => this.prober.tick().then(() => undefined) });
    // A search run paces its requests over minutes: the schedule starts it and does not wait.
    const findTick = defineSchedule({
      name: 'discovery.find-tick',
      cron: '17 * * * *',
      run: () => {
        void this.finder.tick();
        return Promise.resolve();
      },
    });
    const reviewTick = defineSchedule({ name: 'discovery.review-tick', cron: '41 * * * *', run: () => this.reviewer.tick().then(() => undefined) });
    // Monday 01:00 UTC, 08:00 in Vietnam.
    const weeklySummary = defineSchedule({ name: 'discovery.weekly-summary', cron: '0 1 * * 1', run: () => this.reviewer.weeklySummary().then(() => undefined) });
    this.jobs.register({ schedules: [probeTick, findTick, reviewTick, weeklySummary] });
  }

  async beforeApplicationShutdown(): Promise<void> {
    this.prober.stop();
    this.finder.stop();
    this.reviewer.stop();
    await Promise.all([this.prober.idle(), this.finder.idle(), this.reviewer.idle()]);
  }
}

/** Serper first and Bing's page as the fallback when there is a key; else the free engines. */
const defaultEngines = (serperKey: string | null): GroupSearchEngine[] =>
  serperKey ? [serperEngine(serperKey), bingEngine()] : [duckDuckGoEngine(), bingEngine()];

export interface DiscoveryOptions {
  /** Replace the web search engines (tests: fakes that never touch the network). */
  engines?: GroupSearchEngine[];
  /** Replaces the wait between search requests (tests: none). */
  pause?: SearchPause;
}

/**
 * Facebook group discovery: finds public groups where an industry's buyers post, measures them,
 * and adds the ones that pass to the industry's catalog. Hub-wide; it reads no workspace's data.
 */
@Module({})
export class DiscoveryModule {
  /**
   * `collect` is the CollectModule definition the app imports: the same object, so discovery
   * shares its reader and reader slots instead of getting a second instance of them.
   */
  static register(collect: DynamicModule, options: DiscoveryOptions = {}): DynamicModule {
    return {
      module: DiscoveryModule,
      // Global for GROUP_SEARCH_RUNNER only: the back office's run action injects it.
      global: true,
      imports: [collect],
      providers: [
        GroupStore,
        GroupNotices,
        GroupProber,
        GroupFinder,
        GroupReviewer,
        DiscoveryLifecycle,
        {
          provide: GROUP_SEARCH_ENGINES,
          inject: [HUB_CONFIG],
          useFactory: (config: Pick<RuntimeConfig, 'SERPER_API_KEY'>) => options.engines ?? defaultEngines(config.SERPER_API_KEY),
        },
        { provide: SEARCH_PAUSE, useValue: options.pause ?? sleep },
        { provide: GROUP_SEARCH_RUNNER, useExisting: GroupFinder },
      ],
      exports: [GROUP_SEARCH_RUNNER],
    };
  }
}
