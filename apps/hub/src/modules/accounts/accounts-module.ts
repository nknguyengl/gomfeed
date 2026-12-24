import { Injectable, Module, type DynamicModule, type OnModuleInit } from '@nestjs/common';
import { AgentHooks } from '../agents/index.ts';
import { AccountsController } from './adapters/http/accounts-controller.ts';
import { SocialAccounts } from './app/social-accounts.ts';

/**
 * Keeps accounts in step with their agents: released on revoke, health updated per finished job,
 * and the current assignment for jobs that must follow their account.
 */
@Injectable()
class AccountsLifecycle implements OnModuleInit {
  constructor(
    private readonly hooks: AgentHooks,
    private readonly accounts: SocialAccounts,
  ) {}

  onModuleInit(): void {
    this.hooks.register({
      agentRevoked: (agentId) => this.accounts.releaseAgent(agentId),
      jobFinished: (job) => this.accounts.recordRun(job),
      jobRecorded: (job) => this.accounts.restAgentAfterCheckpoints(job),
      accountAssignment: (socialAccountId) => this.accounts.assignment(socialAccountId),
    });
  }
}

/**
 * Social accounts: which agent profile holds each login, who may use it, and its health.
 * `register()` returns one shared definition: the root and every module that needs
 * `SocialAccounts` import the same instance, so the agent hooks are registered once.
 */
@Module({})
export class AccountsModule {
  private static definition: DynamicModule | undefined;

  static register(): DynamicModule {
    AccountsModule.definition ??= {
      module: AccountsModule,
      controllers: [AccountsController],
      providers: [SocialAccounts, AccountsLifecycle],
      exports: [SocialAccounts],
    };
    return AccountsModule.definition;
  }
}
