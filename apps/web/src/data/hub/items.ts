import { ItemActivity, ItemMatchCount, ItemPage, ItemVersionList } from '@gomfeed/contracts';

import type { HubPageQuery } from '@/lib/data-table-hub-query';

import type { HubFetcher } from './fetcher';
import { wsHub } from './request';
import { queryString, seg } from './search-params';

/** `GET /api/w/:ws/items`: one page of collected posts with the count after filters. */
export const listItems = (fetcher: HubFetcher, ws: string, query: HubPageQuery, signal?: AbortSignal) =>
  wsHub(fetcher, ws).get(`/items${queryString(query)}`, ItemPage, signal);

/** `GET /api/w/:ws/items/matches`: how many posts may be clients of the workspace's current industry. */
export const getItemMatchCount = (fetcher: HubFetcher, ws: string, signal?: AbortSignal) =>
  wsHub(fetcher, ws).get('/items/matches', ItemMatchCount, signal);

/** `GET /api/w/:ws/items/:id/versions`: the earlier texts of an edited item, newest first. */
export const listItemVersions = (fetcher: HubFetcher, ws: string, itemId: string, signal?: AbortSignal) =>
  wsHub(fetcher, ws).get(`/items/${seg(itemId)}/versions`, ItemVersionList, signal);

/** `GET /api/w/:ws/items/activity`: posts first read in each of the 24 hours after `since`, per channel. */
export const getItemActivity = (fetcher: HubFetcher, ws: string, since: string, signal?: AbortSignal) =>
  wsHub(fetcher, ws).get(`/items/activity${queryString({ since })}`, ItemActivity, signal);
