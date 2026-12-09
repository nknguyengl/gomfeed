import { Controller, Get, Query } from '@nestjs/common';
import { AuditPage, AuditQuery } from '@gomfeed/contracts';
import { TenantScoped } from '../../../../platform/nest/scope-decorators.ts';
import { Can } from '../../../../platform/nest/tenant-guard.ts';
import { TenantTx } from '../../../../platform/nest/tenant-transaction.ts';
import { readAuditPage } from '../audit-trail.ts';

/** `GET /api/w/:ws/audit`: the workspace's trail, newest first; RLS keeps it to this workspace. */
@Controller('api/w/:ws/audit')
@TenantScoped()
export class AuditController {
  constructor(private readonly tenant: TenantTx) {}

  @Get()
  @Can('audit:read')
  async list(@Query({ schema: AuditQuery }) query: AuditQuery): Promise<AuditPage> {
    return readAuditPage(this.tenant.tx, this.tenant.workspaceId, query);
  }
}
