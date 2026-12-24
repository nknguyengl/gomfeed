import { Body, Controller, Delete, Get, HttpCode, Param, Post, Req } from '@nestjs/common';
import { ApiKeyId, CreateApiKeyInput, type ApiKeyList, type CreatedApiKey } from '@gomfeed/contracts';
import type { Request } from 'express';
import { TenantScoped } from '../../../../platform/nest/scope-decorators.ts';
import { Can } from '../../../../platform/nest/tenant-guard.ts';
import type { HubRequestFields } from '../../../../platform/nest/tokens.ts';
import { hasPermission } from '../../access-control.ts';
import { ApiKeys, type ApiKeyCaller } from '../../app/api-keys.ts';

type TenantRequest = Request & HubRequestFields;

const callerOf = (req: TenantRequest): ApiKeyCaller => {
  const { memberId, userId, role } = req.tenant ?? {};
  if (!memberId || !userId || !role) throw new Error('member route reached without a signed-in member');
  return { memberId, userId, all: hasPermission(role, { apiKey: ['manage'] }) };
};

/** `/api/w/:ws/api-keys`: a member's own keys, and every member's for `apiKey:manage`. */
@Controller('api/w/:ws/api-keys')
@TenantScoped()
@Can('workspace:read')
export class ApiKeysController {
  constructor(private readonly keys: ApiKeys) {}

  @Get()
  async list(@Req() req: TenantRequest): Promise<ApiKeyList> {
    return { items: await this.keys.list(callerOf(req)) };
  }

  @Post()
  @HttpCode(201)
  create(@Req() req: TenantRequest, @Body({ schema: CreateApiKeyInput }) body: CreateApiKeyInput): Promise<CreatedApiKey> {
    return this.keys.create(callerOf(req), body);
  }

  @Delete(':id')
  @HttpCode(204)
  revoke(@Req() req: TenantRequest, @Param('id', { schema: ApiKeyId }) id: ApiKeyId): Promise<void> {
    return this.keys.revoke(callerOf(req), id);
  }
}
