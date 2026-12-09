import { GroupSearchRequested, GroupSearchStarted, type RequestGroupSearchBody, SystemGroupCandidatePage, SystemGroupSearchList } from '@gomfeed/contracts';

import type { HubPageQuery } from '@/lib/data-table-hub-query';

import type { HubFetcher } from '../fetcher';
import { hub } from '../request';
import { queryString } from '../search-params';

/** `GET /api/system/group-discovery`: one page of the Facebook groups the finder found, with their latest score per industry. */
export const listGroupCandidates = (fetcher: HubFetcher, query: HubPageQuery, signal?: AbortSignal) =>
  hub(fetcher).get(`/system/group-discovery${queryString(query)}`, SystemGroupCandidatePage, signal);

/** `GET /api/system/group-discovery/searches`: the finder's web searches of the last days, of one industry when given. */
export const listGroupSearches = (fetcher: HubFetcher, industryId: string | undefined, signal?: AbortSignal) =>
  hub(fetcher).get(`/system/group-discovery/searches${queryString({ industryId })}`, SystemGroupSearchList, signal);

/** `POST /api/system/group-discovery/requests`: the finder searches the industry's groups on its next run. */
export const requestGroupSearch = (fetcher: HubFetcher, body: RequestGroupSearchBody) =>
  hub(fetcher).post('/system/group-discovery/requests', GroupSearchRequested, body);

/** `POST /api/system/group-discovery/runs`: the finder searches the industry's groups now, outside its weekly budget. */
export const runGroupSearch = (fetcher: HubFetcher, body: RequestGroupSearchBody) =>
  hub(fetcher).post('/system/group-discovery/runs', GroupSearchStarted, body);
