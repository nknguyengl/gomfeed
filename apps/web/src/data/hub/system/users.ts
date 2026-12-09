import { SystemUserPage } from '@gomfeed/contracts';

import type { HubPageQuery } from '@/lib/data-table-hub-query';

import type { HubFetcher } from '../fetcher';
import { hub } from '../request';
import { queryString } from '../search-params';

/** `GET /api/system/users`: one page of every account. Each read is audited. */
export const listSystemUsers = (fetcher: HubFetcher, query: HubPageQuery, signal?: AbortSignal) =>
  hub(fetcher).get(`/system/users${queryString(query)}`, SystemUserPage, signal);

