import { SystemAuditPage } from '@gomfeed/contracts';

import type { HubPageQuery } from '@/lib/data-table-hub-query';

import type { HubFetcher } from '../fetcher';
import { hub } from '../request';
import { queryString } from '../search-params';

/** `GET /api/system/audit`: one page of the audit trail across workspaces. */
export const listSystemAudit = (fetcher: HubFetcher, query: HubPageQuery, signal?: AbortSignal) =>
  hub(fetcher).get(`/system/audit${queryString(query)}`, SystemAuditPage, signal);
