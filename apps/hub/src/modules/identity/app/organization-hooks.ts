import { WorkspaceId } from '@gomfeed/contracts';
import { APIError, createAuthMiddleware, getSessionFromCtx } from 'better-auth/api';
import type { organization as organizationPlugin } from 'better-auth/plugins';
import { recordAudit, type AuditEntryInput } from '../../../platform/audit.ts';
import type { TenantDb, Tx } from '../../../platform/db/with-tenant.ts';
import { notify } from '../../../platform/nest/notify-hub.ts';
import { currentRequestContext } from '../../../platform/nest/request-context.ts';
import type { Logger } from '../../../platform/logger.ts';
import type { Secrets } from '../../../platform/secrets.ts';
import type { AuthTables, WorkspaceRef } from '../adapters/auth-tables.ts';
import { canCreateInvitationToday, DEFAULT_TIMEZONE, INVITATION_WINDOW_MS, Timezone, parseRoles } from '../domain/workspace-rules.ts';
import { workspaceSettings } from '../schema.ts';
import type { IdentityEvents, MemberRemovedEvent } from './identity-events.ts';

type OrganizationOptions = NonNullable<Parameters<typeof organizationPlugin>[0]>;
export type OrganizationHooks = NonNullable<OrganizationOptions['organizationHooks']>;

export interface OrganizationHookDeps {
  tenantDb: TenantDb;
  secrets: Secrets<Tx>;
  tables: AuthTables;
  events: IdentityEvents;
  logger: Logger;
}

type Actor = AuditEntryInput['actor'];

/**
 * The signed-in user making the request (set by the session-actor middleware), falling back to
 * the user the hook names, which better-auth sets to the acting user for these hooks.
 */
function actor(fallbackUserId: string): Actor {
  return { type: 'user', id: currentRequestContext()?.userId ?? fallbackUserId };
}

/** For hooks whose `user` is not the actor (remove member): the request must name one. */
function requiredActor(): Actor {
  const id = currentRequestContext()?.userId;
  if (!id) throw new APIError('UNAUTHORIZED', { message: 'Sign in first', code: 'NEED_LOGIN' });
  return { type: 'user', id };
}

/** Timezone chosen at creation (organization metadata), or the default when absent/invalid. */
function timezoneFrom(metadata: unknown): string {
  let value: unknown = metadata;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      return DEFAULT_TIMEZONE;
    }
  }
  const tz = (value as { timezone?: unknown } | null | undefined)?.timezone;
  const parsed = Timezone.safeParse(tz);
  return parsed.success ? parsed.data : DEFAULT_TIMEZONE;
}

/** What every way out of a workspace does: other modules let go of the member's rows first... */
function memberLeaving(deps: OrganizationHookDeps, event: MemberRemovedEvent): Promise<void> {
  return deps.tenantDb.withTenant(event.workspaceId, (tx) => deps.events.emitMemberLeaving(tx, event));
}

/** ...and once the member row is gone: the audit row, the closing of their streams, the event. */
async function memberRemoved(deps: OrganizationHookDeps, member: { id: string; organizationId: string; role: string }, userId: string, who: Actor): Promise<void> {
  const workspaceId = member.organizationId;
  await deps.tenantDb.withTenant(workspaceId, async (tx) => {
    await recordAudit(tx, { workspaceId, actor: who, action: 'member.removed', target: member.id, metadata: { userId, role: member.role } });
    // Delivered on commit: the removed user's open streams close.
    await notify(tx, { type: 'member.removed', workspaceId, memberId: member.id, userId });
  });
  await deps.events.emitMemberRemoved({ workspaceId, memberId: member.id, userId });
}

/**
 * better-auth organization hooks: provision a new workspace, bound the invitations a day, and
 * audit membership changes. Writes to tenant tables go through `withTenant` of the
 * organization concerned; the audit row commits in the same transaction as the provisioning.
 */
export function createOrganizationHooks(deps: OrganizationHookDeps): OrganizationHooks {
  const { tenantDb, secrets, tables } = deps;

  const audit = (workspaceId: string, entry: Omit<AuditEntryInput, 'workspaceId'>) =>
    tenantDb.withTenant(workspaceId, (tx) => recordAudit(tx, { ...entry, workspaceId }));

  return {
    async afterCreateOrganization({ organization, user }) {
      const who = actor(user.id);
      await tenantDb.withTenant(organization.id, async (tx) => {
        await tx
          .insert(workspaceSettings)
          .values({ workspaceId: organization.id, timezone: timezoneFrom(organization.metadata), cutoverDone: true });
        await secrets.ensureKey(tx, { workspaceId: organization.id, actor: who });
        await recordAudit(tx, {
          workspaceId: organization.id,
          actor: who,
          action: 'workspace.created',
          target: organization.id,
          metadata: { slug: organization.slug },
        });
      });
      deps.events.emitWorkspaceCreated({ workspaceId: organization.id, userId: user.id });
    },

    async beforeCreateInvitation({ invitation }) {
      const workspaceId = invitation.organizationId;
      const createdInWindow = await tables.countInvitationsSince(workspaceId, new Date(Date.now() - INVITATION_WINDOW_MS));
      // Invitations send mail to any address, so inviting must not become a way to flood
      // inboxes: cancelling an invitation does not give back its place in this count.
      const check = canCreateInvitationToday({ createdInWindow });
      if (!check.ok) throw new APIError('TOO_MANY_REQUESTS', { message: check.reason, code: 'RATE_LIMITED' });
    },

    async afterCreateInvitation({ invitation, inviter }) {
      await audit(invitation.organizationId, {
        actor: actor(inviter.id),
        action: 'member.invited',
        target: invitation.id,
        metadata: { role: invitation.role },
      });
    },

    async afterAcceptInvitation({ invitation, member, user }) {
      await audit(invitation.organizationId, {
        actor: actor(user.id),
        action: 'invitation.accepted',
        target: member.id,
        metadata: { invitationId: invitation.id, role: member.role },
      });
    },

    async afterUpdateMemberRole({ member, previousRole, user }) {
      await audit(member.organizationId, {
        actor: actor(user.id),
        action: 'member.role_changed',
        target: member.id,
        metadata: { from: previousRole, to: member.role },
      });
    },

    async beforeRemoveMember({ member, user }) {
      // Refuse before anything changes when the remover is unknown: the audit row needs them.
      requiredActor();
      await memberLeaving(deps, { workspaceId: member.organizationId, memberId: member.id, userId: user.id });
    },

    async afterRemoveMember({ member, user }) {
      await memberRemoved(deps, member, user.id, requiredActor());
    },
  };
}

const LEAVE_PATH = '/organization/leave';

const isOwner = (role: string): boolean => parseRoles(role).includes('owner');

/** The member row better-auth's leave endpoint answers with; anything else (an `APIError`) is a refusal. */
function leftMember(value: unknown): { id: string; organizationId: string; userId: string; role: string } | null {
  if (typeof value !== 'object' || value === null) return null;
  const { id, organizationId, userId, role } = value as Record<string, unknown>;
  return typeof id === 'string' && typeof organizationId === 'string' && typeof userId === 'string' && typeof role === 'string'
    ? { id, organizationId, userId, role }
    : null;
}

/** Organization routes that name no existing workspace. */
const UNSCOPED_PATHS = new Set(['/organization/create', '/organization/check-slug', '/organization/list']);

function field(source: unknown, key: string): unknown {
  return typeof source === 'object' && source !== null ? (source as Record<string, unknown>)[key] : undefined;
}

/**
 * The canonical form of an id Postgres would read as a uuid. Postgres also takes upper case, braces
 * and missing hyphens (`{…}`, 32 hex digits), and better-auth hands the value over as it came: the
 * check must find the same row better-auth will.
 */
export function uuidOf(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const hex = value.trim().replace(/^\{(.*)\}$/, '$1').replaceAll('-', '').toLowerCase();
  if (!/^[0-9a-f]{32}$/.test(hex)) return undefined;
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * The workspace a better-auth organization request names, by id, slug or invitation (accept,
 * reject and read an invitation name only the invitation). A request naming none falls back to the
 * session's active workspace (see `activeWorkspaceRef`).
 */
function workspaceRefOf(ctx: { body?: unknown; query?: unknown }): WorkspaceRef {
  const pick = (key: string) => field(ctx.body, key) ?? field(ctx.query, key);
  const slug = pick('organizationSlug');
  return {
    id: uuidOf(pick('organizationId')),
    slug: typeof slug === 'string' && slug.length > 0 ? slug : undefined,
    invitationId: uuidOf(field(ctx.body, 'invitationId') ?? field(ctx.query, 'id')),
  };
}

/**
 * Request hooks on better-auth's routes (it takes one `before` and one `after`):
 *
 * - every `/organization/*` route naming a workspace marked deleted is refused as not found, so no
 *   one invites to, joins, renames or switches to a workspace during its retention period;
 * - `POST /organization/leave` deletes the member row without the organization hooks, so these give
 *   it what removing a member does: before, the member's rows elsewhere are let go (unless
 *   better-auth is about to refuse, for the workspace's only owner); after a successful leave, the
 *   audit row, the stream close and the member-removed event (agents revoked).
 */
/**
 * better-auth runs a request naming no workspace on the session's active one. Deleting clears it,
 * but a `set-active` racing the delete can write it back after: it is checked at each use.
 */
async function activeWorkspaceRef(ctx: Parameters<typeof getSessionFromCtx>[0]): Promise<WorkspaceRef> {
  const session = await getSessionFromCtx(ctx).catch(() => null);
  return { id: uuidOf(session?.session.activeOrganizationId) };
}

export function createOrganizationRequestHooks(deps: OrganizationHookDeps) {
  return {
    before: createAuthMiddleware(async (ctx) => {
      if (!ctx.path.startsWith('/organization/') || UNSCOPED_PATHS.has(ctx.path)) return;
      const named = workspaceRefOf(ctx);
      const ref = named.id || named.slug || named.invitationId ? named : await activeWorkspaceRef(ctx);
      if (await deps.tables.isDeleted(ref)) {
        throw new APIError('NOT_FOUND', { message: 'Workspace not found', code: 'NOT_FOUND' });
      }
      if (ctx.path !== LEAVE_PATH) return;
      const userId = currentRequestContext()?.userId;
      const workspaceId = WorkspaceId.safeParse(uuidOf(field(ctx.body, 'organizationId')));
      // better-auth answers these itself (no session, bad body).
      if (!userId || !workspaceId.success) return;
      const membership = await deps.tables.membership(userId, workspaceId.data);
      if (!membership) return;
      if (isOwner(membership.role) && (await deps.tables.members(workspaceId.data)).filter((m) => isOwner(m.role)).length <= 1) return;
      await memberLeaving(deps, { workspaceId: workspaceId.data, memberId: membership.memberId, userId });
    }),
    after: createAuthMiddleware(async (ctx) => {
      if (ctx.path !== LEAVE_PATH) return;
      const left = leftMember(ctx.context.returned);
      if (!left) return;
      await memberRemoved(deps, left, left.userId, { type: 'user', id: left.userId });
    }),
  };
}
