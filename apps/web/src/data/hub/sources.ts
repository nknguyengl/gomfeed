import { type CreateSourceInput, RunStarted, SourceId, SourceList, SourcePage, SourceRunList, SystemSourceSummary, type UpdateSourceInput } from '@gomfeed/contracts';
import { z } from 'zod';

import type { HubPageQuery } from '@/lib/data-table-hub-query';

import type { HubFetcher } from './fetcher';
import { NoContent, wsHub } from './request';
import { queryString, seg } from './search-params';

/** `GET /api/w/:ws/sources` */
export const listSources = (fetcher: HubFetcher, ws: string, signal?: AbortSignal) => wsHub(fetcher, ws).get('/sources', SourceList, signal);

/** `GET /api/w/:ws/sources/system-summary`: what the system reads for the workspace's industry, by kind. */
export const getSystemSourceSummary = (fetcher: HubFetcher, ws: string, signal?: AbortSignal) =>
  wsHub(fetcher, ws).get('/sources/system-summary', SystemSourceSummary, signal);

/** `GET /api/w/:ws/sources?page=…` */
export const listSourcePage = (fetcher: HubFetcher, ws: string, query: HubPageQuery, signal?: AbortSignal) =>
  wsHub(fetcher, ws).get(`/sources${queryString(query)}`, SourcePage, signal);

/** `GET /api/w/:ws/sources/:id/runs`, newest first. */
export const listSourceRuns = (fetcher: HubFetcher, ws: string, sourceId: string, signal?: AbortSignal) =>
  wsHub(fetcher, ws).get(`/sources/${seg(sourceId)}/runs`, SourceRunList, signal);

const SourceCreated = z.strictObject({ id: SourceId });

/** `POST /api/w/:ws/sources` → the new source's id; `BAD_INPUT` when the same read already exists. */
export const createSource = (fetcher: HubFetcher, ws: string, input: CreateSourceInput) => wsHub(fetcher, ws).post('/sources', SourceCreated, input);

/** `PATCH /api/w/:ws/sources/:id`: schedule, label, account or on/off. */
export const updateSource = (fetcher: HubFetcher, ws: string, sourceId: string, patch: UpdateSourceInput) =>
  wsHub(fetcher, ws).patch(`/sources/${seg(sourceId)}`, NoContent, patch);

/** `POST /api/w/:ws/sources/:id/run`: runs now, past the schedule but not past the account guard. */
export const runSource = (fetcher: HubFetcher, ws: string, sourceId: string) => wsHub(fetcher, ws).post(`/sources/${seg(sourceId)}/run`, RunStarted);

/** `DELETE /api/w/:ws/sources/:id`; the items it collected stay. */
export const deleteSource = (fetcher: HubFetcher, ws: string, sourceId: string) => wsHub(fetcher, ws).del(`/sources/${seg(sourceId)}`, NoContent);
