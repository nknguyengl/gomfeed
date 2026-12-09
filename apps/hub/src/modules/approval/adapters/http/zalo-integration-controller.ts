import { Body, Controller, Delete, Get, HttpCode, Put, Req } from '@nestjs/common';
import { PutZaloIntegration, type ZaloIntegration } from '@gomfeed/contracts';
import type { Request } from 'express';
import { TenantOnly, TenantScoped } from '../../../../platform/nest/scope-decorators.ts';
import { AuditDenied } from '../../../../platform/nest/audited-denial.ts';
import { Can } from '../../../../platform/nest/tenant-guard.ts';
import type { HubRequestFields } from '../../../../platform/nest/tokens.ts';
import { ZaloIntegrations } from '../../app/zalo-integration.ts';

type TenantRequest = Request & HubRequestFields;

const userOf = (req: TenantRequest): string => {
  const userId = req.tenant?.userId;
  if (!userId) throw new Error('tenant route reached without a signed-in member');
  return userId;
};

/** `/api/w/:ws/integrations/zalo`: the workspace's Zalo bot (admins with `secret:manage`). */
@Controller('api/w/:ws/integrations/zalo')
export class ZaloIntegrationController {
  constructor(private readonly integrations: ZaloIntegrations) {}

  @Get()
  @TenantScoped()
  @Can('secret:manage')
  get(): Promise<ZaloIntegration> {
    return this.integrations.get();
  }

  /** No request transaction: the token is checked with Zalo before anything is stored. */
  @Put()
  @TenantOnly()
  @Can('secret:manage')
  @AuditDenied('zalo.configure_denied')
  put(@Req() req: TenantRequest, @Body({ schema: PutZaloIntegration }) body: PutZaloIntegration): Promise<ZaloIntegration> {
    const workspaceId = req.tenant?.workspaceId;
    if (!workspaceId) throw new Error('tenant route reached without a workspace');
    return this.integrations.put(workspaceId, userOf(req), body.token);
  }

  @Delete()
  @TenantScoped()
  @Can('secret:manage')
  @AuditDenied('zalo.configure_denied')
  @HttpCode(204)
  remove(@Req() req: TenantRequest): Promise<void> {
    return this.integrations.remove(userOf(req));
  }
}
