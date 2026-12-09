import { Body, Controller, Get, Inject, Module, Post, Req, type DynamicModule } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import type { Request } from 'express';
import { z } from 'zod';
import type { TenantDb, Tx } from '../../src/platform/db/with-tenant.ts';
import { notify, NotifyHub } from '../../src/platform/nest/notify-hub.ts';
import { TenantOnly, TenantScoped } from '../../src/platform/nest/scope-decorators.ts';
import { TenantTx } from '../../src/platform/nest/tenant-transaction.ts';
import { TENANT_DB } from '../../src/platform/nest/db-tokens.ts';
import type { HubRequestFields } from '../../src/platform/nest/tokens.ts';

const NotifyBody = z.strictObject({ rollback: z.boolean().default(false) });
type NotifyBody = z.infer<typeof NotifyBody>;

type TenantRequest = Request & HubRequestFields;

/** Deliberately bad state: proves that a tx kept after its request is unusable. */
let leakedTx: Tx | undefined;

/** Routes that exist only in tests, to observe the platform from the outside. */
@Controller('api/w/:ws/probe')
class ProbeController {
  constructor(
    private readonly tenant: TenantTx,
    private readonly hub: NotifyHub,
    @Inject(TENANT_DB) private readonly tenantDb: TenantDb,
  ) {}

  /** Rows of a tenant table this request can see, and the bound workspace setting. */
  @Get('visible')
  @TenantScoped()
  async visible() {
    const result = await this.tenant.tx.execute<{ workspace_id: string; bound: string }>(
      sql`select workspace_id, current_setting('app.workspace_id', true) as bound from workspace_settings`,
    );
    return { rows: result.rows };
  }

  /** Holds the request's connection for half a second. */
  @Get('slow')
  @TenantScoped()
  async slow() {
    await this.tenant.tx.execute(sql`select pg_sleep(0.5)`);
    return { ok: true };
  }

  @Post('notify')
  @TenantScoped()
  async notify(@Body({ schema: NotifyBody }) body: NotifyBody) {
    await notify(this.tenant.tx, { type: 'resync', workspaceId: this.tenant.workspaceId });
    if (body.rollback) throw new Error('rolled back after notify');
    return { sent: true };
  }

  /** Long-poll: the next event of the workspace, or null. */
  @Get('wait')
  @TenantOnly()
  async wait(@Req() req: TenantRequest) {
    return { event: await this.hub.next(req.tenant!.workspaceId, { ms: 30_000 }) };
  }

  @Post('leak')
  @TenantScoped()
  leak() {
    leakedTx = this.tenant.tx;
    return { kept: true };
  }

  @Get('use-leak')
  @TenantOnly()
  async useLeak() {
    await leakedTx!.execute(sql`select 1`);
    return { used: true };
  }

  /** `TenantTx.tx` on a route without a transaction. */
  @Get('no-frame')
  @TenantOnly()
  async noFrame() {
    await this.tenant.tx.execute(sql`select 1`);
    return { ok: true };
  }

  /** `withTenant` inside the request's own tenant transaction. */
  @Get('nested')
  @TenantScoped()
  async nested() {
    await this.tenantDb.withTenant(this.tenant.workspaceId, (tx) => tx.execute(sql`select 1`));
    return { ok: true };
  }
}

@Module({})
export class ProbeModule {
  static register(): DynamicModule {
    return { module: ProbeModule, controllers: [ProbeController] };
  }
}
