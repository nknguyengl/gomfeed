import { AgentJobList } from '@gomfeed/contracts';

import type { HubPageQuery } from '@/lib/data-table-hub-query';

import type { HubFetcher } from './fetcher';
import { wsHub } from './request';
import { queryString } from './search-params';

/** `GET /api/w/:ws/agent-jobs`: one page of the whole job history with the count after filters. */
export const listAgentJobs = (fetcher: HubFetcher, ws: string, query: HubPageQuery, signal?: AbortSignal) =>
  wsHub(fetcher, ws).get(`/agent-jobs${queryString(query)}`, AgentJobList, signal);
