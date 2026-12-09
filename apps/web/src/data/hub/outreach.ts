import {
  OutreachBudget,
  OutreachBudgetList,
  OutreachBudgetPage,
  OutreachPage,
  OutreachPost,
  type ResolveUnknownInput,
  UnknownPostList,
  type WriteLimitsInput,
} from '@gomfeed/contracts';
import { z } from 'zod';

import type { HubPageQuery } from '@/lib/data-table-hub-query';

import type { HubFetcher } from './fetcher';
import { wsHub } from './request';
import { queryString, seg } from './search-params';

// The 202 of "check again" carries nothing the page needs.
const Accepted = z.unknown();

/** `GET /api/w/:ws/outreach`: one page of posting attempts with the count after filters. */
export const listOutreachPosts = (fetcher: HubFetcher, ws: string, query: HubPageQuery, signal?: AbortSignal) =>
  wsHub(fetcher, ws).get(`/outreach${queryString(query)}`, OutreachPage, signal);

/** `GET /api/w/:ws/outreach/budgets`: each account's write budget now, and the month against the plan. */
export const listOutreachBudgets = (fetcher: HubFetcher, ws: string, signal?: AbortSignal) =>
  wsHub(fetcher, ws).get('/outreach/budgets', OutreachBudgetList, signal);

/** `GET /api/w/:ws/outreach/budgets?page=…`: one page of the budgets beside the month's use. */
export const listOutreachBudgetPage = (fetcher: HubFetcher, ws: string, query: HubPageQuery, signal?: AbortSignal) =>
  wsHub(fetcher, ws).get(`/outreach/budgets${queryString(query)}`, OutreachBudgetPage, signal);

/** `PUT /api/w/:ws/outreach/budgets/:accountId`: `limits: null` restores the platform defaults. */
export const updateOutreachBudget = (fetcher: HubFetcher, ws: string, accountId: string, input: WriteLimitsInput) =>
  wsHub(fetcher, ws).put(`/outreach/budgets/${seg(accountId)}`, OutreachBudget, input);

/** `GET /api/w/:ws/outreach/unknown`: writes the agent may or may not have posted, oldest first. */
export const listUnknownPosts = (fetcher: HubFetcher, ws: string, signal?: AbortSignal) =>
  wsHub(fetcher, ws).get('/outreach/unknown', UnknownPostList, signal);

/** `POST /api/w/:ws/outreach/unknown/:jobId/resolve`; `CONFLICT` when the write moved on meanwhile. */
export const resolveUnknownPost = (fetcher: HubFetcher, ws: string, jobId: string, input: ResolveUnknownInput) =>
  wsHub(fetcher, ws).post(`/outreach/unknown/${seg(jobId)}/resolve`, OutreachPost, input);

/** `POST /api/w/:ws/outreach/unknown/:jobId/verify`: queues another check of the page. */
export const verifyUnknownPost = (fetcher: HubFetcher, ws: string, jobId: string) =>
  wsHub(fetcher, ws).post(`/outreach/unknown/${seg(jobId)}/verify`, Accepted);

/** Where an uploaded screenshot is served: same origin through `/api`, so the session cookie goes along. */
export const artifactUrl = (ws: string, artifactId: string) => `/api/w/${seg(ws)}/artifacts/${seg(artifactId)}`;
