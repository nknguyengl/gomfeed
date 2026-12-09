import {
  type AddIndustrySourceBody,
  type ConfirmedBody,
  RetiredIndustry,
  type RetireIndustryBody,
  type ReviewIndustryBody,
  type SetIndustryPriorityBody,
  type SetIndustrySourceBody,
  SyncedIndustrySources,
  SystemIndustry,
  SystemIndustryDetail,
  SystemIndustryPage,
  SystemIndustrySource,
  SystemIndustrySourcePage,
  type UpdateIndustryBody,
  UpdatedIndustry,
} from '@gomfeed/contracts';

import type { HubPageQuery } from '@/lib/data-table-hub-query';

import type { HubFetcher } from '../fetcher';
import { hub } from '../request';
import { queryString, seg } from '../search-params';

/** `GET /api/system/industries`: one page of the industry catalog. */
export const listSystemIndustries = (fetcher: HubFetcher, query: HubPageQuery, signal?: AbortSignal) =>
  hub(fetcher).get(`/system/industries${queryString(query)}`, SystemIndustryPage, signal);

/** `GET /api/system/industries/:id`: one industry with the profile workspaces on it send to the model. */
export const getSystemIndustry = (fetcher: HubFetcher, id: string, signal?: AbortSignal) =>
  hub(fetcher).get(`/system/industries/${seg(id)}`, SystemIndustryDetail, signal);

/** `GET /api/system/industries/:id/sources`: one page of the industry's catalog of sources. */
export const listSystemIndustrySources = (fetcher: HubFetcher, id: string, query: HubPageQuery, signal?: AbortSignal) =>
  hub(fetcher).get(`/system/industries/${seg(id)}/sources${queryString(query)}`, SystemIndustrySourcePage, signal);

/** `POST /api/system/industries/:id/review`: approves or rejects a pending industry. */
export const reviewSystemIndustry = (fetcher: HubFetcher, id: string, body: ReviewIndustryBody) =>
  hub(fetcher).post(`/system/industries/${seg(id)}/review`, SystemIndustry, body);

/** `PATCH /api/system/industries/:id`: the whole profile; the answer names the fields that changed. */
export const updateSystemIndustry = (fetcher: HubFetcher, id: string, body: UpdateIndustryBody) =>
  hub(fetcher).patch(`/system/industries/${seg(id)}`, UpdatedIndustry, body);

/** `PATCH /api/system/industries/:id/priority`: keeps an approved industry warm before any workspace picks it, or stops. */
export const setSystemIndustryPriority = (fetcher: HubFetcher, id: string, body: SetIndustryPriorityBody) =>
  hub(fetcher).patch(`/system/industries/${seg(id)}/priority`, UpdatedIndustry, body);

/** `POST /api/system/industries/:id/retire`, moving its workspaces to `moveTo` when given. */
export const retireSystemIndustry = (fetcher: HubFetcher, id: string, body: RetireIndustryBody) =>
  hub(fetcher).post(`/system/industries/${seg(id)}/retire`, RetiredIndustry, body);

/** `POST /api/system/industries/:id/sources`. */
export const addSystemIndustrySource = (fetcher: HubFetcher, id: string, body: AddIndustrySourceBody) =>
  hub(fetcher).post(`/system/industries/${seg(id)}/sources`, SystemIndustrySource, body);

/** `POST /api/system/industries/:id/sources/sync`: counts the workspaces the catalog serves; writes nothing to them. */
export const syncSystemIndustrySources = (fetcher: HubFetcher, id: string, body: ConfirmedBody) =>
  hub(fetcher).post(`/system/industries/${seg(id)}/sources/sync`, SyncedIndustrySources, body);

/** `PATCH /api/system/industry-sources/:id`: turns a catalog source on or off. */
export const setSystemIndustrySource = (fetcher: HubFetcher, id: string, body: SetIndustrySourceBody) =>
  hub(fetcher).patch(`/system/industry-sources/${seg(id)}`, SystemIndustrySource, body);

/** `POST /api/system/industry-sources/:id/remove`: a POST, since `DELETE` carries no body for the reason. */
export const removeSystemIndustrySource = (fetcher: HubFetcher, id: string, body: ConfirmedBody) =>
  hub(fetcher).post(`/system/industry-sources/${seg(id)}/remove`, SystemIndustrySource, body);
