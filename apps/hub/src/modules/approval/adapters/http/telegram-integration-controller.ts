import { Body, Controller, Delete, Get, HttpCode, Put, Req } from '@nestjs/common';
import { PutTelegramIntegration, type TelegramIntegration } from '@gomfeed/contracts';
import type { Request } from 'express';
import { TenantOnly, TenantScoped } from '../../../../platform/nest/scope-decorators.ts';
import { AuditDenied } from '../../../../platform/nest/audited-denial.ts';
import { Can } from '../../../../platform/nest/tenant-guard.ts';
import type { HubRequestFields } from '../../../../platform/nest/tokens.ts';
import { TelegramIntegrations } from '../../app/telegram-integration.ts';

type TenantRequest = Request & HubRequestFields;

const userOf = (req: TenantRequest): string => {
  const userId = req.tenant?.userId;
  if (!userId) throw new Error('tenant route reached without a signed-in member');
  return userId;
};

/** `/api/w/:ws/integrations/telegram`: the workspace's Telegram bot (admins with `secret:manage`). */
@Controller('api/w/:ws/integrations/telegram')
export class TelegramIntegrationController {
  constructor(private readonly integrations: TelegramIntegrations) {}

  @Get()
  @TenantScoped()
  @Can('secret:manage')
  get(): Promise<TelegramIntegration> {
    return this.integrations.get();
  }

  /** No request transaction: the token is checked with Telegram before anything is stored. */
  @Put()
  @TenantOnly()
  @Can('secret:manage')
  @AuditDenied('telegram.configure_denied')
  put(@Req() req: TenantRequest, @Body({ schema: PutTelegramIntegration }) body: PutTelegramIntegration): Promise<TelegramIntegration> {
    const workspaceId = req.tenant?.workspaceId;
    if (!workspaceId) throw new Error('tenant route reached without a workspace');
    return this.integrations.put(workspaceId, userOf(req), body.token);
  }

  @Delete()
  @TenantScoped()
  @Can('secret:manage')
  @AuditDenied('telegram.configure_denied')
  @HttpCode(204)
  remove(@Req() req: TenantRequest): Promise<void> {
    return this.integrations.remove(userOf(req));
  }
}
