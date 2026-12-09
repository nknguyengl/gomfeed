import { Body, Controller, Get, HttpCode, Inject, Param, Post, Query, Req } from '@nestjs/common';
import {
  ConfirmedBody,
  RestoredWorkspace,
  SystemWorkspaceQuery,
  type SystemWorkspaceDetail,
  type SystemWorkspacePage,
} from '@gomfeed/contracts';
import type { Request } from 'express';
import { SystemScoped } from '../../../../platform/nest/scope-decorators.ts';
import type { HubRequestFields } from '../../../../platform/nest/tokens.ts';
import type { SystemAdmin } from '../../system-admin.ts';
import type { SystemReads } from '../../system-admin-reads.ts';
import { SYSTEM_ADMIN, SYSTEM_READS } from './identity-tokens.ts';
import { answerSystem } from './system-errors.ts';
import { SystemWriteGate } from './system-write-gate.ts';

type SystemRequest = Request & HubRequestFields;

/**
 * `GET /api/system/workspaces[/:id]`: every workspace, and one with its usage and owners. The
 * write restores it, as `hub system` does.
 */
@Controller('api/system/workspaces')
@SystemScoped()
export class SystemWorkspacesController {
  constructor(
    @Inject(SYSTEM_READS) private readonly reads: SystemReads,
    @Inject(SYSTEM_ADMIN) private readonly admin: SystemAdmin,
    private readonly gate: SystemWriteGate,
  ) {}

  @Get()
  list(@Query({ schema: SystemWorkspaceQuery }) query: SystemWorkspaceQuery): Promise<SystemWorkspacePage> {
    return this.reads.listWorkspaces(query);
  }

  @Get(':id')
  show(@Req() req: SystemRequest, @Param('id') id: string): Promise<SystemWorkspaceDetail> {
    return answerSystem(this.reads.showWorkspace(id, `web:${req.session!.userId}`));
  }

  @Post(':id/restore')
  @HttpCode(200)
  async restore(@Req() req: SystemRequest, @Param('id') id: string, @Body({ schema: ConfirmedBody }) body: ConfirmedBody): Promise<RestoredWorkspace> {
    const actor = this.gate.admit(req);
    const restored = await answerSystem(this.admin.restoreWorkspace({ workspace: id, reason: body.reason, actor }));
    return RestoredWorkspace.parse({ workspaceId: restored.workspaceId, deletedAt: restored.deletedAt.toISOString() });
  }
}
