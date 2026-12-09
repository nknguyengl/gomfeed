import { Me, type MemberId } from '@gomfeed/contracts';

import type { HubFetcher } from './fetcher';
import { listMembers } from './members';
import { hub } from './request';

/** `GET /api/me`: the signed-in user, their workspaces with the permissions of each, the one `/` opens. */
export const getMe = (fetcher: HubFetcher, signal?: AbortSignal) => hub(fetcher).get('/me', Me, signal);

/**
 * The member row of `userId` in `ws`: leads name their holder by member id, not user id. Null when
 * the list does not hold the user (it changed between the two reads).
 */
export async function getMyMemberId(fetcher: HubFetcher, ws: string, userId: string, signal?: AbortSignal): Promise<MemberId | null> {
  const { members } = await listMembers(fetcher, ws, signal);
  return members.find((m) => m.userId === userId)?.id ?? null;
}
