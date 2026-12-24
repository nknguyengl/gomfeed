import { applyDecorators, SetMetadata, UseGuards, UseInterceptors } from '@nestjs/common';
import { SystemAdminGuard } from './system-admin-guard.ts';
import { AgentAuthGuard, ApiKeyGuard, SessionGuard, TenantGuard } from './tenant-guard.ts';
import { TenantTransactionInterceptor } from './tenant-transaction.ts';

/** Every route declares exactly one scope; `ScopeGuard` refuses routes without one. */
export const SCOPE_METADATA = 'hub:scope';
export type RouteScope = 'tenant' | 'tenant-only' | 'signed-in' | 'agent' | 'agent-only' | 'api-key' | 'system' | 'public';

/** Interceptor only: one tenant transaction per request, from `req.tenant` set by a scope guard. */
export const TenantTransaction = () => UseInterceptors(TenantTransactionInterceptor);

/** Signed-in member of `:ws`, one tenant transaction for the whole request. */
export const TenantScoped = () =>
  applyDecorators(SetMetadata(SCOPE_METADATA, 'tenant' satisfies RouteScope), UseGuards(TenantGuard), TenantTransaction());

/**
 * Signed-in member of `:ws` without a request transaction: SSE, long-polls, and routes that call
 * `auth.api` (better-auth takes its own connection). The handler opens short `withTenant` calls.
 */
export const TenantOnly = () =>
  applyDecorators(SetMetadata(SCOPE_METADATA, 'tenant-only' satisfies RouteScope), UseGuards(TenantGuard));

/** Signed-in user, no workspace: `/api/me`, `/api/workspaces`. No tenant transaction. */
export const SignedIn = () =>
  applyDecorators(SetMetadata(SCOPE_METADATA, 'signed-in' satisfies RouteScope), UseGuards(SessionGuard));

/** Agent bearer credential, one tenant transaction for the agent's workspace. */
export const AgentScoped = () =>
  applyDecorators(SetMetadata(SCOPE_METADATA, 'agent' satisfies RouteScope), UseGuards(AgentAuthGuard), TenantTransaction());

/**
 * Agent bearer credential without a request transaction: the long-poll, which waits for minutes
 * of wall time and opens short `withTenant` calls itself.
 */
export const AgentOnly = () =>
  applyDecorators(SetMetadata(SCOPE_METADATA, 'agent-only' satisfies RouteScope), UseGuards(AgentAuthGuard));

/**
 * An API key's bearer credential, which carries its workspace; a session cookie is never read. No
 * request transaction: an MCP answer reports a failed tool as a result, so the handler opens one
 * `withTenant` per call and rolls it back itself.
 */
export const ApiKeyOnly = () =>
  applyDecorators(SetMetadata(SCOPE_METADATA, 'api-key' satisfies RouteScope), UseGuards(ApiKeyGuard));

/**
 * A system admin (`HUB_SYSTEM_ADMINS`) on `/api/system/*`, behind Cloudflare Access when that is
 * configured; 404 to everyone else. No tenant transaction: handlers go through the system admin
 * service, which runs its own system transactions.
 */
export const SystemScoped = () =>
  applyDecorators(SetMetadata(SCOPE_METADATA, 'system' satisfies RouteScope), UseGuards(SystemAdminGuard));

/** No session needed: `/healthz` and anything a signed-out visitor may call. */
export const Public = () => SetMetadata(SCOPE_METADATA, 'public' satisfies RouteScope);
