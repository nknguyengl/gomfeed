import { and, asc, count, eq, gt, gte, isNotNull, isNull, or, type SQL } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type pg from 'pg';
import { invitation, member, organization, user } from '../auth-schema.ts';

/** How a better-auth request names a workspace: its id, its slug, or one of its invitations. */
export interface WorkspaceRef {
  id?: string;
  slug?: string;
  invitationId?: string;
}

/**
 * Reads of better-auth's tables (schema `public`, no RLS) that happen before a tenant is bound:
 * membership checks, workspace pickers, invitation counts. These tables hold identity data
 * only, never business data, which is why they are reachable outside `withTenant`. Callers must
 * have authorized the request (session + membership) before showing results to a user.
 *
 * A workspace marked deleted is gone for every read that grants access: no membership in it, and
 * it is not listed. Only `isDeleted` (for refusing better-auth's own routes) looks at the marker.
 */
export interface AuthTables {
  membership(userId: string, workspaceId: string): Promise<{ memberId: string; role: string } | null>;
  workspacesOf(userId: string): Promise<{ id: string; name: string; slug: string; role: string }[]>;
  workspaceName(workspaceId: string): Promise<string | null>;
  members(workspaceId: string): Promise<{ memberId: string; userId: string; name: string; email: string; role: string; createdAt: Date }[]>;
  pendingInvitations(workspaceId: string): Promise<{ id: string; email: string; role: string | null; expiresAt: Date }[]>;
  /** Invitations the workspace created since `since`, whatever became of them (accepted, cancelled, expired). */
  countInvitationsSince(workspaceId: string, since: Date): Promise<number>;
  /** True when the workspace the reference names exists and is marked deleted. */
  isDeleted(ref: WorkspaceRef): Promise<boolean>;
}

export function createAuthTables(appPool: pg.Pool): AuthTables {
  const db = drizzle({ client: appPool });
  const pending = (workspaceId: string) =>
    and(eq(invitation.organizationId, workspaceId), eq(invitation.status, 'pending'), gt(invitation.expiresAt, new Date()));
  return {
    async membership(userId, workspaceId) {
      const rows = await db
        .select({ memberId: member.id, role: member.role })
        .from(member)
        .innerJoin(organization, eq(organization.id, member.organizationId))
        .where(and(eq(member.userId, userId), eq(member.organizationId, workspaceId), isNull(organization.deletedAt)))
        .limit(1);
      return rows[0] ?? null;
    },
    async workspacesOf(userId) {
      return db
        .select({ id: organization.id, name: organization.name, slug: organization.slug, role: member.role })
        .from(member)
        .innerJoin(organization, eq(organization.id, member.organizationId))
        .where(and(eq(member.userId, userId), isNull(organization.deletedAt)))
        .orderBy(asc(organization.name));
    },
    async workspaceName(workspaceId) {
      const rows = await db.select({ name: organization.name }).from(organization).where(eq(organization.id, workspaceId)).limit(1);
      return rows[0]?.name ?? null;
    },
    async members(workspaceId) {
      return db
        .select({ memberId: member.id, userId: user.id, name: user.name, email: user.email, role: member.role, createdAt: member.createdAt })
        .from(member)
        .innerJoin(user, eq(user.id, member.userId))
        .where(eq(member.organizationId, workspaceId))
        .orderBy(asc(member.createdAt));
    },
    async pendingInvitations(workspaceId) {
      return db
        .select({ id: invitation.id, email: invitation.email, role: invitation.role, expiresAt: invitation.expiresAt })
        .from(invitation)
        .where(pending(workspaceId))
        .orderBy(asc(invitation.createdAt));
    },
    async countInvitationsSince(workspaceId, since) {
      const [row] = await db
        .select({ n: count() })
        .from(invitation)
        .where(and(eq(invitation.organizationId, workspaceId), gte(invitation.createdAt, since)));
      return row?.n ?? 0;
    },
    async isDeleted(ref) {
      const names: SQL[] = [];
      if (ref.id) names.push(eq(organization.id, ref.id));
      if (ref.slug) names.push(eq(organization.slug, ref.slug));
      if (ref.invitationId) {
        names.push(eq(organization.id, db.select({ id: invitation.organizationId }).from(invitation).where(eq(invitation.id, ref.invitationId))));
      }
      if (names.length === 0) return false;
      const rows = await db
        .select({ id: organization.id })
        .from(organization)
        .where(and(or(...names), isNotNull(organization.deletedAt)))
        .limit(1);
      return rows.length > 0;
    },
  };
}
