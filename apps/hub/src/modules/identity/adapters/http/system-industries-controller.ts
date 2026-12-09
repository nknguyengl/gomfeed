import { Body, Controller, Get, HttpCode, Inject, Param, Patch, Post, Query, Req } from '@nestjs/common';
import {
  AddIndustrySourceBody,
  ConfirmedBody,
  PoolFeedPage,
  PoolFeedQuery,
  SystemIndustryDetail,
  SystemIndustryPage,
  SystemIndustryQuery,
  SystemIndustrySourcePage,
  SystemIndustrySourceQuery,
  RetiredIndustry,
  RetireIndustryBody,
  SetIndustryPriorityBody,
  ReviewIndustryBody,
  SetIndustrySourceBody,
  SyncedIndustrySources,
  SystemIndustry,
  SystemIndustrySource,
  UpdatedIndustry,
  UpdateIndustryBody,
} from '@gomfeed/contracts';
import type { Request } from 'express';
import { SystemScoped } from '../../../../platform/nest/scope-decorators.ts';
import type { HubRequestFields } from '../../../../platform/nest/tokens.ts';
import { pageInMemory, timeOf } from '../../../../platform/paging.ts';
import type { IndustryCoverage, IndustryListing, IndustrySourceListing, SystemAdmin } from '../../system-admin.ts';
import { SYSTEM_ADMIN } from './identity-tokens.ts';
import { answerSystem } from './system-errors.ts';
import { SystemWriteGate } from './system-write-gate.ts';

type SystemRequest = Request & HubRequestFields;

const iso = (at: Date | null): string | null => at?.toISOString() ?? null;

function industryItem(row: IndustryListing) {
  return { ...row, createdAt: row.createdAt.toISOString(), reviewedAt: iso(row.reviewedAt) };
}

const NO_COVERAGE: IndustryCoverage = { sources: {}, groups: 0, posts7d: 0, labelled7d: 0, buyers7d: 0, lastSearchedAt: null };

function coverageItem(coverage: IndustryCoverage = NO_COVERAGE) {
  return { ...coverage, lastSearchedAt: iso(coverage.lastSearchedAt) };
}

function industryAnswer(row: IndustryListing): SystemIndustry {
  return SystemIndustry.parse(industryItem(row));
}

function sourceAnswer(row: IndustrySourceListing): SystemIndustrySource {
  return SystemIndustrySource.parse({ ...row, createdAt: row.createdAt.toISOString() });
}

/**
 * `GET /api/system/industries[/:id[/sources]]` and `/pool-feeds`: the catalog and the industry
 * pool. The writes review, edit and retire an industry and change or sync its sources, as
 * `hub system` does.
 */
@Controller('api/system')
@SystemScoped()
export class SystemIndustriesController {
  constructor(
    @Inject(SYSTEM_ADMIN) private readonly admin: SystemAdmin,
    private readonly gate: SystemWriteGate,
  ) {}

  @Get('industries')
  async list(@Query({ schema: SystemIndustryQuery }) query: SystemIndustryQuery): Promise<SystemIndustryPage> {
    const [listed, coverage] = await Promise.all([this.admin.listIndustries(query.status), this.admin.industryCoverage()]);
    const rows = listed.map((row) => ({ ...industryItem(row), coverage: coverageItem(coverage.get(row.id)) }));
    const text = query.q?.toLocaleLowerCase('vi');
    const page = pageInMemory(
      rows,
      query,
      { createdAt: (row) => timeOf(row.createdAt), nameVi: (row) => row.nameVi, id: (row) => row.id },
      [text ? (row) => row.nameVi.toLocaleLowerCase('vi').includes(text) || row.nameEn.toLocaleLowerCase('vi').includes(text) : undefined],
    );
    return SystemIndustryPage.parse(page);
  }

  @Get('industries/:id')
  async show(@Param('id') id: string): Promise<SystemIndustryDetail> {
    const row = await answerSystem(this.admin.showIndustry(id));
    return SystemIndustryDetail.parse({ ...row, createdAt: row.createdAt.toISOString(), reviewedAt: iso(row.reviewedAt) });
  }

  @Get('industries/:id/sources')
  async sources(@Param('id') id: string, @Query({ schema: SystemIndustrySourceQuery }) query: SystemIndustrySourceQuery): Promise<SystemIndustrySourcePage> {
    const rows = (await answerSystem(this.admin.listIndustrySources(id))).map((row) => ({ ...row, createdAt: row.createdAt.toISOString() }));
    const page = pageInMemory(
      rows,
      query,
      { createdAt: (row) => timeOf(row.createdAt), channel: (row) => row.channel, id: (row) => row.id },
      [
        query.enabled === undefined ? undefined : (row) => row.enabled === query.enabled,
        query.channel === undefined ? undefined : (row) => row.channel === query.channel,
      ],
    );
    return SystemIndustrySourcePage.parse(page);
  }

  @Get('pool-feeds')
  async poolFeeds(@Query({ schema: PoolFeedQuery }) query: PoolFeedQuery): Promise<PoolFeedPage> {
    const rows = (await this.admin.listPoolFeeds()).map((row) => ({
      id: row.id,
      channel: row.channel,
      action: row.action,
      params: row.params,
      industryIds: row.industryIds,
      postCount: row.posts,
      nextRunAt: row.nextRunAt.toISOString(),
      lastRunAt: iso(row.lastRunAt),
      lastFetched: row.lastFetched,
      failCount: row.failCount,
      emptyCount: row.emptyCount,
      lastErrorCode: row.lastErrorCode,
    }));
    const page = pageInMemory(
      rows,
      query,
      { nextRunAt: (row) => timeOf(row.nextRunAt), postCount: (row) => row.postCount, id: (row) => row.id },
      [query.industryId === undefined ? undefined : (row) => row.industryIds.includes(query.industryId!)],
    );
    return PoolFeedPage.parse(page);
  }

  @Post('industries/:id/review')
  @HttpCode(200)
  async review(@Req() req: SystemRequest, @Param('id') id: string, @Body({ schema: ReviewIndustryBody }) body: ReviewIndustryBody): Promise<SystemIndustry> {
    const actor = this.gate.admit(req);
    return industryAnswer(await answerSystem(this.admin.reviewIndustry({ id, decision: body.decision, reason: body.reason, actor })));
  }

  @Patch('industries/:id')
  async update(@Req() req: SystemRequest, @Param('id') id: string, @Body({ schema: UpdateIndustryBody }) body: UpdateIndustryBody): Promise<UpdatedIndustry> {
    const actor = this.gate.admit(req);
    const { changed, ...industry } = await answerSystem(this.admin.updateIndustry({ id, profile: body.profile, reason: body.reason, actor }));
    return UpdatedIndustry.parse({ industry: industryAnswer(industry), changed });
  }

  @Patch('industries/:id/priority')
  async setPriority(@Req() req: SystemRequest, @Param('id') id: string, @Body({ schema: SetIndustryPriorityBody }) body: SetIndustryPriorityBody): Promise<UpdatedIndustry> {
    const actor = this.gate.admit(req);
    const { changed, ...industry } = await answerSystem(this.admin.setIndustryPriority({ id, priority: body.priority, reason: body.reason, actor }));
    return UpdatedIndustry.parse({ industry: industryAnswer(industry), changed });
  }

  @Post('industries/:id/retire')
  @HttpCode(200)
  async retire(@Req() req: SystemRequest, @Param('id') id: string, @Body({ schema: RetireIndustryBody }) body: RetireIndustryBody): Promise<RetiredIndustry> {
    const actor = this.gate.admit(req);
    const result = await answerSystem(this.admin.retireIndustry({ id, ...(body.moveTo ? { moveTo: body.moveTo } : {}), reason: body.reason, actor }));
    return RetiredIndustry.parse({ ...result, industry: industryAnswer(result.industry) });
  }

  @Post('industries/:id/sources')
  async addSource(@Req() req: SystemRequest, @Param('id') industryId: string, @Body({ schema: AddIndustrySourceBody }) body: AddIndustrySourceBody): Promise<SystemIndustrySource> {
    const actor = this.gate.admit(req);
    return sourceAnswer(await answerSystem(this.admin.addIndustrySource({ industryId, ...body, actor })));
  }

  @Post('industries/:id/sources/sync')
  @HttpCode(200)
  async sync(@Req() req: SystemRequest, @Param('id') industryId: string, @Body({ schema: ConfirmedBody }) body: ConfirmedBody): Promise<SyncedIndustrySources> {
    const actor = this.gate.admit(req);
    return SyncedIndustrySources.parse(await answerSystem(this.admin.syncIndustrySources({ industryId, reason: body.reason, actor })));
  }

  @Patch('industry-sources/:id')
  async setSource(@Req() req: SystemRequest, @Param('id') id: string, @Body({ schema: SetIndustrySourceBody }) body: SetIndustrySourceBody): Promise<SystemIndustrySource> {
    const actor = this.gate.admit(req);
    return sourceAnswer(await answerSystem(this.admin.setIndustrySource({ id, enabled: body.enabled, reason: body.reason, actor })));
  }

  @Post('industry-sources/:id/remove')
  @HttpCode(200)
  async removeSource(@Req() req: SystemRequest, @Param('id') id: string, @Body({ schema: ConfirmedBody }) body: ConfirmedBody): Promise<SystemIndustrySource> {
    const actor = this.gate.admit(req);
    return sourceAnswer(await answerSystem(this.admin.removeIndustrySource({ id, reason: body.reason, actor })));
  }
}
