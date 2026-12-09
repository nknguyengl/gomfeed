import { AuditPage } from '@gomfeed/contracts';

import type { HubPageQuery } from '@/lib/data-table-hub-query';

import type { HubFetcher } from './fetcher';
import { wsHub } from './request';
import { queryString } from './search-params';

/** `GET /api/w/:ws/audit` (`audit:read`): one page of the audit trail with the count after filters. */
export const listAudit = (fetcher: HubFetcher, ws: string, query: HubPageQuery, signal?: AbortSignal) =>
  wsHub(fetcher, ws).get(`/audit${queryString(query)}`, AuditPage, signal);
