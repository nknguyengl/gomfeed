import { LinkCode, type MemberLinkChannel, MemberLinkList } from '@gomfeed/contracts';

import type { HubFetcher } from './fetcher';
import { NoContent, wsHub } from './request';
import { seg } from './search-params';

/** `GET /api/w/:ws/me/links`: the calling member's own chat links and which bots the workspace has. */
export const listMemberLinks = (fetcher: HubFetcher, ws: string, signal?: AbortSignal) =>
  wsHub(fetcher, ws).get('/me/links', MemberLinkList, signal);

/** `POST /api/w/:ws/me/links/codes` (`draft:approve`): a ten-minute code that replaces the previous one. */
export const createLinkCode = (fetcher: HubFetcher, ws: string, channel: MemberLinkChannel) =>
  wsHub(fetcher, ws).post('/me/links/codes', LinkCode, { channel });

/** `DELETE /api/w/:ws/me/links/:channel`: removing a missing link is a no-op. */
export const removeMemberLink = (fetcher: HubFetcher, ws: string, channel: MemberLinkChannel) =>
  wsHub(fetcher, ws).del(`/me/links/${seg(channel)}`, NoContent);
