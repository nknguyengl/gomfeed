import { type MarkRepliesSeen, MarkRepliesSeenResult, ReplyPage, UnseenReplies } from '@gomfeed/contracts';

import type { HubFetcher } from './fetcher';
import { wsHub } from './request';
import { queryString } from './search-params';

/** How many replies one page holds. */
export const REPLIES_PAGE_SIZE = 50;

/** `GET /api/w/:ws/replies`: newest first, one cursor page; `unseen` keeps the replies nobody marked seen. */
export const listReplies = (fetcher: HubFetcher, ws: string, unseen: boolean, cursor: string | null, signal?: AbortSignal) =>
  wsHub(fetcher, ws).get(`/replies${queryString({ limit: REPLIES_PAGE_SIZE, unseen: unseen || undefined, cursor: cursor ?? undefined })}`, ReplyPage, signal);

/** `POST /api/w/:ws/replies/seen`: the listed replies, or every reply first seen up to `upTo`. */
export const markRepliesSeen = (fetcher: HubFetcher, ws: string, input: MarkRepliesSeen) =>
  wsHub(fetcher, ws).post('/replies/seen', MarkRepliesSeenResult, input);

/** `GET /api/w/:ws/replies/unseen-count`: replies nobody marked seen, capped by the hub. */
export const getUnseenReplies = (fetcher: HubFetcher, ws: string, signal?: AbortSignal) =>
  wsHub(fetcher, ws).get('/replies/unseen-count', UnseenReplies, signal);
