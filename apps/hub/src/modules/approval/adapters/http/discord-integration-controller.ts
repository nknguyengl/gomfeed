import { Body, Controller, Delete, Get, HttpCode, Put, Req } from '@nestjs/common';
import { PutDiscordIntegration, type DiscordIntegration } from '@gomfeed/contracts';
import type { Request } from 'express';
import { TenantOnly, TenantScoped } from '../../../../platform/nest/scope-decorators.ts';
import { AuditDenied } from '../../../../platform/nest/audited-denial.ts';
import { Can } from '../../../../platform/nest/tenant-guard.ts';
import type { HubRequestFields } from '../../../../platform/nest/tokens.ts';
import { DiscordIntegrations } from '../../app/discord-integration.ts';

type TenantRequest = Request & HubRequestFields;

const userOf = (req: TenantRequest): string => {
  const userId = req.tenant?.userId;
  if (!userId) throw new Error('tenant route reached without a signed-in member');
  return userId;
};

/** `/api/w/:ws/integrations/discord`: the workspace's Discord bot and guild (admins with `secret:manage`). */
@Controller('api/w/:ws/integrations/discord')
export class DiscordIntegrationController {
  constructor(private readonly integrations: DiscordIntegrations) {}

  @Get()
  @TenantScoped()
  @Can('secret:manage')
  get(): Promise<DiscordIntegration> {
    return this.integrations.get();
  }

  /** No request transaction: the token and the guild are checked with Discord before anything is stored. */
  @Put()
  @TenantOnly()
  @Can('secret:manage')
  @AuditDenied('discord.configure_denied')
  put(@Req() req: TenantRequest, @Body({ schema: PutDiscordIntegration }) body: PutDiscordIntegration): Promise<DiscordIntegration> {
    const workspaceId = req.tenant?.workspaceId;
    if (!workspaceId) throw new Error('tenant route reached without a workspace');
    return this.integrations.put(workspaceId, userOf(req), body.token, body.guildId);
  }

  @Delete()
  @TenantScoped()
  @Can('secret:manage')
  @AuditDenied('discord.configure_denied')
  @HttpCode(204)
  remove(@Req() req: TenantRequest): Promise<void> {
    return this.integrations.remove(userOf(req));
  }
}
