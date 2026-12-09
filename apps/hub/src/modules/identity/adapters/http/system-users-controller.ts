import { Controller, Get, Inject, Query, Req } from '@nestjs/common';
import { SystemUserQuery, type SystemUserPage } from '@gomfeed/contracts';
import type { Request } from 'express';
import { SystemScoped } from '../../../../platform/nest/scope-decorators.ts';
import type { HubRequestFields } from '../../../../platform/nest/tokens.ts';
import type { SystemReads } from '../../system-admin-reads.ts';
import { SYSTEM_READS } from './identity-tokens.ts';

type SystemRequest = Request & HubRequestFields;

/** `GET /api/system/users`: every account, audited per request. */
@Controller('api/system')
@SystemScoped()
export class SystemUsersController {
  constructor(@Inject(SYSTEM_READS) private readonly reads: SystemReads) {}

  @Get('users')
  users(@Req() req: SystemRequest, @Query({ schema: SystemUserQuery }) query: SystemUserQuery): Promise<SystemUserPage> {
    return this.reads.listUsers(query, `web:${req.session!.userId}`);
  }
}
