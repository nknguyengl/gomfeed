import { Inject, Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import type { Logger } from '../logger.ts';
import { ACCESS_ASSERTION_HEADER, type AccessVerifier } from './access-assertion.ts';
import { HubHttpError } from './error-filter.ts';
import { attachSession, type HubRequest } from './tenant-guard.ts';
import { ACCESS_VERIFIER, LOGGER, SESSION_RESOLVER, SYSTEM_ADMIN_CHECK, type SessionResolver, type SystemAdminCheck } from './tokens.ts';

/** The only spelling of the back-office prefix accepted: lower case, nothing percent-encoded. */
export const SYSTEM_PATH_PREFIX = '/api/system/';

export type SystemDenial = 'path' | 'access' | 'session' | 'not-admin';

/**
 * A system admin of the back office (`/api/system/*`). The order is the invariant: the raw path
 * is the exact lower-case prefix → the Cloudflare Access assertion is valid (when Access is
 * configured) → a session → the user is in `HUB_SYSTEM_ADMINS`. Every refusal answers 404, signed
 * out included, so the back office does not show it exists; each is logged without header or
 * cookie values. With no admin configured every request ends at the admin check.
 */
@Injectable()
export class SystemAdminGuard implements CanActivate {
  constructor(
    @Inject(SESSION_RESOLVER) private readonly resolveSession: SessionResolver,
    @Inject(SYSTEM_ADMIN_CHECK) private readonly isSystemAdmin: SystemAdminCheck,
    @Inject(ACCESS_VERIFIER) private readonly verifyAccess: AccessVerifier | null,
    @Inject(LOGGER) private readonly logger: Logger,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<HubRequest>();
    const path = req.originalUrl.split('?')[0] ?? '';
    const deny = (cause: SystemDenial, userId: string | null = null): never => {
      this.logger.warn({ userId, path: path.slice(0, 200), cause }, 'system route refused');
      throw new HubHttpError(404, 'NOT_FOUND', 'Not found');
    };
    if (!path.startsWith(SYSTEM_PATH_PREFIX)) deny('path');
    if (this.verifyAccess) {
      const header = req.headers[ACCESS_ASSERTION_HEADER];
      if (!(await this.verifyAccess(typeof header === 'string' ? header : undefined))) deny('access');
    }
    const session = await attachSession(this.resolveSession, req);
    if (!session) return deny('session');
    if (!this.isSystemAdmin(session.userId)) deny('not-admin', session.userId);
    return true;
  }
}
