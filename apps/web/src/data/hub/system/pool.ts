import { PoolFeedPage } from '@gomfeed/contracts';

import type { HubPageQuery } from '@/lib/data-table-hub-query';

import type { HubFetcher } from '../fetcher';
import { hub } from '../request';
import { queryString } from '../search-params';

/** `GET /api/system/pool-feeds`: one page of the industry pool's feeds with their read state. */
export const listPoolFeeds = (fetcher: HubFetcher, query: HubPageQuery, signal?: AbortSignal) =>
  hub(fetcher).get(`/system/pool-feeds${queryString(query)}`, PoolFeedPage, signal);
