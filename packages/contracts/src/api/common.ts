import { z } from 'zod';

/** Workspace roles, as stored in better-auth's `member.role`. */
export const WORKSPACE_ROLES = ['owner', 'admin', 'operator', 'viewer'] as const;
export const WorkspaceRole = z.enum(WORKSPACE_ROLES);
export type WorkspaceRole = z.infer<typeof WorkspaceRole>;

/** Roles an inviter may hand out; ownership is never granted through an invitation link. */
export const INVITABLE_ROLES = ['admin', 'operator', 'viewer'] as const satisfies readonly WorkspaceRole[];
export const InvitableRole = z.enum(INVITABLE_ROLES);
export type InvitableRole = z.infer<typeof InvitableRole>;

export const DEFAULT_TIMEZONE = 'Asia/Ho_Chi_Minh';

/** IANA time zone name accepted by Intl (e.g. `Asia/Ho_Chi_Minh`); rejects offsets and junk. */
export const Timezone = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z]+(?:[/_+-][A-Za-z0-9]+)*$/, 'IANA time zone name')
  .refine((tz) => {
    try {
      new Intl.DateTimeFormat('en', { timeZone: tz });
      return true;
    } catch {
      return false;
    }
  }, 'unknown time zone');

export const WorkspaceName = z.string().trim().min(1).max(100);

/** `resource:action`, e.g. `member:create`; the SPA hides controls with it, the hub re-checks. */
export const Permission = z.string().regex(/^[a-zA-Z]+:[a-z]+$/);
export type Permission = z.infer<typeof Permission>;

export { Timestamp } from '../primitives.ts';

/** Dotted audit verb, e.g. `member.removed`. */
export const AuditAction = z.string().regex(/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/);
