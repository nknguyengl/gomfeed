import { Body, Controller, Get, HttpCode, Inject, Param, Patch, Post, Req } from '@nestjs/common';
import { DecideInput, DraftEditInput, type Lead, type PostAccountList } from '@gomfeed/contracts';
import type { Request } from 'express';
import { z } from 'zod';
import { AuditDenied } from '../../../../platform/nest/audited-denial.ts';
import { HubHttpError } from '../../../../platform/nest/error-filter.ts';
import { TenantScoped } from '../../../../platform/nest/scope-decorators.ts';
import { Can } from '../../../../platform/nest/tenant-guard.ts';
import { PERMISSION_CHECKER, type HubRequestFields, type PermissionChecker } from '../../../../platform/nest/tokens.ts';
import { LeadApproval, type ApprovalActor } from '../../app/lead-approval.ts';

type TenantRequest = Request & HubRequestFields;

const Uuid = z.uuid();
const idOf = (value: string): string => {
  const parsed = Uuid.safeParse(value);
  if (!parsed.success) throw new HubHttpError(400, 'BAD_INPUT', 'Id is not valid');
  return parsed.data;
};

/**
 * `PATCH /api/w/:ws/leads/:id/draft`, `POST /api/w/:ws/leads/:id/decide` and
 * `GET /api/w/:ws/post-accounts`: editing a draft, approving, skipping or marking a lead posted by hand, and the accounts
 * the member may post with. A role refusal of an edit or decision is audited.
 */
@Controller('api/w/:ws')
@TenantScoped()
export class DecideController {
  constructor(
    private readonly approval: LeadApproval,
    @Inject(PERMISSION_CHECKER) private readonly can: PermissionChecker,
  ) {}

  private actorOf(req: TenantRequest): ApprovalActor {
    const { memberId, userId, role } = req.tenant ?? {};
    if (!memberId || !userId || role === undefined) throw new Error('approval route reached without a signed-in member');
    return { memberId, userId, mayTakeOver: this.can(role, 'lead:configure'), admin: this.can(role, 'socialAccount:manage') };
  }

  @Patch('leads/:id/draft')
  @Can('draft:edit')
  @AuditDenied('lead.draft_edit_denied')
  editDraft(@Req() req: TenantRequest, @Param('id') id: string, @Body({ schema: DraftEditInput }) body: DraftEditInput): Promise<Lead> {
    return this.approval.editDraft(this.actorOf(req), idOf(id), body);
  }

  @Post('leads/:id/decide')
  @Can('draft:approve')
  @AuditDenied('lead.decide_denied')
  @HttpCode(200)
  decide(@Req() req: TenantRequest, @Param('id') id: string, @Body({ schema: DecideInput }) body: DecideInput): Promise<Lead> {
    return this.approval.decide(this.actorOf(req), idOf(id), body);
  }

  @Get('post-accounts')
  @Can('draft:approve')
  async postAccounts(@Req() req: TenantRequest): Promise<PostAccountList> {
    return { items: await this.approval.postAccounts(this.actorOf(req)) };
  }
}
