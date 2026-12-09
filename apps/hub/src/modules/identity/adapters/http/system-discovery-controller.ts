import { Body, Controller, Get, HttpCode, Inject, Optional, Post, Query, Req } from '@nestjs/common';
import {
  GroupSearchRequested,
  GroupSearchStarted,
  RequestGroupSearchBody,
  SystemGroupCandidateQuery,
  SystemGroupSearchQuery,
  type SystemGroupCandidatePage,
  type SystemGroupSearchList,
} from '@gomfeed/contracts';
import type { Request } from 'express';
import { HubHttpError } from '../../../../platform/nest/error-filter.ts';
import { SystemScoped } from '../../../../platform/nest/scope-decorators.ts';
import { GROUP_SEARCH_RUNNER, type GroupSearchRunner, type HubRequestFields } from '../../../../platform/nest/tokens.ts';
import type { SystemAdmin } from '../../system-admin.ts';
import type { SystemReads } from '../../system-admin-reads.ts';
import { SYSTEM_ADMIN, SYSTEM_READS } from './identity-tokens.ts';
import { answerSystem } from './system-errors.ts';
import { SystemWriteGate } from './system-write-gate.ts';

type SystemRequest = Request & HubRequestFields;

/** Why a run cannot start now, as the back office reads it. */
const UNAVAILABLE = {
  off: 'group discovery is off on this hub',
  busy: 'a group search run is in progress, try again when it is done',
  blocked: 'every search engine is blocking the hub, searches resume within 24 hours',
} as const;

/**
 * `GET /api/system/group-discovery[/searches]`: what the Facebook group finder found and searched,
 * as `hub group-discovery report` shows it. The writes ask for an industry's search on the
 * finder's next run, as `hub group-discovery request` does, or start it now outside the weekly budget.
 */
@Controller('api/system/group-discovery')
@SystemScoped()
export class SystemDiscoveryController {
  constructor(
    @Inject(SYSTEM_READS) private readonly reads: SystemReads,
    @Inject(SYSTEM_ADMIN) private readonly admin: SystemAdmin,
    private readonly gate: SystemWriteGate,
    @Optional() @Inject(GROUP_SEARCH_RUNNER) private readonly runner: GroupSearchRunner | null = null,
  ) {}

  @Get()
  candidates(@Query({ schema: SystemGroupCandidateQuery }) query: SystemGroupCandidateQuery): Promise<SystemGroupCandidatePage> {
    return this.reads.listGroupCandidates(query);
  }

  @Get('searches')
  searches(@Query({ schema: SystemGroupSearchQuery }) query: SystemGroupSearchQuery): Promise<SystemGroupSearchList> {
    return this.reads.listGroupSearches(query);
  }

  @Post('requests')
  @HttpCode(200)
  async request(@Req() req: SystemRequest, @Body({ schema: RequestGroupSearchBody }) body: RequestGroupSearchBody): Promise<GroupSearchRequested> {
    const actor = this.gate.admit(req);
    const requested = await answerSystem(this.admin.requestGroupSearch({ industryId: body.industryId, reason: body.reason, actor }));
    return GroupSearchRequested.parse({ ...requested, requestedAt: requested.requestedAt.toISOString() });
  }

  /**
   * Starts the industry's search now and answers before it ends (it paces its requests over
   * minutes). Checked before the audit: the finder is on, idle and not blocked everywhere.
   */
  @Post('runs')
  @HttpCode(202)
  async run(@Req() req: SystemRequest, @Body({ schema: RequestGroupSearchBody }) body: RequestGroupSearchBody): Promise<GroupSearchStarted> {
    const actor = this.gate.admit(req);
    const unavailable = this.runner ? await this.runner.unavailable() : 'off';
    if (unavailable) throw new HubHttpError(409, 'CONFLICT', UNAVAILABLE[unavailable]);
    const requested = await answerSystem(this.admin.requestGroupSearch({ industryId: body.industryId, reason: body.reason, actor, now: true }));
    // Lost a race with the hourly run: the request stays queued for the next one.
    if (!(await this.runner!.runNow(body.industryId))) throw new HubHttpError(409, 'CONFLICT', `${UNAVAILABLE.busy}; the industry is queued for the next run`);
    return GroupSearchStarted.parse({ industryId: requested.industryId, industry: requested.industry, startedAt: requested.requestedAt.toISOString() });
  }
}
