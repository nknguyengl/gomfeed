import { Inject, Injectable, Module, type DynamicModule, type OnApplicationShutdown, type OnModuleInit } from '@nestjs/common';
import { fromNodeHeaders } from 'better-auth/node';
import type pg from 'pg';
import type { RuntimeConfig } from '../../platform/config.ts';
import { assertConnectionRole, createPool } from '../../platform/db/pool.ts';
import type { TenantDb, Tx } from '../../platform/db/with-tenant.ts';
import { defineSchedule, type Jobs } from '../../platform/jobs.ts';
import type { Logger } from '../../platform/logger.ts';
import type { Mailer } from '../../platform/mail/mailer.ts';
import {
  API_KEY_AUTHENTICATOR,
  AUTH,
  HUB_CONFIG,
  JOBS,
  LOGGER,
  MAILER,
  MEMBERSHIP_RESOLVER,
  PERMISSION_CHECKER,
  SECRETS,
  SESSION_RESOLVER,
  type ApiKeyAuthenticator,
  type MembershipResolver,
  type PermissionChecker,
  type SessionResolver,
} from '../../platform/nest/tokens.ts';
import { APP_POOL, TENANT_DB } from '../../platform/nest/db-tokens.ts';
import type { Secrets } from '../../platform/secrets.ts';
import { hasPermissionName } from './access-control.ts';
import { ApiKeysController } from './adapters/http/api-keys-controller.ts';
import { AuditController } from './adapters/http/audit-controller.ts';
import { MeController } from './adapters/http/me-controller.ts';
import { MemberLinksController } from './adapters/http/member-links-controller.ts';
import { PublicConfigController } from './adapters/http/public-config-controller.ts';
import { SettingsController } from './adapters/http/settings-controller.ts';
import { WorkspaceDeletionController } from './adapters/http/workspace-deletion-controller.ts';
import { API_KEY_ACCESS, AUTH_TABLES, IDENTITY_EVENTS, SYSTEM_ADMIN, SYSTEM_READS, SYSTEM_SIGNALS } from './adapters/http/identity-tokens.ts';
import { SystemAuditController } from './adapters/http/system-audit-controller.ts';
import { SystemDiscoveryController } from './adapters/http/system-discovery-controller.ts';
import { SystemIndustriesController } from './adapters/http/system-industries-controller.ts';
import { SystemMeController } from './adapters/http/system-me-controller.ts';
import { SystemSignalsController } from './adapters/http/system-signals-controller.ts';
import { SystemUsersController } from './adapters/http/system-users-controller.ts';
import { SystemWorkspacesController } from './adapters/http/system-workspaces-controller.ts';
import { MembersController } from './adapters/http/members-controller.ts';
import { SystemWriteGate } from './adapters/http/system-write-gate.ts';
import { createAuthTables, type AuthTables } from './adapters/auth-tables.ts';
import { createApiKeyAccess, type ApiKeyAccess } from './app/api-key-access.ts';
import { ApiKeys } from './app/api-keys.ts';
import { createIdentityAuth, type IdentityAuth } from './app/identity-auth.ts';
import { createIdentityEvents, type IdentityEvents } from './app/identity-events.ts';
import { MemberLinks } from './app/member-links.ts';
import { SignalFeed } from './app/signal-feed.ts';
import { runSignalAlertTick } from './system-signal-alerts.ts';
import { createSystemSignals, pruneSignals, type SystemSignals } from './system-signal-reads.ts';
import { purgeYoutubeData } from './app/youtube-retention.ts';
import { purgeDeletedWorkspaces, WorkspaceDeletion } from './app/workspace-deletion.ts';
import { createSystemAdmin, createSystemAdminPool, type SystemAdmin } from './system-admin.ts';
import { createSystemReads, type SystemReads } from './system-admin-reads.ts';

export type { IdentityAuth } from './app/identity-auth.ts';
export { IDENTITY_EVENTS } from './adapters/http/identity-tokens.ts';

/**
 * Daily at 03:00 UTC, deleted workspaces past their retention period are removed for good.
 * Daily at 03:45 UTC, signals past their retention go; every minute, the threshold alerts of the
 * signal room are brought up to date.
 */
@Injectable()
class IdentityLifecycle implements OnModuleInit {
  constructor(
    @Inject(HUB_CONFIG) private readonly config: RuntimeConfig,
    @Inject(JOBS) private readonly jobs: Jobs,
    @Inject(APP_POOL) private readonly appPool: pg.Pool,
    @Inject(TENANT_DB) private readonly tenantDb: TenantDb,
    @Inject(LOGGER) private readonly logger: Logger,
  ) {}

  onModuleInit(): void {
    const purge = defineSchedule({
      name: 'identity.purge-deleted-workspaces',
      cron: '0 3 * * *',
      run: async () => {
        const summary = await purgeDeletedWorkspaces({
          appPool: this.appPool,
          tenantDb: this.tenantDb,
          logger: this.logger,
          purgeJobs: (workspaceId) => this.jobs.purgeWorkspace(workspaceId),
        });
        if (summary.purged + summary.failed > 0) this.logger.info(summary, 'deleted workspaces purge run');
      },
    });
    const signals = defineSchedule({
      name: 'signals.prune',
      cron: '45 3 * * *',
      run: async () => {
        await pruneSignals({ systemDatabaseUrl: this.config.SYSTEM_DATABASE_URL, logger: this.logger });
      },
    });
    const alerts = defineSchedule({
      name: 'signals.alert-tick',
      cron: '* * * * *',
      run: async () => {
        await runSignalAlertTick({
          systemDatabaseUrl: this.config.SYSTEM_DATABASE_URL,
          logger: this.logger,
          poolWithoutClassify: this.config.POOL && !this.config.HUB_LLM?.models.classify,
        });
      },
    });
    const youtube = defineSchedule({
      name: 'collect.purge-youtube',
      cron: '15 4 * * *',
      run: async () => {
        await purgeYoutubeData({ systemDatabaseUrl: this.config.SYSTEM_DATABASE_URL, logger: this.logger });
      },
    });
    this.jobs.register({ schedules: [purge, signals, alerts, youtube] });
  }
}

/**
 * The back office's hub_system pool, private to this module (no token hands it out). With system
 * admins configured, boot checks the role bypasses RLS and refuses to start otherwise; without
 * any, nothing ever connects. Closed when the hub shuts down.
 */
@Injectable()
class SystemAdminConnection implements OnModuleInit, OnApplicationShutdown {
  readonly pool: pg.Pool;

  constructor(
    @Inject(HUB_CONFIG) private readonly config: RuntimeConfig,
    @Inject(LOGGER) private readonly logger: Logger,
  ) {
    this.pool = createSystemAdminPool(config.SYSTEM_DATABASE_URL, logger);
  }

  async onModuleInit(): Promise<void> {
    if (this.config.SYSTEM_ADMINS.size === 0) return;
    if (!this.config.ACCESS) this.logger.warn('HUB_SYSTEM_ADMINS is set without HUB_ACCESS_TEAM_DOMAIN/HUB_ACCESS_AUD: the back office is not behind Cloudflare Access');
    try {
      await assertConnectionRole(this.pool, { bypassRls: true });
    } catch (err) {
      await this.pool.end().catch(() => undefined);
      throw new Error(`SYSTEM_DATABASE_URL is not usable for the back office (HUB_SYSTEM_ADMINS is set): ${(err as Error).message}`, { cause: err });
    }
  }

  /** A one-connection pool for a single multi-workspace write; the caller closes it. */
  openBulkPool(): pg.Pool {
    return createPool({ connectionString: this.config.SYSTEM_DATABASE_URL, max: 1, applicationName: 'hub-system-bulk' }, this.logger);
  }

  async onApplicationShutdown(): Promise<void> {
    if (!this.pool.ended) await this.pool.end();
  }
}

/**
 * Identity on Nest: better-auth (mounted raw by `createHubApp` at `/api/auth/*`), the session,
 * membership and permission providers the platform guards consume, the hub's own identity
 * routes, and members' chats on bot channels (`MemberLinks`). Members and invitations are read
 * through hub routes (`MembersController`) but changed through better-auth's organization
 * endpoints, whose hooks write the audit trail.
 */
@Module({})
export class IdentityModule {
  static register(): DynamicModule {
    return {
      module: IdentityModule,
      controllers: [
        PublicConfigController,
        MeController,
        SettingsController,
        WorkspaceDeletionController,
        AuditController,
        MemberLinksController,
        ApiKeysController,
        MembersController,
        SystemMeController,
        SystemWorkspacesController,
        SystemUsersController,
        SystemIndustriesController,
        SystemDiscoveryController,
        SystemAuditController,
        SystemSignalsController,
      ],
      providers: [
        { provide: AUTH_TABLES, useFactory: (pool: pg.Pool) => createAuthTables(pool), inject: [APP_POOL] },
        { provide: IDENTITY_EVENTS, useFactory: (logger: Logger) => createIdentityEvents(logger), inject: [LOGGER] },
        {
          provide: API_KEY_ACCESS,
          useFactory: (pool: pg.Pool, tenantDb: TenantDb, logger: Logger): ApiKeyAccess => createApiKeyAccess(pool, tenantDb, logger),
          inject: [APP_POOL, TENANT_DB, LOGGER],
        },
        { provide: API_KEY_AUTHENTICATOR, useFactory: (keys: ApiKeyAccess): ApiKeyAuthenticator => keys.authenticate, inject: [API_KEY_ACCESS] },
        {
          provide: AUTH,
          useFactory: (
            pool: pg.Pool,
            config: RuntimeConfig,
            tenantDb: TenantDb,
            secrets: Secrets<Tx>,
            tables: AuthTables,
            events: IdentityEvents,
            logger: Logger,
            mailer: Mailer | null,
            keys: ApiKeyAccess,
          ): IdentityAuth =>
            createIdentityAuth(
              pool,
              {
                secret: config.BETTER_AUTH_SECRET,
                baseURL: config.BETTER_AUTH_URL,
                trustedOrigins: config.HUB_TRUSTED_ORIGINS,
                mailer,
                onPasswordChange: (userId, how) => keys.revokeAll(userId, how),
                social: config.SOCIAL,
              },
              { tenantDb, secrets, tables, events, logger },
            ),
          inject: [APP_POOL, HUB_CONFIG, TENANT_DB, SECRETS, AUTH_TABLES, IDENTITY_EVENTS, LOGGER, MAILER, API_KEY_ACCESS],
        },
        {
          provide: SESSION_RESOLVER,
          useFactory:
            (auth: IdentityAuth): SessionResolver =>
            async (headers) => {
              const result = await auth.api.getSession({ headers: fromNodeHeaders(headers) });
              if (!result) return null;
              return {
                userId: result.user.id,
                email: result.user.email,
                name: result.user.name,
                activeOrganizationId: (result.session as { activeOrganizationId?: string | null }).activeOrganizationId ?? null,
              };
            },
          inject: [AUTH],
        },
        {
          provide: MEMBERSHIP_RESOLVER,
          useFactory: (tables: AuthTables): MembershipResolver => (userId, workspaceId) => tables.membership(userId, workspaceId),
          inject: [AUTH_TABLES],
        },
        { provide: PERMISSION_CHECKER, useValue: hasPermissionName satisfies PermissionChecker },
        MemberLinks,
        ApiKeys,
        SystemWriteGate,
        WorkspaceDeletion,
        IdentityLifecycle,
        SystemAdminConnection,
        {
          provide: SYSTEM_ADMIN,
          useFactory: (connection: SystemAdminConnection): SystemAdmin => createSystemAdmin(connection.pool, { openBulkPool: () => connection.openBulkPool() }),
          inject: [SystemAdminConnection],
        },
        {
          provide: SYSTEM_READS,
          useFactory: (connection: SystemAdminConnection): SystemReads => createSystemReads(connection.pool),
          inject: [SystemAdminConnection],
        },
        {
          provide: SYSTEM_SIGNALS,
          useFactory: (connection: SystemAdminConnection): SystemSignals => createSystemSignals(connection.pool),
          inject: [SystemAdminConnection],
        },
        SignalFeed,
      ],
      exports: [AUTH, SESSION_RESOLVER, MEMBERSHIP_RESOLVER, PERMISSION_CHECKER, API_KEY_AUTHENTICATOR, IDENTITY_EVENTS, AUTH_TABLES, MemberLinks, ApiKeys],
    };
  }
}
