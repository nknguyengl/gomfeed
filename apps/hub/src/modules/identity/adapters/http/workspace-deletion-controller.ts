import { Body, Controller, HttpCode, Inject, Post, Req } from '@nestjs/common';
import { DeleteWorkspaceRequest } from '@gomfeed/contracts';
import type { Request } from 'express';
import { AuditDenied } from '../../../../platform/nest/audited-denial.ts';
import { HubHttpError } from '../../../../platform/nest/error-filter.ts';
import { TenantOnly } from '../../../../platform/nest/scope-decorators.ts';
import { Can } from '../../../../platform/nest/tenant-guard.ts';
import type { HubRequestFields } from '../../../../platform/nest/tokens.ts';
import type { AuthTables } from '../auth-tables.ts';
import { WorkspaceDeletion } from '../../app/workspace-deletion.ts';
import { AUTH_TABLES } from './identity-tokens.ts';

type TenantRequest = Request & HubRequestFields;

/**
 * `POST /api/w/:ws/delete`: the owner deletes the workspace, confirming with its name. The
 * workspace is marked deleted and locked at once; the daily purge removes its data after the
 * retention period. No request transaction: the mark runs in a tenant transaction of its own.
 */
@Controller('api/w/:ws')
@TenantOnly()
export class WorkspaceDeletionController {
  constructor(
    @Inject(AUTH_TABLES) private readonly tables: AuthTables,
    private readonly deletion: WorkspaceDeletion,
  ) {}

  @Post('delete')
  @HttpCode(204)
  @Can('organization:delete')
  @AuditDenied('workspace.delete_denied')
  async delete(@Req() req: TenantRequest, @Body({ schema: DeleteWorkspaceRequest }) body: DeleteWorkspaceRequest): Promise<void> {
    const tenant = req.tenant!;
    const workspaceId = tenant.workspaceId;
    const userId = tenant.userId!;
    const name = await this.tables.workspaceName(workspaceId);
    if (name === null || name.trim() !== body.name) {
      throw new HubHttpError(400, 'NAME_MISMATCH', 'The name does not match the workspace');
    }
    await this.deletion.mark(workspaceId, userId);
  }
}
