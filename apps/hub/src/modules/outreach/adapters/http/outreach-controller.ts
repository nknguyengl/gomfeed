import { Body, Controller, Get, HttpCode, Param, Post, Put, Query, Req } from '@nestjs/common';
import {
  OutreachBudgetQuery,
  OutreachQuery,
  OutreachSettingsInput,
  ResolveUnknownInput,
  WriteLimitsInput,
  type OutreachBudget,
  type OutreachBudgetList,
  type OutreachBudgetPage,
  type OutreachPage,
  type OutreachPost,
  type OutreachSettings,
  type UnknownPostList,
} from '@gomfeed/contracts';
import type { Request } from 'express';
import { z } from 'zod';
import { AuditDenied } from '../../../../platform/nest/audited-denial.ts';
import { HubHttpError } from '../../../../platform/nest/error-filter.ts';
import { TenantScoped } from '../../../../platform/nest/scope-decorators.ts';
import { Can } from '../../../../platform/nest/tenant-guard.ts';
import type { HubRequestFields } from '../../../../platform/nest/tokens.ts';
import { OutreachPosts } from '../../app/outreach-posts.ts';
import { OutreachSettingsStore } from '../../app/outreach-settings.ts';
import { WriteBudget } from '../../app/write-budget.ts';

type TenantRequest = Request & HubRequestFields;

const Uuid = z.uuid();
const idOf = (value: string): string => {
  const parsed = Uuid.safeParse(value);
  if (!parsed.success) throw new HubHttpError(400, 'BAD_INPUT', 'Id is not valid');
  return parsed.data;
};

const actorOf = (req: TenantRequest): { userId: string; memberId: string } => {
  const { memberId, userId } = req.tenant ?? {};
  if (!memberId || !userId) throw new Error('outreach route reached without a signed-in member');
  return { userId, memberId };
};

/**
 * `/api/w/:ws/outreach*` and `/api/w/:ws/settings/outreach`: posting attempts, write budgets,
 * resolving writes that may have posted, and the outreach settings (auto-post included).
 */
@Controller('api/w/:ws')
@TenantScoped()
export class OutreachController {
  constructor(
    private readonly posts: OutreachPosts,
    private readonly budget: WriteBudget,
    private readonly settings: OutreachSettingsStore,
  ) {}

  @Get('outreach')
  @Can('lead:read')
  list(@Query({ schema: OutreachQuery }) query: OutreachQuery): Promise<OutreachPage> {
    return this.posts.list(query);
  }

  @Get('outreach/budgets')
  @Can('lead:read')
  budgets(@Query({ schema: OutreachBudgetQuery }) query: OutreachBudgetQuery): Promise<OutreachBudgetList | OutreachBudgetPage> {
    return this.budget.budgets(query);
  }

  @Put('outreach/budgets/:accountId')
  @Can('socialAccount:manage')
  @AuditDenied('outreach.write_limits_denied')
  setLimits(@Req() req: TenantRequest, @Param('accountId') accountId: string, @Body({ schema: WriteLimitsInput }) body: WriteLimitsInput): Promise<OutreachBudget> {
    const { userId, memberId } = actorOf(req);
    return this.budget.setLimits(userId, memberId, idOf(accountId), body);
  }

  @Get('outreach/unknown')
  @Can('lead:read')
  unknown(): Promise<UnknownPostList> {
    return this.posts.unknown();
  }

  @Post('outreach/unknown/:jobId/resolve')
  @Can('draft:publish')
  @AuditDenied('outreach.resolve_denied')
  @HttpCode(200)
  resolve(@Req() req: TenantRequest, @Param('jobId') jobId: string, @Body({ schema: ResolveUnknownInput }) body: ResolveUnknownInput): Promise<OutreachPost> {
    return this.posts.resolve(actorOf(req), idOf(jobId), body);
  }

  @Post('outreach/unknown/:jobId/verify')
  @Can('draft:publish')
  @HttpCode(202)
  async verify(@Req() req: TenantRequest, @Param('jobId') jobId: string): Promise<void> {
    await this.posts.verify(actorOf(req), idOf(jobId));
  }

  @Get('settings/outreach')
  @Can('lead:read')
  getSettings(): Promise<OutreachSettings> {
    return this.settings.get();
  }

  @Put('settings/outreach')
  @Can('lead:configure')
  @AuditDenied('outreach.settings_denied')
  putSettings(@Req() req: TenantRequest, @Body({ schema: OutreachSettingsInput }) body: OutreachSettingsInput): Promise<OutreachSettings> {
    return this.settings.put(actorOf(req), body);
  }
}
