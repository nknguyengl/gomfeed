import { PostAccountList } from '@gomfeed/contracts';

import type { HubFetcher } from './fetcher';
import { wsHub } from './request';

/** `GET /api/w/:ws/post-accounts`: the accounts the member may post with, and why (own, grant, admin). */
export const listPostAccounts = (fetcher: HubFetcher, ws: string, signal?: AbortSignal) => wsHub(fetcher, ws).get('/post-accounts', PostAccountList, signal);
