import {
  Global,
  Inject,
  Injectable,
  Module,
  type DynamicModule,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
  type OnModuleInit,
} from '@nestjs/common';
import { APP_FILTER, APP_GUARD, DiscoveryModule } from '@nestjs/core';
import type pg from 'pg';
import type { RuntimeConfig } from '../config.ts';
import { assertConnectionRole, createPool } from '../db/pool.ts';
import { createTenantDb } from '../db/with-tenant.ts';
import { createPoolDb, POOL_DB } from '../db/with-pool.ts';
import { createJobs, type AnyJobDefinition, type Jobs } from '../jobs.ts';
import type { Logger } from '../logger.ts';
import type { Mailer } from '../mail/mailer.ts';
import { createResendMailer } from '../mail/resend-mailer.ts';
import { HubErrorFilter } from './error-filter.ts';
import { EventsController } from './events-controller.ts';
import { HealthController } from './health-controller.ts';
import { HealthProbe } from './health-probe.ts';
import { NotifyHub } from './notify-hub.ts';
import { createAccessVerifier } from './access-assertion.ts';
import { ScopeAudit, ScopeGuard } from './scope-guard.ts';
import { SystemAdminGuard } from './system-admin-guard.ts';
import { AgentAuthGuard, ApiKeyGuard, SessionGuard, TenantGuard } from './tenant-guard.ts';
import { TenantTransactionInterceptor, TenantTx } from './tenant-transaction.ts';
import { createSecrets } from '../secrets.ts';
import { APP_POOL, TENANT_DB, WORKER_POOL } from './db-tokens.ts';
import { ACCESS_VERIFIER, HUB_CONFIG, JOBS, LOGGER, MAILER, OPS_NOTIFIER, SECRETS, SYSTEM_ADMIN_CHECK, type SystemAdminCheck } from './tokens.ts';
import { createOpsNotifier, recordingOpsNotifier } from '../ops-notifier.ts';

/**
 * Boot and shutdown order of the platform in one place, so it does not depend on the order Nest
 * walks providers. Boot: role check, LISTEN, then pg-boss. Shutdown (after NotifyHub ended the
 * streams and the HTTP server closed): pg-boss, LISTEN, worker pool, app pool.
 */
@Injectable()
class PlatformLifecycle implements OnModuleInit, OnApplicationBootstrap, OnApplicationShutdown {
  constructor(
    @Inject(APP_POOL) private readonly appPool: pg.Pool,
    @Inject(WORKER_POOL) private readonly workerPool: pg.Pool,
    @Inject(JOBS) private readonly jobs: Jobs,
    private readonly hub: NotifyHub,
  ) {}

  async onModuleInit(): Promise<void> {
    try {
      await assertConnectionRole(this.appPool, { bypassRls: false });
      await this.hub.start();
    } catch (err) {
      // Boot failed: no shutdown hook will run, so release the pools here.
      await Promise.allSettled([this.workerPool.end(), this.appPool.end()]);
      throw err;
    }
  }

  onApplicationBootstrap(): Promise<void> {
    return this.jobs.start();
  }

  async onApplicationShutdown(): Promise<void> {
    await this.jobs.stop();
    await this.hub.stop();
    await this.workerPool.end();
    await this.appPool.end();
  }
}

export interface PlatformOptions {
  config: RuntimeConfig;
  logger: Logger;
  jobs: readonly AnyJobDefinition[];
  /**
   * Modules that provide what the platform consumes by token (SESSION_RESOLVER, AUTH, …). The
   * platform imports and re-exports them, so it never imports `modules/` by path.
   */
  providers: readonly DynamicModule[];
  /** Test seam: the transport used when the config turns mail on, in place of Resend. */
  mailer?: Mailer;
}

/**
 * Wraps the framework-agnostic platform (pools, withTenant, jobs, logger) as global providers.
 * The factories are the existing plain functions; only lifecycles move into Nest hooks.
 */
@Global()
@Module({})
export class PlatformModule {
  static forRoot(options: PlatformOptions): DynamicModule {
    const { config, logger } = options;
    return {
      module: PlatformModule,
      imports: [DiscoveryModule, ...options.providers],
      controllers: [EventsController, HealthController],
      providers: [
        { provide: HUB_CONFIG, useValue: config },
        { provide: LOGGER, useValue: logger },
        {
          provide: APP_POOL,
          useFactory: () =>
            createPool({ connectionString: config.DATABASE_URL, max: config.DB_POOL_MAX, applicationName: 'hub-app' }, logger),
        },
        {
          provide: WORKER_POOL,
          useFactory: () =>
            createPool(
              { connectionString: config.DATABASE_URL, max: config.DB_WORKER_POOL_MAX, applicationName: 'hub-worker' },
              logger,
            ),
        },
        { provide: SECRETS, useFactory: () => createSecrets(config.HUB_KEK) },
        {
          provide: MAILER,
          useFactory: (): Mailer | null => (config.MAIL ? (options.mailer ?? createResendMailer(config.MAIL)) : null),
        },
        { provide: SYSTEM_ADMIN_CHECK, useValue: ((userId) => config.SYSTEM_ADMINS.has(userId.toLowerCase())) satisfies SystemAdminCheck },
        { provide: ACCESS_VERIFIER, useFactory: () => (config.ACCESS ? createAccessVerifier(config.ACCESS) : null) },
        {
          provide: OPS_NOTIFIER,
          useFactory: (pool: pg.Pool) => recordingOpsNotifier(createOpsNotifier(config.OPS_TELEGRAM, logger), pool, logger),
          inject: [APP_POOL],
        },
        { provide: TENANT_DB, useFactory: (pool: pg.Pool) => createTenantDb(pool), inject: [APP_POOL] },
        { provide: POOL_DB, useFactory: (pool: pg.Pool) => createPoolDb(pool), inject: [WORKER_POOL] },
        {
          provide: JOBS,
          useFactory: (workerPool: pg.Pool, tenantTx: TenantTx) =>
            createJobs({
              connectionString: config.DATABASE_URL,
              tenantDb: createTenantDb(workerPool),
              logger,
              definitions: options.jobs,
              wrap: (workspaceId, tx, fn) => tenantTx.run(workspaceId, tx, fn),
            }),
          inject: [WORKER_POOL, TenantTx],
        },
        TenantTx,
        TenantGuard,
        SessionGuard,
        AgentAuthGuard,
        ApiKeyGuard,
        SystemAdminGuard,
        TenantTransactionInterceptor,
        NotifyHub,
        ScopeAudit,
        HealthProbe,
        PlatformLifecycle,
        { provide: APP_GUARD, useClass: ScopeGuard },
        { provide: APP_FILTER, useClass: HubErrorFilter },
      ],
      exports: [
        HUB_CONFIG,
        LOGGER,
        APP_POOL,
        TENANT_DB,
        POOL_DB,
        SECRETS,
        MAILER,
        OPS_NOTIFIER,
        JOBS,
        TenantTx,
        TenantGuard,
        SessionGuard,
        AgentAuthGuard,
        ApiKeyGuard,
        SystemAdminGuard,
        SYSTEM_ADMIN_CHECK,
        ACCESS_VERIFIER,
        TenantTransactionInterceptor,
        NotifyHub,
        ...options.providers,
      ],
    };
  }
}
