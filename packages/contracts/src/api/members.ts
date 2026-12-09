import { z } from 'zod';
import { InvitationId, MemberId, UserId } from '../ids.ts';
import { Timestamp, WorkspaceRole } from './common.ts';
import { csvOf, pageOf, pageQuery, SearchText } from './paging.ts';

export const Member = z.strictObject({
  id: MemberId,
  userId: UserId,
  name: z.string(),
  email: z.string(),
  /** As better-auth stores it: one role, or several comma-separated (`admin,operator`). */
  role: z.string(),
  createdAt: Timestamp,
});
export type Member = z.infer<typeof Member>;

export const MEMBER_SORT_FIELDS = ['createdAt', 'name'] as const;

/**
 * `GET /api/w/:ws/members` (`workspace:read`), always paged, oldest member first by default.
 * `role` keeps members holding any of the roles; `q` matches name and email, ignoring case and
 * Vietnamese diacritics, every word. Changes (invite, role, removal) stay on better-auth.
 */
export const MemberQuery = pageQuery(MEMBER_SORT_FIELDS, { field: 'createdAt', dir: 'asc' }).extend({
  role: csvOf(WorkspaceRole).optional(),
  q: SearchText.optional(),
});
export type MemberQuery = z.infer<typeof MemberQuery>;

export const MemberPage = pageOf(Member);
export type MemberPage = z.infer<typeof MemberPage>;

/** A pending invitation not expired yet; its id is the invite link's token. */
export const Invitation = z.strictObject({
  id: InvitationId,
  email: z.string(),
  role: z.string().nullable(),
  expiresAt: Timestamp,
});
export type Invitation = z.infer<typeof Invitation>;

export const INVITATION_SORT_FIELDS = ['expiresAt'] as const;

/**
 * `GET /api/w/:ws/invitations` (`invitation:create`, the members who may invite), always paged,
 * soonest to expire first by default.
 */
export const InvitationQuery = pageQuery(INVITATION_SORT_FIELDS, { field: 'expiresAt', dir: 'asc' }).extend({
  role: csvOf(WorkspaceRole).optional(),
});
export type InvitationQuery = z.infer<typeof InvitationQuery>;

export const InvitationPage = pageOf(Invitation);
export type InvitationPage = z.infer<typeof InvitationPage>;
