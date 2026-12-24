import type { IncomingHttpHeaders } from 'node:http';
import type { ApiKeyScope } from '@gomfeed/contracts';

/**
 * DI tokens for the framework-agnostic platform objects (plain factories, no decorators) and for
 * what the identity module provides to the platform. `platform` never imports `modules`: the
 * composition root binds the identity providers to these tokens.
 */
export const HUB_CONFIG = Symbol('HUB_CONFIG');
export const LOGGER = Symbol('LOGGER');
export const JOBS = Symbol('JOBS');
/** The hub's `Mailer`, or null when it runs without mail (no `HUB_RESEND_API_KEY`). */
export const MAILER = Symbol('MAILER');
/** The operator's notices (`OpsNotifier`): Telegram with `HUB_OPS_TELEGRAM_*`, otherwise a no-op. */
export const OPS_NOTIFIER = Symbol('OPS_NOTIFIER');
/** Envelope encryption under HUB_KEK (`createSecrets`). */
export const SECRETS = Symbol('SECRETS');
/** better-auth instance; provided by the identity module. */
export const AUTH = Symbol('AUTH');
export const SESSION_RESOLVER = Symbol('SESSION_RESOLVER');
export const MEMBERSHIP_RESOLVER = Symbol('MEMBERSHIP_RESOLVER');
export const PERMISSION_CHECKER = Symbol('PERMISSION_CHECKER');
/** Verifies agent bearer credentials; the agent module provides it. Absent → every agent route is 401. */
export const AGENT_AUTHENTICATOR = Symbol('AGENT_AUTHENTICATOR');
/** Verifies API keys; the identity module provides it. */
export const API_KEY_AUTHENTICATOR = Symbol('API_KEY_AUTHENTICATOR');

/**
 * `(userId) => boolean`: whether the user is a system admin (`HUB_SYSTEM_ADMINS`). The only reader
 * of that list: the back-office guard and `/api/me` both ask it.
 */
export const SYSTEM_ADMIN_CHECK = Symbol('SYSTEM_ADMIN_CHECK');
export type SystemAdminCheck = (userId: string) => boolean;
/** The Cloudflare Access check of `/api/system/*` (`AccessVerifier`), or null when Access is not configured. */
export const ACCESS_VERIFIER = Symbol('ACCESS_VERIFIER');

/**
 * Starts a group discovery search now (`GroupSearchRunner`); the discovery module provides it, and
 * the back office's run action injects it (absent: discovery is not loaded).
 */
export const GROUP_SEARCH_RUNNER = Symbol('GROUP_SEARCH_RUNNER');
export interface GroupSearchRunner {
  /** Why no search can start now (finder off, a run in flight, every engine blocking), or null when one can. */
  unavailable(): Promise<'off' | 'busy' | 'blocked' | null>;
  /** Starts the live industry's search now, outside the weekly budget; false when it did not start. */
  runNow(industryId: string): Promise<boolean>;
}

/** The signed-in user, as resolved from the request cookies. */
export interface SessionInfo {
  userId: string;
  email: string;
  name: string;
  /** Raw `session.active_organization_id`; only used to pick a default workspace, never as tenant. */
  activeOrganizationId: string | null;
}

export type SessionResolver = (headers: IncomingHttpHeaders) => Promise<SessionInfo | null>;

/** Membership of a user in a workspace (pre-tenant lookup); null when not a member. */
export type MembershipResolver = (
  userId: string,
  workspaceId: string,
) => Promise<{ memberId: string; role: string } | null>;

/** True when the stored (possibly comma-separated) role grants `permission` (`resource:action`). */
export type PermissionChecker = (storedRole: string, permission: string) => boolean;

/**
 * Resolves an agent request to its workspace; null when the credential is missing or invalid. It
 * may throw an HTTP error instead (429 once `ip` failed too often).
 */
export type AgentAuthenticator = (request: {
  headers: IncomingHttpHeaders;
  ip: string;
}) => Promise<{ workspaceId: string; agentId: string } | null>;

/** The member an API key acts for, with the role they have now and what the key allows of it. */
export interface ApiKeyPrincipal {
  keyId: string;
  workspaceId: string;
  memberId: string;
  userId: string;
  role: string;
  scopes: readonly ApiKeyScope[];
}

/**
 * Resolves an API key to its member; null for any key that does not work, whatever the reason. It
 * may throw an HTTP error instead (429 once `ip` failed, or the key was used, too often).
 */
export type ApiKeyAuthenticator = (request: { headers: IncomingHttpHeaders; ip: string }) => Promise<ApiKeyPrincipal | null>;

/**
 * The workspace a request acts on. Set only by a scope guard after the uuid and membership (or
 * agent credential, or API key) checks; the transaction interceptor trusts nothing else.
 */
export interface TenantInfo {
  workspaceId: string;
  source: 'session' | 'agent' | 'api-key';
  /** Agent requests only. */
  agentId?: string;
  /** API key requests only. */
  apiKey?: { id: string; scopes: readonly ApiKeyScope[] };
  /** Session and API key requests only. */
  userId?: string;
  memberId?: string;
  /** better-auth role string; may hold several comma-separated roles. */
  role?: string;
}

export interface HubRequestFields {
  tenant?: TenantInfo;
  session?: SessionInfo;
}
