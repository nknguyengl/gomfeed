import { Injectable, Module, type DynamicModule, type OnModuleInit } from '@nestjs/common';
import { AccountsModule } from '../accounts/index.ts';
import { AgentHooks } from '../agents/index.ts';
import { LeadsModule } from '../leads/index.ts';
import { OutreachController } from './adapters/http/outreach-controller.ts';
import { OUTREACH_CLOCK, type OutreachClock, type OutreachOptions } from './app/outreach-clock.ts';
import { OutreachPosts } from './app/outreach-posts.ts';
import { OutreachSettingsStore } from './app/outreach-settings.ts';
import { PostTracker } from './app/post-tracker.ts';
import { WriteBudget } from './app/write-budget.ts';

/** Follows the comments approvals queued along their agent jobs. */
@Injectable()
class OutreachLifecycle implements OnModuleInit {
  constructor(
    private readonly hooks: AgentHooks,
    private readonly tracker: PostTracker,
  ) {}

  onModuleInit(): void {
    this.hooks.register({
      holdsAgent: (agentId) => this.tracker.holdsAgent(agentId),
      admitWrite: (job) => this.tracker.admitWrite(job),
      expiredWrites: () => this.tracker.expiredWrites(),
      jobStarted: (job) => this.tracker.jobStarted(job),
      jobCancelled: (job) => this.tracker.jobCancelled(job),
      jobFinished: (job) => this.tracker.jobFinished(job),
      writeSettled: (job) => this.tracker.writeSettled(job),
    });
  }
}

/**
 * Outreach: the write budget every approval reserves a slot of, the `write.comment` jobs it
 * queues followed to the comment on the page, the writes people must resolve, and the outreach
 * settings (posting hours, auto-post). Imported once, by the approval module, which is what
 * approves: registering it twice would follow every job twice.
 */
@Module({})
export class OutreachModule {
  static register(options: OutreachOptions = {}): DynamicModule {
    const clock: OutreachClock = options.now ?? (() => new Date());
    return {
      module: OutreachModule,
      imports: [AccountsModule.register(), LeadsModule.register()],
      controllers: [OutreachController],
      providers: [{ provide: OUTREACH_CLOCK, useValue: clock }, WriteBudget, PostTracker, OutreachPosts, OutreachSettingsStore, OutreachLifecycle],
      exports: [WriteBudget, OutreachSettingsStore],
    };
  }
}
