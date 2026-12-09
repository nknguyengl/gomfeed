import { Inject, Injectable, Module, type DynamicModule, type OnModuleInit } from '@nestjs/common';
import { defineSchedule, type Jobs } from '../../platform/jobs.ts';
import { JOBS } from '../../platform/nest/tokens.ts';
import { AccountsModule } from '../accounts/index.ts';
import { AgentHooks } from '../agents/index.ts';
import { RepliesController } from './adapters/http/replies-controller.ts';
import { ReplyStore } from './app/reply-store.ts';
import { ReplyTracker } from './app/reply-tracker.ts';

/** The reply check tick, and check results into replies. */
@Injectable()
class TrackingLifecycle implements OnModuleInit {
  constructor(
    @Inject(JOBS) private readonly jobs: Jobs,
    private readonly hooks: AgentHooks,
    private readonly tracker: ReplyTracker,
  ) {}

  onModuleInit(): void {
    const tick = defineSchedule({ name: 'tracking.tick', cron: '* * * * *', run: (context) => this.tracker.tick(context).then(() => undefined) });
    this.jobs.register({ schedules: [tick] });
    this.hooks.register({
      jobFinished: (job) => this.tracker.jobFinished(job),
      jobCancelled: (job) => this.tracker.jobCancelled(job),
    });
  }
}

/** Tracking: replies under the comments the workspace posted, checked on a decreasing schedule. */
@Module({})
export class TrackingModule {
  static register(): DynamicModule {
    return {
      module: TrackingModule,
      imports: [AccountsModule.register()],
      controllers: [RepliesController],
      providers: [ReplyTracker, ReplyStore, TrackingLifecycle],
      exports: [ReplyTracker],
    };
  }
}
