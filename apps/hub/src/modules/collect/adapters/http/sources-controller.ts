import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query, Req } from '@nestjs/common';
import {
  CreateSourceInput,
  RunStarted,
  SourceQuery,
  UpdateSourceInput,
  type SourceList,
  type SourcePage,
  type SourceRunList,
  type SystemSourceSummary,
} from '@gomfeed/contracts';
import type { Request } from 'express';
import { z } from 'zod';
import { HubHttpError } from '../../../../platform/nest/error-filter.ts';
import { TenantScoped } from '../../../../platform/nest/scope-decorators.ts';
import { Can } from '../../../../platform/nest/tenant-guard.ts';
import type { HubRequestFields } from '../../../../platform/nest/tokens.ts';
import { CollectRunner } from '../../app/collect-runner.ts';
import { SourcesService } from '../../app/sources-service.ts';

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

/** `/api/w/:ws/sources*`: what the workspace collects, and its runs. */
@Controller('api/w/:ws/sources')
@TenantScoped()
export class SourcesController {
  constructor(
    private readonly sources: SourcesService,
    private readonly runner: CollectRunner,
  ) {}

  @Get()
  @Can('workspace:read')
  list(@Query({ schema: SourceQuery }) query: SourceQuery): Promise<SourceList | SourcePage> {
    return this.sources.list(query);
  }

  /** Before `:id` routes. What the system reads for the workspace's industry, by kind only. */
  @Get('system-summary')
  @Can('workspace:read')
  systemSummary(): Promise<SystemSourceSummary> {
    return this.sources.systemSummary();
  }

  @Post()
  @Can('source:manage')
  async create(@Req() req: TenantRequest, @Body({ schema: CreateSourceInput }) body: CreateSourceInput): Promise<{ id: string }> {
    return { id: await this.sources.create(userOf(req), body) };
  }

  @Patch(':id')
  @Can('source:manage')
  @HttpCode(204)
  update(@Req() req: TenantRequest, @Param('id') id: string, @Body({ schema: UpdateSourceInput }) body: UpdateSourceInput): Promise<void> {
    return this.sources.update(userOf(req), idOf(id), body);
  }

  @Delete(':id')
  @Can('source:manage')
  @HttpCode(204)
  remove(@Req() req: TenantRequest, @Param('id') id: string): Promise<void> {
    return this.sources.remove(userOf(req), idOf(id));
  }

  @Post(':id/run')
  @Can('source:manage')
  @HttpCode(202)
  async run(@Req() req: TenantRequest, @Param('id') id: string): Promise<RunStarted> {
    return RunStarted.parse({ runId: await this.runner.runNow(userOf(req), idOf(id)) });
  }

  @Get(':id/runs')
  @Can('workspace:read')
  runs(@Param('id') id: string): Promise<SourceRunList> {
    return this.sources.runs(idOf(id));
  }
}
