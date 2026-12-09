import { Body, Controller, Get, Patch, Req } from '@nestjs/common';
import { WorkspaceSettings, WorkspaceSettingsPatch } from '@gomfeed/contracts';
import { eq, sql } from 'drizzle-orm';
import type { Request } from 'express';
import { recordAudit } from '../../../../platform/audit.ts';
import { HubHttpError } from '../../../../platform/nest/error-filter.ts';
import { TenantScoped } from '../../../../platform/nest/scope-decorators.ts';
import { Can } from '../../../../platform/nest/tenant-guard.ts';
import { TenantTx } from '../../../../platform/nest/tenant-transaction.ts';
import type { HubRequestFields } from '../../../../platform/nest/tokens.ts';
import { DEFAULT_TIMEZONE } from '../../domain/workspace-rules.ts';
import { organization, workspaceSettings } from '../../schema.ts';

type TenantRequest = Request & HubRequestFields;

/** `/api/w/:ws/settings/*`: name and time zone. */
@Controller('api/w/:ws/settings')
@TenantScoped()
export class SettingsController {
  constructor(private readonly tenant: TenantTx) {}

  private async read(): Promise<WorkspaceSettings> {
    const [row] = await this.tenant.tx
      .select({
        id: organization.id,
        name: organization.name,
        slug: organization.slug,
        timezone: workspaceSettings.timezone,
        updatedAt: workspaceSettings.updatedAt,
        createdAt: organization.createdAt,
      })
      .from(organization)
      .leftJoin(workspaceSettings, eq(workspaceSettings.workspaceId, organization.id))
      .where(eq(organization.id, this.tenant.workspaceId))
      .limit(1);
    if (!row) throw new HubHttpError(404, 'NOT_FOUND', 'Workspace not found');
    return WorkspaceSettings.parse({
      id: row.id,
      name: row.name,
      slug: row.slug ?? '',
      timezone: row.timezone ?? DEFAULT_TIMEZONE,
      updatedAt: (row.updatedAt ?? row.createdAt).toISOString(),
    });
  }

  @Get('workspace')
  @Can('workspace:read')
  workspace(): Promise<WorkspaceSettings> {
    return this.read();
  }

  /** Name and time zone change together with their audit row, in the request's transaction. */
  @Patch('workspace')
  @Can('organization:update')
  async update(@Req() req: TenantRequest, @Body({ schema: WorkspaceSettingsPatch }) patch: WorkspaceSettingsPatch): Promise<WorkspaceSettings> {
    const tx = this.tenant.tx;
    const workspaceId = this.tenant.workspaceId;
    const before = await this.read();
    if (patch.name !== undefined) {
      await tx.update(organization).set({ name: patch.name }).where(eq(organization.id, workspaceId));
    }
    await tx
      .insert(workspaceSettings)
      .values({ workspaceId, timezone: patch.timezone ?? before.timezone })
      .onConflictDoUpdate({
        target: workspaceSettings.workspaceId,
        set: { timezone: patch.timezone ?? before.timezone, updatedAt: sql`now()` },
      });
    const changes: Record<string, { from: string; to: string }> = {};
    if (patch.name !== undefined && patch.name !== before.name) changes.name = { from: before.name, to: patch.name };
    if (patch.timezone !== undefined && patch.timezone !== before.timezone) changes.timezone = { from: before.timezone, to: patch.timezone };
    await recordAudit(tx, {
      workspaceId,
      actor: { type: 'user', id: req.tenant!.userId! },
      action: 'workspace.settings_updated',
      target: workspaceId,
      metadata: changes,
    });
    return this.read();
  }

}
