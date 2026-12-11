// better-auth on the same origin (`/api/auth`, rewritten to the hub). Organization calls live only
// in this file (lint forbids `authClient.organization.*` elsewhere): every workspace-scoped one
// passes the workspace of the URL as `organizationId`, because the session's active organization
// is shared by all tabs. Import it from client components only.
import type { InvitableRole, WorkspaceRole } from '@gomfeed/contracts';
import { organizationClient } from 'better-auth/client/plugins';
import { createAccessControl } from 'better-auth/plugins/access';
import { defaultStatements } from 'better-auth/plugins/organization/access';
import { createAuthClient } from 'better-auth/react';

import { HubError } from '@/data/hub/errors';

import { AuthError, type BetterAuthError } from './auth-errors';

// The client only needs the hub's role names (so `inviteMember`/`updateMemberRole` accept
// operator and viewer). Permissions themselves come from GET /api/me and are enforced by the hub,
// so these roles carry no statements and must never be used for a client-side permission check.
const ac = createAccessControl(defaultStatements);
const roles = { owner: ac.newRole({}), admin: ac.newRole({}), operator: ac.newRole({}), viewer: ac.newRole({}) } satisfies Record<
  WorkspaceRole,
  ReturnType<typeof ac.newRole>
>;

// In the browser better-auth defaults to `${location.origin}/api/auth`; the base path keeps the
// module loadable while a client component is rendered on the server, where it is never called.
export const authClient = createAuthClient({ basePath: '/api/auth', plugins: [organizationClient({ ac, roles })] });

type AuthResult<T> = { data: T; error: null } | { data: null; error: BetterAuthError };

export type { BetterAuthError };

/** A better-auth error as the HubError the hub API throws, so screens describe both the same way. */
export function authError(error: BetterAuthError, fallback: string): AuthError {
  return new AuthError(error, fallback);
}

/**
 * Runs a better-auth call. better-auth answers a refusal in `{ error }` but lets a failed fetch
 * (offline, the hub down) throw the browser's TypeError ("Failed to fetch"); that becomes the
 * same "unreachable" HubError the hub API throws, so no raw browser message reaches a screen.
 */
export async function reachAuth<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    if (error instanceof TypeError) throw new HubError(0, 'BUSY', 'The auth server is unreachable', false, { cause: error });
    throw error;
  }
}

/**
 * Runs a better-auth call of a form (sign-in, sign-up, a password reset) that needs no data back:
 * null once it went through, or the error to show, a refusal as an AuthError and a failed fetch as
 * the "unreachable" HubError. It never throws, so a form always gets its button back.
 */
export async function attemptAuth(call: () => Promise<{ error: BetterAuthError | null }>, fallback: string): Promise<Error | null> {
  try {
    const { error } = await reachAuth(call);
    return error ? authError(error, fallback) : null;
  } catch (error) {
    return error instanceof Error ? error : new Error(String(error));
  }
}

/**
 * better-auth answers `{data, error}`; turn the error half into the same HubError the hub API
 * throws. The hub already answers an organization permission denial with 403, so 401 here only
 * ever means "no session".
 */
export async function unwrap<T>(call: Promise<AuthResult<T>>): Promise<NonNullable<T>> {
  const { data, error } = await reachAuth(() => call);
  if (error) throw authError(error, `HTTP ${error.status}`);
  if (data === null || data === undefined) throw new HubError(500, 'INTERNAL', 'Empty answer from the auth server');
  return data;
}

/** Member and invitation calls of one workspace; `organizationId` is never left to the session. */
export function orgApi(ws: string) {
  const org = authClient.organization;
  const organizationId = ws;
  return {
    listMembers: () => unwrap(org.listMembers({ query: { organizationId, limit: 200 } })),
    updateMemberRole: (memberId: string, role: WorkspaceRole) => unwrap(org.updateMemberRole({ memberId, role, organizationId })),
    removeMember: (memberIdOrEmail: string) => unwrap(org.removeMember({ memberIdOrEmail, organizationId })),
    inviteMember: (email: string, role: InvitableRole) => unwrap(org.inviteMember({ email, role, organizationId })),
    listInvitations: () => unwrap(org.listInvitations({ query: { organizationId } })),
    cancelInvitation: (invitationId: string) => unwrap(org.cancelInvitation({ invitationId })),
  };
}

/** Organization calls that are not bound to an open workspace. */
export const workspaceAuth = {
  /** The hub provisions settings, limits and keys in a hook; `metadata.timezone` seeds the settings. */
  create: (name: string, timezone: string) =>
    unwrap(authClient.organization.create({ name, slug: slugFor(name), metadata: { timezone } })),
  getInvitation: (id: string) => unwrap(authClient.organization.getInvitation({ query: { id } })),
  acceptInvitation: (invitationId: string) => unwrap(authClient.organization.acceptInvitation({ invitationId })),
  rejectInvitation: (invitationId: string) => unwrap(authClient.organization.rejectInvitation({ invitationId })),
};

/** Unique, URL-safe slug; the name stays the display label. */
export function slugFor(name: string): string {
  const base = name
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return `${base || 'workspace'}-${crypto.randomUUID().slice(0, 8)}`;
}

/** Shareable link of an invitation; the invitee signs in (or up) and accepts it there. Browser only: it reads `location`. */
export const invitationLink = (invitationId: string): string => `${location.origin}/invite/${encodeURIComponent(invitationId)}`;
