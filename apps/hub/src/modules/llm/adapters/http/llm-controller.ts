import { Body, Controller, Delete, Get, HttpCode, Inject, Injectable, Param, Patch, Post, Put, Query, Req, UseGuards, type CanActivate } from '@nestjs/common';
import {
  CreateLlmProviderInput,
  LlmProviderQuery,
  LlmRoutingInput,
  UpdateLlmProviderInput,
  type LlmProvider,
  type LlmProviderList,
  type LlmProviderPage,
  type LlmRouting,
  type LlmTestResult,
} from '@gomfeed/contracts';
import type { Request } from 'express';
import { z } from 'zod';
import { HubHttpError } from '../../../../platform/nest/error-filter.ts';
import { TenantOnly, TenantScoped } from '../../../../platform/nest/scope-decorators.ts';
import { Can } from '../../../../platform/nest/tenant-guard.ts';
import type { HubRequestFields } from '../../../../platform/nest/tokens.ts';
import { LlmProviders } from '../../app/llm-providers.ts';
import { LLM_WORKSPACE_ROUTING } from '../../app/llm-router.ts';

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

/** With `HUB_WORKSPACE_LLM=off` every workspace runs on the hub's provider: the routes do not exist. */
@Injectable()
class WorkspaceLlmEnabled implements CanActivate {
  constructor(@Inject(LLM_WORKSPACE_ROUTING) private readonly enabled: boolean) {}

  canActivate(): boolean {
    if (!this.enabled) throw new HubHttpError(404, 'WORKSPACE_LLM_DISABLED', 'This hub runs every workspace on its own LLM provider');
    return true;
  }
}

/** `/api/w/:ws/llm/*`: the workspace's LLM providers and which one runs each task. */
@Controller('api/w/:ws/llm')
@UseGuards(WorkspaceLlmEnabled)
export class LlmController {
  constructor(private readonly providers: LlmProviders) {}

  @Get('providers')
  @TenantScoped()
  @Can('llm:manage')
  list(@Query({ schema: LlmProviderQuery }) query: LlmProviderQuery): Promise<LlmProviderList | LlmProviderPage> {
    return this.providers.list(query);
  }

  @Post('providers')
  @TenantScoped()
  @Can('llm:manage')
  create(@Req() req: TenantRequest, @Body({ schema: CreateLlmProviderInput }) body: CreateLlmProviderInput): Promise<LlmProvider> {
    return this.providers.create(userOf(req), body);
  }

  @Patch('providers/:id')
  @TenantScoped()
  @Can('llm:manage')
  update(@Req() req: TenantRequest, @Param('id') id: string, @Body({ schema: UpdateLlmProviderInput }) body: UpdateLlmProviderInput): Promise<LlmProvider> {
    return this.providers.update(userOf(req), idOf(id), body);
  }

  @Delete('providers/:id')
  @TenantScoped()
  @Can('llm:manage')
  @HttpCode(204)
  remove(@Req() req: TenantRequest, @Param('id') id: string): Promise<void> {
    return this.providers.remove(userOf(req), idOf(id));
  }

  /** No request transaction: the model may take a minute, and a connection must not wait on it. */
  @Post('providers/:id/test')
  @TenantOnly()
  @Can('llm:manage')
  @HttpCode(200)
  test(@Req() req: TenantRequest, @Param('id') id: string): Promise<LlmTestResult> {
    const workspaceId = req.tenant?.workspaceId;
    if (!workspaceId) throw new Error('tenant route reached without a workspace');
    return this.providers.test(workspaceId, userOf(req), idOf(id));
  }

  @Get('routing')
  @TenantScoped()
  @Can('llm:manage')
  routing(): Promise<LlmRouting> {
    return this.providers.routing();
  }

  @Put('routing')
  @TenantScoped()
  @Can('llm:manage')
  setRouting(@Req() req: TenantRequest, @Body({ schema: LlmRoutingInput }) body: LlmRoutingInput): Promise<LlmRouting> {
    return this.providers.setRouting(userOf(req), body);
  }
}
