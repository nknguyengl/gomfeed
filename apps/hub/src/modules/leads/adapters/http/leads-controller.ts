import { Body, Controller, Get, HttpCode, Inject, Param, Post, Query, Req } from '@nestjs/common';
import { LeadQuery, LeadVersionInput, type Lead, type LeadCounts, type LeadDetail, type LeadPage } from '@gomfeed/contracts';
import type { Request } from 'express';
import { z } from 'zod';
import { HubHttpError } from '../../../../platform/nest/error-filter.ts';
import { TenantScoped } from '../../../../platform/nest/scope-decorators.ts';
import { Can } from '../../../../platform/nest/tenant-guard.ts';
import { PERMISSION_CHECKER, type HubRequestFields, type PermissionChecker } from '../../../../platform/nest/tokens.ts';
import { LeadStore } from '../../app/lead-store.ts';

type TenantRequest = Request & HubRequestFields;

const Uuid = z.uuid();
const idOf = (value: string): string => {
  const parsed = Uuid.safeParse(value);
  if (!parsed.success) throw new HubHttpError(400, 'BAD_INPUT', 'Id is not valid');
  return parsed.data;
};

const memberOf = (req: TenantRequest): { memberId: string; role: string } => {
  const memberId = req.tenant?.memberId;
  const role = req.tenant?.role;
  if (!memberId || role === undefined) throw new Error('lead route reached without a signed-in member');
  return { memberId, role };
};

/** `/api/w/:ws/leads*`: the lead list and its counts, a lead's history, and taking a lead from the pool or giving it back. */
@Controller('api/w/:ws/leads')
@TenantScoped()
export class LeadsController {
  constructor(
    private readonly leads: LeadStore,
    @Inject(PERMISSION_CHECKER) private readonly can: PermissionChecker,
  ) {}

  @Get()
  @Can('lead:read')
  list(@Req() req: TenantRequest, @Query({ schema: LeadQuery }) query: LeadQuery): Promise<LeadPage> {
    return this.leads.list(query, memberOf(req).memberId);
  }

  // Declared before `:id`, which would take `counts` for an id.
  @Get('counts')
  @Can('lead:read')
  counts(): Promise<LeadCounts> {
    return this.leads.counts();
  }

  @Get(':id')
  @Can('lead:read')
  detail(@Param('id') id: string): Promise<LeadDetail> {
    return this.leads.detail(idOf(id));
  }

  @Post(':id/claim')
  @Can('lead:claim')
  @HttpCode(200)
  claim(@Req() req: TenantRequest, @Param('id') id: string, @Body({ schema: LeadVersionInput }) body: LeadVersionInput): Promise<Lead> {
    return this.leads.claim(idOf(id), memberOf(req).memberId, body.version);
  }

  @Post(':id/release')
  @Can('lead:claim')
  @HttpCode(200)
  release(@Req() req: TenantRequest, @Param('id') id: string, @Body({ schema: LeadVersionInput }) body: LeadVersionInput): Promise<Lead> {
    const { memberId, role } = memberOf(req);
    return this.leads.release(idOf(id), memberId, body.version, this.can(role, 'lead:configure'));
  }
}
