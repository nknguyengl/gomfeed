import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Put, Query, Req } from '@nestjs/common';
import {
  BulkAssignInput,
  CreateSocialAccountInput,
  JobCreated,
  SocialAccountQuery,
  TestReadInput,
  UpdateSocialAccountInput,
  type BulkAssignResult,
  type SocialAccountList,
  type SocialAccountPage,
} from '@gomfeed/contracts';
import type { Request } from 'express';
import { z } from 'zod';
import { HubHttpError } from '../../../../platform/nest/error-filter.ts';
import { TenantScoped } from '../../../../platform/nest/scope-decorators.ts';
import { Can } from '../../../../platform/nest/tenant-guard.ts';
import type { HubRequestFields } from '../../../../platform/nest/tokens.ts';
import { SocialAccounts } from '../../app/social-accounts.ts';

type TenantRequest = Request & HubRequestFields;

const Uuid = z.uuid();
const idOf = (value: string): string => {
  const parsed = Uuid.safeParse(value);
  if (!parsed.success) throw new HubHttpError(400, 'BAD_INPUT', 'Id is not valid');
  return parsed.data;
};

const userOf = (req: TenantRequest): string => {
  const userId = req.tenant?.userId;
  if (!userId) throw new Error('tenant route reached without a signed-in member');
  return userId;
};

/** `/api/w/:ws/accounts*`: social accounts, their agent profile, member grants and health. */
@Controller('api/w/:ws/accounts')
@TenantScoped()
export class AccountsController {
  constructor(private readonly accounts: SocialAccounts) {}

  @Get()
  @Can('workspace:read')
  list(@Query({ schema: SocialAccountQuery }) query: SocialAccountQuery): Promise<SocialAccountList | SocialAccountPage> {
    return this.accounts.list(query);
  }

  @Post()
  @Can('socialAccount:manage')
  async create(@Req() req: TenantRequest, @Body({ schema: CreateSocialAccountInput }) body: CreateSocialAccountInput): Promise<{ id: string }> {
    return { id: await this.accounts.create(userOf(req), body) };
  }

  @Post('assignments')
  @Can('socialAccount:manage')
  @HttpCode(200)
  bulkAssign(@Req() req: TenantRequest, @Body({ schema: BulkAssignInput }) body: BulkAssignInput): Promise<BulkAssignResult> {
    return this.accounts.bulkAssign(userOf(req), body.accountIds, body.agentId);
  }

  @Patch(':id')
  @Can('socialAccount:manage')
  @HttpCode(204)
  update(@Req() req: TenantRequest, @Param('id') id: string, @Body({ schema: UpdateSocialAccountInput }) body: UpdateSocialAccountInput): Promise<void> {
    return this.accounts.update(userOf(req), idOf(id), body);
  }

  @Delete(':id')
  @Can('socialAccount:manage')
  @HttpCode(204)
  remove(@Req() req: TenantRequest, @Param('id') id: string): Promise<void> {
    return this.accounts.remove(userOf(req), idOf(id));
  }

  @Put(':id/grants/:memberId')
  @Can('socialAccount:manage')
  @HttpCode(204)
  grant(@Req() req: TenantRequest, @Param('id') id: string, @Param('memberId') memberId: string): Promise<void> {
    return this.accounts.grant(userOf(req), idOf(id), idOf(memberId));
  }

  @Delete(':id/grants/:memberId')
  @Can('socialAccount:manage')
  @HttpCode(204)
  revokeGrant(@Req() req: TenantRequest, @Param('id') id: string, @Param('memberId') memberId: string): Promise<void> {
    return this.accounts.revokeGrant(userOf(req), idOf(id), idOf(memberId));
  }

  @Post(':id/unlock')
  @Can('socialAccount:manage')
  @HttpCode(204)
  unlock(@Req() req: TenantRequest, @Param('id') id: string): Promise<void> {
    return this.accounts.unlock(userOf(req), idOf(id));
  }

  @Post(':id/test-read')
  @Can('socialAccount:manage')
  async testRead(@Req() req: TenantRequest, @Param('id') id: string, @Body({ schema: TestReadInput }) body: TestReadInput): Promise<JobCreated> {
    return JobCreated.parse({ jobId: await this.accounts.testRead(userOf(req), idOf(id), body) });
  }
}
