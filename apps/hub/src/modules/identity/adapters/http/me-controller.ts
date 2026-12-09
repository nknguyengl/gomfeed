import { Controller, Get, Inject, Req } from '@nestjs/common';
import { Me, WorkspaceList, type MyWorkspace } from '@gomfeed/contracts';
import type { Request } from 'express';
import type { RuntimeConfig } from '../../../../platform/config.ts';
import { SignedIn } from '../../../../platform/nest/scope-decorators.ts';
import { HUB_CONFIG, SYSTEM_ADMIN_CHECK, type HubRequestFields, type SystemAdminCheck } from '../../../../platform/nest/tokens.ts';
import { permissionsOf, primaryRole } from '../../access-control.ts';
import type { AuthTables } from '../auth-tables.ts';
import { AUTH_TABLES } from './identity-tokens.ts';

type SignedInRequest = Request & HubRequestFields;

/** The signed-in user and their workspaces; no workspace is bound to these routes. */
@Controller('api')
@SignedIn()
export class MeController {
  constructor(
    @Inject(AUTH_TABLES) private readonly tables: AuthTables,
    @Inject(HUB_CONFIG) private readonly config: RuntimeConfig,
    @Inject(SYSTEM_ADMIN_CHECK) private readonly isSystemAdmin: SystemAdminCheck,
  ) {}

  /** Workspaces the user holds a known role in; a membership with no known role is hidden. */
  private async workspacesOf(userId: string) {
    const rows = await this.tables.workspacesOf(userId);
    return rows.flatMap((row) => {
      const role = primaryRole(row.role);
      return role ? [{ ...row, role, permissions: permissionsOf(row.role) }] : [];
    });
  }

  @Get('me')
  async me(@Req() req: SignedInRequest): Promise<Me> {
    const session = req.session!;
    const workspaces: MyWorkspace[] = (await this.workspacesOf(session.userId)) as MyWorkspace[];
    const active = workspaces.find((w) => w.id === session.activeOrganizationId);
    return Me.parse({
      user: { id: session.userId, email: session.email, name: session.name },
      workspaces,
      defaultWorkspaceId: active?.id ?? workspaces[0]?.id ?? null,
      workspaceLlm: this.config.WORKSPACE_LLM,
      siteReading: this.config.FIRECRAWL !== null,
      ...(this.isSystemAdmin(session.userId) ? { systemAdmin: true } : {}),
    });
  }

  @Get('workspaces')
  async workspaces(@Req() req: SignedInRequest): Promise<WorkspaceList> {
    const rows = await this.workspacesOf(req.session!.userId);
    return WorkspaceList.parse({ workspaces: rows.map(({ id, name, slug, role }) => ({ id, name, slug, role })) });
  }
}
