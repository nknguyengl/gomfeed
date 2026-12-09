import { Controller, Get, Inject, Query, Req } from '@nestjs/common';
import { Invitation, InvitationQuery, Member, MemberQuery, type InvitationPage, type MemberPage } from '@gomfeed/contracts';
import type { Request } from 'express';
import { pageInMemory, type InMemorySort } from '../../../../platform/paging.ts';
import { TenantOnly } from '../../../../platform/nest/scope-decorators.ts';
import { Can } from '../../../../platform/nest/tenant-guard.ts';
import type { HubRequestFields } from '../../../../platform/nest/tokens.ts';
import { matchesText } from '../../../../platform/text-match.ts';
import { parseRoles } from '../../domain/workspace-rules.ts';
import type { AuthTables } from '../auth-tables.ts';
import { AUTH_TABLES } from './identity-tokens.ts';

type TenantRequest = Request & HubRequestFields;

const workspaceOf = (req: TenantRequest): string => {
  const workspaceId = req.tenant?.workspaceId;
  if (!workspaceId) throw new Error('tenant route reached without a workspace');
  return workspaceId;
};

const memberSort: InMemorySort<Member, NonNullable<MemberQuery['sort']>['field']> = {
  id: (m) => m.id,
  createdAt: (m) => Date.parse(m.createdAt),
  name: (m) => m.name,
};

const invitationSort: InMemorySort<Invitation, NonNullable<InvitationQuery['sort']>['field']> = {
  id: (i) => i.id,
  expiresAt: (i) => Date.parse(i.expiresAt),
};

/**
 * `/api/w/:ws/members` and `/api/w/:ws/invitations`: paged reads of better-auth's member and
 * invitation rows for one workspace. Those tables have no row-level security, so the workspace
 * comes only from the route's tenant; changes stay on better-auth's organization endpoints.
 */
@Controller('api/w/:ws')
@TenantOnly()
export class MembersController {
  constructor(@Inject(AUTH_TABLES) private readonly tables: AuthTables) {}

  @Get('members')
  @Can('workspace:read')
  async members(@Req() req: TenantRequest, @Query({ schema: MemberQuery }) query: MemberQuery): Promise<MemberPage> {
    const rows = await this.tables.members(workspaceOf(req));
    const items = rows.map((m) =>
      Member.parse({ id: m.memberId, userId: m.userId, name: m.name, email: m.email, role: m.role, createdAt: m.createdAt.toISOString() }),
    );
    const { role, q } = query;
    return pageInMemory(items, query, memberSort, [
      role ? (m) => parseRoles(m.role).some((r) => role.includes(r)) : undefined,
      q ? (m) => matchesText([m.name, m.email], q) : undefined,
    ]);
  }

  /** Invitation ids are the invite links' tokens, so only members who may invite see them. */
  @Get('invitations')
  @Can('invitation:create')
  async invitations(@Req() req: TenantRequest, @Query({ schema: InvitationQuery }) query: InvitationQuery): Promise<InvitationPage> {
    const rows = await this.tables.pendingInvitations(workspaceOf(req));
    const items = rows.map((i) => Invitation.parse({ id: i.id, email: i.email, role: i.role, expiresAt: i.expiresAt.toISOString() }));
    const { role } = query;
    return pageInMemory(items, query, invitationSort, [role ? (i) => i.role !== null && parseRoles(i.role).some((r) => role.includes(r)) : undefined]);
  }
}
