import { type ConfirmedBody, RestoredWorkspace, SystemWorkspaceDetail, SystemWorkspacePage } from '@gomfeed/contracts';

import type { HubPageQuery } from '@/lib/data-table-hub-query';

import type { HubFetcher } from '../fetcher';
import { hub } from '../request';
import { queryString, seg } from '../search-params';

/** `GET /api/system/workspaces`: one page of every workspace, deleted ones included. */
export const listSystemWorkspaces = (fetcher: HubFetcher, query: HubPageQuery, signal?: AbortSignal) =>
  hub(fetcher).get(`/system/workspaces${queryString(query)}`, SystemWorkspacePage, signal);

/** `GET /api/system/workspaces/:id`: one workspace with its usage and owners. Each read is audited. */
export const getSystemWorkspace = (fetcher: HubFetcher, id: string, signal?: AbortSignal) =>
  hub(fetcher).get(`/system/workspaces/${seg(id)}`, SystemWorkspaceDetail, signal);

/** `POST /api/system/workspaces/:id/restore`: a deleted workspace, back before its purge. */
export const restoreSystemWorkspace = (fetcher: HubFetcher, id: string, body: ConfirmedBody) =>
  hub(fetcher).post(`/system/workspaces/${seg(id)}/restore`, RestoredWorkspace, body);
