import { Body, Controller, Get, Put, Req } from '@nestjs/common';
import { LeadSettingsInput, type LeadExclusionCounts, type LeadSettings } from '@gomfeed/contracts';
import type { Request } from 'express';
import { TenantScoped } from '../../../../platform/nest/scope-decorators.ts';
import { Can } from '../../../../platform/nest/tenant-guard.ts';
import type { HubRequestFields } from '../../../../platform/nest/tokens.ts';
import { LeadSettingsService } from '../../app/lead-settings.ts';

type TenantRequest = Request & HubRequestFields;

/** `/api/w/:ws/topics`: what counts as a lead in this workspace, the service profile, assignment rules. */
@Controller('api/w/:ws/topics')
@TenantScoped()
export class TopicsController {
  constructor(private readonly settings: LeadSettingsService) {}

  @Get()
  @Can('lead:read')
  get(): Promise<LeadSettings> {
    return this.settings.get();
  }

  /** How many recent posts each saved exclude keyword keeps out of the lead check. */
  @Get('exclusions')
  @Can('lead:configure')
  exclusions(): Promise<LeadExclusionCounts> {
    return this.settings.exclusions();
  }

  @Put()
  @Can('lead:configure')
  put(@Req() req: TenantRequest, @Body({ schema: LeadSettingsInput }) body: LeadSettingsInput): Promise<LeadSettings> {
    const userId = req.tenant?.userId;
    if (!userId) throw new Error('tenant route reached without a signed-in member');
    return this.settings.put(userId, body);
  }
}
