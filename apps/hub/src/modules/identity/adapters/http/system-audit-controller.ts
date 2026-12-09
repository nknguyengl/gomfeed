import { Controller, Get, Inject, Query } from '@nestjs/common';
import { SystemAuditQuery, type SystemAuditPage } from '@gomfeed/contracts';
import { SystemScoped } from '../../../../platform/nest/scope-decorators.ts';
import type { SystemReads } from '../../system-admin-reads.ts';
import { SYSTEM_READS } from './identity-tokens.ts';

/** `GET /api/system/audit`: the trail across workspaces, newest first; reading it is not audited. */
@Controller('api/system/audit')
@SystemScoped()
export class SystemAuditController {
  constructor(@Inject(SYSTEM_READS) private readonly reads: SystemReads) {}

  @Get()
  list(@Query({ schema: SystemAuditQuery }) query: SystemAuditQuery): Promise<SystemAuditPage> {
    return this.reads.listAudit(query);
  }
}
