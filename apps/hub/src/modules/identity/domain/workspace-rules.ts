import { WORKSPACE_ROLES, type WorkspaceRole } from '@gomfeed/contracts';

// Role names, time zone and workspace name rules are shared with the SPA through contracts.
export {
  DEFAULT_TIMEZONE,
  INVITABLE_ROLES,
  InvitableRole,
  Timezone,
  WORKSPACE_ROLES,
  WorkspaceName,
  WorkspaceRole,
} from '@gomfeed/contracts';

/** better-auth may store several roles comma-separated; unknown names are ignored. */
export function parseRoles(stored: string): WorkspaceRole[] {
  return stored
    .split(',')
    .map((r) => r.trim())
    .filter((r): r is WorkspaceRole => (WORKSPACE_ROLES as readonly string[]).includes(r));
}

const DAY_MS = 24 * 60 * 60 * 1000;

export type CapacityCheck = { ok: true } | { ok: false; reason: string };

/** Invitations a workspace may create in any 24 hours, cancelled and revoked ones included. */
export const INVITATIONS_PER_DAY = 10;

/** The 24-hour window the daily invitation count looks back over. */
export const INVITATION_WINDOW_MS = DAY_MS;

/**
 * Whether the workspace may create one more invitation now. Every invitation created in the last 24
 * hours counts, whatever became of it, so cancelling and inviting again cannot get around the limit.
 */
export function canCreateInvitationToday(input: { createdInWindow: number }): CapacityCheck {
  if (input.createdInWindow < INVITATIONS_PER_DAY) return { ok: true };
  return { ok: false, reason: `A workspace may create ${INVITATIONS_PER_DAY} invitations a day; try again later` };
}

/** URL slug for a new workspace: lowercase name plus a random suffix to keep it unique. */
export function workspaceSlug(name: string, suffix: string): string {
  const base = name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/đ/gi, 'd')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return `${base || 'workspace'}-${suffix}`;
}
