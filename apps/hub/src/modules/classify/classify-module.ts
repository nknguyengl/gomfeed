import { Inject, Injectable, Module, type DynamicModule, type OnModuleInit } from '@nestjs/common';
import { defineSchedule, type Jobs } from '../../platform/jobs.ts';
import { JOBS } from '../../platform/nest/tokens.ts';
import { ItemStore } from '../collect/index.ts';
import { ClassifyRunner } from './app/classify-runner.ts';
import { PoolClassifier } from './app/pool-classifier.ts';

/**
 * Registers `classify.tick` (a workspace without a model for `classify`, no route and no hub
 * default, is skipped) and `classify.pool-tick` (the industry pool, on the hub's model).
 */
@Injectable()
class ClassifyLifecycle implements OnModuleInit {
  constructor(
    @Inject(JOBS) private readonly jobs: Jobs,
    private readonly runner: ClassifyRunner,
    private readonly pool: PoolClassifier,
  ) {}

  onModuleInit(): void {
    const tick = defineSchedule({ name: 'classify.tick', cron: '* * * * *', run: (context) => this.runner.tick(context).then(() => undefined) });
    const poolTick = defineSchedule({ name: 'classify.pool-tick', cron: '* * * * *', run: () => this.pool.tick().then(() => undefined) });
    this.jobs.register({ schedules: [tick, poolTick] });
  }
}

/** Classify: topic labels for collected items, from the model each workspace routes `classify` to (`LlmRouter`). */
@Module({})
export class ClassifyModule {
  static register(): DynamicModule {
    return {
      module: ClassifyModule,
      providers: [
        // Stateless over TenantTx, so this module keeps its own instance instead of importing collect's.
        ItemStore,
        ClassifyRunner,
        PoolClassifier,
        ClassifyLifecycle,
      ],
      exports: [ClassifyRunner],
    };
  }
}
