import { Controller, Get, Req } from '@nestjs/common';
import { SystemMe } from '@gomfeed/contracts';
import type { Request } from 'express';
import { SystemScoped } from '../../../../platform/nest/scope-decorators.ts';
import type { HubRequestFields } from '../../../../platform/nest/tokens.ts';

/** The back office's own check: who is signed in, answered only to a system admin. */
@Controller('api/system')
@SystemScoped()
export class SystemMeController {
  @Get('me')
  me(@Req() req: Request & HubRequestFields): SystemMe {
    const session = req.session!;
    return SystemMe.parse({ user: { id: session.userId, email: session.email, name: session.name } });
  }
}
