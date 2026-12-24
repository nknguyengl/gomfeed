import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  Optional,
  SetMetadata,
  UnauthorizedException,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { WorkspaceId } from '@gomfeed/contracts';
import type { Request } from 'express';
import { z } from 'zod';
import type { TenantDb } from '../db/with-tenant.ts';
import type { Logger } from '../logger.ts';
import { AUDIT_DENIED_METADATA, recordDenial } from './audited-denial.ts';
import { clientIp } from './client-ip.ts';
import { TENANT_DB } from './db-tokens.ts';
import { currentRequestContext } from './request-context.ts';
import {
  AGENT_AUTHENTICATOR,
  API_KEY_AUTHENTICATOR,
  LOGGER,
  MEMBERSHIP_RESOLVER,
  PERMISSION_CHECKER,
  SESSION_RESOLVER,
  type AgentAuthenticator,
  type ApiKeyAuthenticator,
  type HubRequestFields,
  type MembershipResolver,
  type PermissionChecker,
  type SessionResolver,
} from './tokens.ts';

const CAN_METADATA = 'hub:can';
const Uuid = z.uuid();

/**
 * Role permissions the member needs, checked by `TenantGuard` after membership:
 * `@Can('member:invite')`. Names follow the identity module's access-control statements.
 */
export const Can = (...permissions: string[]) => SetMetadata(CAN_METADATA, permissions);

export type HubRequest = Request & HubRequestFields;

/** The request's session, set on `req.session` and the request context; null when signed out. */
export async function attachSession(resolve: SessionResolver, req: HubRequest) {
  const session = await resolve(req.headers);
  if (!session) return null;
  req.session = session;
  const requestContext = currentRequestContext();
  if (requestContext) requestContext.userId = session.userId;
  return session;
}

async function requireSession(resolve: SessionResolver, req: HubRequest) {
  const session = await attachSession(resolve, req);
  if (!session) throw new UnauthorizedException('Sign in first');
  return session;
}

/** A signed-in user (401 otherwise); sets `req.session`. */
@Injectable()
export class SessionGuard implements CanActivate {
  constructor(@Inject(SESSION_RESOLVER) private readonly resolveSession: SessionResolver) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    await requireSession(this.resolveSession, context.switchToHttp().getRequest<HubRequest>());
    return true;
  }
}

/**
 * Binds a session request to the workspace in its path. The order is the invariant:
 * session (401) → `:ws` is a uuid (400) → the user is still a member (403) → role permissions
 * (403) → only then may the interceptor call `withTenant`. The workspace never comes from the
 * session: `activeOrganizationId` is shared by every tab of the browser. A role refusal on a route
 * marked `@AuditDenied` is written to the audit log first, in its own transaction.
 */
@Injectable()
export class TenantGuard implements CanActivate {
  constructor(
    @Inject(SESSION_RESOLVER) private readonly resolveSession: SessionResolver,
    @Inject(MEMBERSHIP_RESOLVER) private readonly resolveMembership: MembershipResolver,
    @Inject(PERMISSION_CHECKER) private readonly can: PermissionChecker,
    @Inject(TENANT_DB) private readonly tenantDb: TenantDb,
    @Inject(LOGGER) private readonly logger: Logger,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<HubRequest>();
    const session = await requireSession(this.resolveSession, req);

    const raw = req.params['ws'];
    if (raw === undefined) throw new Error('TenantGuard on a route without a :ws path parameter');
    const parsed = WorkspaceId.safeParse(raw);
    if (!parsed.success) throw new BadRequestException('Workspace id is not valid');
    const member = await this.resolveMembership(session.userId, parsed.data);
    if (!member) throw new ForbiddenException('You are not a member of this workspace');

    const needed = this.reflector.getAllAndOverride<string[] | undefined>(CAN_METADATA, [
      context.getHandler(),
      context.getClass(),
    ]);
    for (const permission of needed ?? []) {
      if (this.can(member.role, permission)) continue;
      const action = this.reflector.getAllAndOverride<string | undefined>(AUDIT_DENIED_METADATA, [context.getHandler(), context.getClass()]);
      if (action) {
        // Only a well-formed id is kept: anything else (a NUL character, say) would fail the insert.
        const target = Uuid.safeParse(req.params['id']);
        await recordDenial(this.tenantDb, this.logger, parsed.data, {
          actor: { type: 'user', id: session.userId },
          action,
          target: target.success ? target.data : null,
          metadata: { reason: 'role', permission, role: member.role, memberId: member.memberId },
        });
      }
      throw new ForbiddenException('Your role does not allow this');
    }

    req.tenant = {
      workspaceId: parsed.data,
      source: 'session',
      userId: session.userId,
      memberId: member.memberId,
      role: member.role,
    };
    return true;
  }
}

/**
 * Binds an agent request to its workspace from the bearer credential. A cookie alone is never
 * enough here, and a bearer alone never passes `TenantGuard`. Until the agent module provides an
 * authenticator, every agent route answers 401.
 */
@Injectable()
export class AgentAuthGuard implements CanActivate {
  constructor(@Optional() @Inject(AGENT_AUTHENTICATOR) private readonly authenticate?: AgentAuthenticator) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<HubRequest>();
    const agent = this.authenticate ? await this.authenticate({ headers: req.headers, ip: clientIp(req) }) : null;
    if (!agent) throw new UnauthorizedException('Agent credential required');
    req.tenant = { workspaceId: agent.workspaceId, source: 'agent', agentId: agent.agentId };
    return true;
  }
}

/**
 * Binds a request to the workspace and member of its API key. Every refusal answers the same 401,
 * so a caller cannot tell a wrong key from an expired or revoked one.
 */
@Injectable()
export class ApiKeyGuard implements CanActivate {
  constructor(@Inject(API_KEY_AUTHENTICATOR) private readonly authenticate: ApiKeyAuthenticator) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<HubRequest>();
    const key = await this.authenticate({ headers: req.headers, ip: clientIp(req) });
    if (!key) throw new UnauthorizedException('A valid API key is required');
    req.tenant = {
      workspaceId: key.workspaceId,
      source: 'api-key',
      apiKey: { id: key.keyId, scopes: key.scopes },
      userId: key.userId,
      memberId: key.memberId,
      role: key.role,
    };
    return true;
  }
}
