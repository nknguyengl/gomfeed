import { Inject, Injectable, Module, type DynamicModule, type OnModuleInit } from '@nestjs/common';
import { defineSchedule, type Jobs } from '../../platform/jobs.ts';
import { JOBS } from '../../platform/nest/tokens.ts';
import { IDENTITY_EVENTS, type IdentityEvents } from '../identity/index.ts';
import { IndustriesController, MyIndustriesController } from './adapters/http/industries-controller.ts';
import { LeadsController } from './adapters/http/leads-controller.ts';
import { TopicsController } from './adapters/http/topics-controller.ts';
import { IndustrySuggester } from './app/industry-suggester.ts';
import { SuggestRuns } from './app/suggest-runs.ts';
import { UserSuggestStore } from './app/user-suggest-store.ts';
import { LeadPipeline } from './app/lead-pipeline.ts';
import { releaseMemberLeads } from './app/lead-records.ts';
import { LeadSettingsService } from './app/lead-settings.ts';
import { LeadStore } from './app/lead-store.ts';

/**
 * Registers the lead schedules, each every minute: one pass of detect → score → draft (a single
 * schedule, so no two steps work on the same lead at once), and the claim and stale maintenance.
 * A member who leaves the workspace gives their leads back to the pool first. A new workspace takes
 * the industry suggestion its creator asked for before it existed.
 */
@Injectable()
class LeadsLifecycle implements OnModuleInit {
  constructor(
    @Inject(JOBS) private readonly jobs: Jobs,
    @Inject(IDENTITY_EVENTS) private readonly identity: IdentityEvents,
    private readonly pipeline: LeadPipeline,
    private readonly runs: SuggestRuns,
  ) {}

  onModuleInit(): void {
    this.identity.onMemberLeaving(async (tx, event) => {
      await releaseMemberLeads(tx, event.workspaceId, event.memberId);
    });
    this.identity.onWorkspaceCreated((event) => this.runs.adoptUserSuggestion(event.userId, event.workspaceId));
    const every = '* * * * *';
    this.jobs.register({
      schedules: [
        defineSchedule({ name: 'leads.pipeline', cron: every, run: (context) => this.pipeline.run(context).then(() => undefined) }),
        defineSchedule({ name: 'leads.maintain', cron: every, run: (context) => this.pipeline.maintain(context).then(() => undefined) }),
      ],
    });
  }
}

/**
 * Leads: lead settings, the detect → score → draft pipeline on the router's models, the lead list
 * and claims, and the lead writes of a member's decision. `register()` returns one shared
 * definition: the root and the approval module import the same instance, so the schedules and the
 * member hook are registered once.
 */
@Module({})
export class LeadsModule {
  private static definition: DynamicModule | undefined;

  static register(): DynamicModule {
    LeadsModule.definition ??= {
      module: LeadsModule,
      controllers: [TopicsController, LeadsController, IndustriesController, MyIndustriesController],
      providers: [LeadSettingsService, IndustrySuggester, SuggestRuns, LeadStore, LeadPipeline, LeadsLifecycle, UserSuggestStore],
      exports: [LeadPipeline, LeadStore],
    };
    return LeadsModule.definition;
  }
}
