import { InvitationPage, MemberId, MemberPage } from '@gomfeed/contracts';
import { z } from 'zod';

import type { HubPageQuery } from '@/lib/data-table-hub-query';

import type { HubFetcher } from './fetcher';
import { hub, wsHub } from './request';
import { queryString } from './search-params';

// better-auth's member rows; only what the app shows is read, the other fields are let through.
const MemberRow = z.looseObject({
  id: MemberId,
  userId: z.string(),
  role: z.string(),
  /** When they joined; better-auth sends it as an ISO string. */
  createdAt: z.string().optional(),
  user: z.looseObject({ name: z.string().nullish(), email: z.string() }),
});
export type MemberRow = z.infer<typeof MemberRow>;

const MemberRows = z.looseObject({ members: z.array(MemberRow) });
export type MemberRows = z.infer<typeof MemberRows>;

/** Members are a workspace's better-auth organization; the hub caps a page at 200. */
export const MEMBERS_LIMIT = 200;

/** `GET /api/auth/organization/list-members`: the members of `ws` with their user's name and email. */
export const listMembers = (fetcher: HubFetcher, ws: string, signal?: AbortSignal) =>
  hub(fetcher).get(`/auth/organization/list-members${queryString({ organizationId: ws, limit: MEMBERS_LIMIT })}`, MemberRows, signal);

// better-auth's invitation rows of a workspace, every status; the screen keeps the pending ones.
const InvitationRow = z.looseObject({
  id: z.string(),
  email: z.string(),
  role: z.string(),
  status: z.string(),
  expiresAt: z.string(),
});
export type InvitationRow = z.infer<typeof InvitationRow>;

export const InvitationRows = z.array(InvitationRow);

/** `GET /api/auth/organization/list-invitations`: the invitations of `ws` (`invitation:create` to see them in the app). */
export const listInvitations = (fetcher: HubFetcher, ws: string, signal?: AbortSignal) =>
  hub(fetcher).get(`/auth/organization/list-invitations${queryString({ organizationId: ws })}`, InvitationRows, signal);

// The tables of the members screen read the hub's own paged lists; changes stay on better-auth.

/** `GET /api/w/:ws/members`: one page of the members with the count after filters. */
export const listMemberPage = (fetcher: HubFetcher, ws: string, query: HubPageQuery, signal?: AbortSignal) =>
  wsHub(fetcher, ws).get(`/members${queryString(query)}`, MemberPage, signal);

/** `GET /api/w/:ws/invitations` (`invitation:create`): one page of the pending invitations. */
export const listInvitationPage = (fetcher: HubFetcher, ws: string, query: HubPageQuery, signal?: AbortSignal) =>
  wsHub(fetcher, ws).get(`/invitations${queryString(query)}`, InvitationPage, signal);
