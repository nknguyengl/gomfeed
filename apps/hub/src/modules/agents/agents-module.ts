import { Inject, Injectable, Module, type DynamicModule, type OnModuleInit } from '@nestjs/common';
import { z } from 'zod';
import type { RuntimeConfig } from '../../platform/config.ts';
import type { TenantDb } from '../../platform/db/with-tenant.ts';
import { defineJob, defineSchedule, type Jobs } from '../../platform/jobs.ts';
import { TENANT_DB } from '../../platform/nest/db-tokens.ts';
import { AGENT_AUTHENTICATOR, HUB_CONFIG, JOBS, type AgentAuthenticator } from '../../platform/nest/tokens.ts';
import { IDENTITY_EVENTS, type IdentityEvents } from '../identity/index.ts';
import { ARTIFACT_STORE, createArtifactStore } from './adapters/artifact-store.ts';
import { AgentController } from './adapters/http/agent-controller.ts';
import { AgentJobsController, AgentsAdminController, ArtifactsController } from './adapters/http/agents-admin-controller.ts';
import { AgentAccess } from './app/agent-access.ts';
import { AgentArtifacts } from './app/agent-artifacts.ts';
import { AgentHooks } from './app/agent-hooks.ts';
import { AgentJobsService } from './app/agent-jobs.ts';
import { AgentPoll } from './app/agent-poll.ts';
import { AgentReaper } from './app/agent-reaper.ts';
import { AgentRegistry } from './app/agent-registry.ts';
import { AgentRests } from './app/agent-rests.ts';

/**
 * Background work of the agents module: the reaper every minute, and revoking the agents of a
 * member who left the workspace. That runs as a job (not inside the identity event) so it is
 * retried, and inside a `TenantTx` frame like every job.
 */
@Injectable()
class AgentsLifecycle implements OnModuleInit {
  constructor(
    @Inject(JOBS) private readonly jobs: Jobs,
    @Inject(TENANT_DB) private readonly tenantDb: TenantDb,
    @Inject(IDENTITY_EVENTS) private readonly identity: IdentityEvents,
    private readonly registry: AgentRegistry,
    private readonly reaper: AgentReaper,
  ) {}

  onModuleInit(): void {
    const revokeMember = defineJob({
      name: 'agents.revoke-member',
      ids: { userId: z.uuid() },
      load: async (_tx, payload) => payload,
      handle: async (_tx, payload) => {
        await this.registry.revokeOwnedBy(payload.userId);
      },
    });
    const reap = defineSchedule({ name: 'agents.reap', cron: '* * * * *', run: (context) => this.reaper.reap(context).then(() => undefined) });
    this.jobs.register({ jobs: [revokeMember], schedules: [reap] });
    this.identity.onMemberRemoved(async (event) => {
      const userId = z.uuid().safeParse(event.userId);
      if (!userId.success) return;
      await this.tenantDb.withTenant(event.workspaceId, (tx) =>
        this.jobs.send(tx, revokeMember, { workspaceId: event.workspaceId, userId: userId.data }),
      );
    });
  }
}

/**
 * Agents: enrollment, the `/agent/v1` protocol, the job queue and its reaper, artifacts. Mounted
 * through the platform (`PlatformOptions.providers`) because it provides AGENT_AUTHENTICATOR to the
 * platform's `AgentAuthGuard`.
 */
@Module({})
export class AgentsModule {
  static register(): DynamicModule {
    return {
      module: AgentsModule,
      controllers: [AgentController, AgentsAdminController, AgentJobsController, ArtifactsController],
      providers: [
        AgentHooks,
        AgentJobsService,
        AgentRegistry,
        AgentRests,
        AgentAccess,
        AgentArtifacts,
        AgentPoll,
        AgentReaper,
        AgentsLifecycle,
        {
          provide: ARTIFACT_STORE,
          useFactory: (config: RuntimeConfig) => createArtifactStore(config.ARTIFACT_STORE),
          inject: [HUB_CONFIG],
        },
        {
          provide: AGENT_AUTHENTICATOR,
          useFactory: (access: AgentAccess): AgentAuthenticator => access.authenticate,
          inject: [AgentAccess],
        },
      ],
      exports: [AGENT_AUTHENTICATOR, AgentHooks, AgentJobsService, AgentRegistry, AgentReaper, AgentRests],
    };
  }
}
