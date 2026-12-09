import {
  type CreateLlmProviderInput,
  LlmProvider,
  LlmProviderList,
  LlmProviderPage,
  LlmRouting,
  type LlmRoutingInput,
  LlmTestResult,
  type UpdateLlmProviderInput,
} from '@gomfeed/contracts';

import type { HubPageQuery } from '@/lib/data-table-hub-query';

import type { HubFetcher } from './fetcher';
import { NoContent, wsHub } from './request';
import { queryString, seg } from './search-params';

// Every call needs `llm:manage`. No answer ever carries an API key, only its last four characters.

/** `GET /api/w/:ws/llm/providers` */
export const listLlmProviders = (fetcher: HubFetcher, ws: string, signal?: AbortSignal) =>
  wsHub(fetcher, ws).get('/llm/providers', LlmProviderList, signal);

/** `GET /api/w/:ws/llm/providers?page=…` */
export const listLlmProviderPage = (fetcher: HubFetcher, ws: string, query: HubPageQuery, signal?: AbortSignal) =>
  wsHub(fetcher, ws).get(`/llm/providers${queryString(query)}`, LlmProviderPage, signal);

/** `POST /api/w/:ws/llm/providers` */
export const createLlmProvider = (fetcher: HubFetcher, ws: string, input: CreateLlmProviderInput) =>
  wsHub(fetcher, ws).post('/llm/providers', LlmProvider, input);

/** `PATCH /api/w/:ws/llm/providers/:id`: `apiKey: null` removes the stored key. */
export const updateLlmProvider = (fetcher: HubFetcher, ws: string, id: string, patch: UpdateLlmProviderInput) =>
  wsHub(fetcher, ws).patch(`/llm/providers/${seg(id)}`, LlmProvider, patch);

/** `DELETE /api/w/:ws/llm/providers/:id`: the tasks routed to it fall back to the hub's default. */
export const deleteLlmProvider = (fetcher: HubFetcher, ws: string, id: string) => wsHub(fetcher, ws).del(`/llm/providers/${seg(id)}`, NoContent);

/** `POST /api/w/:ws/llm/providers/:id/test`: one small completion; a failed call is a 200 with `ok: false`. */
export const testLlmProvider = (fetcher: HubFetcher, ws: string, id: string) =>
  wsHub(fetcher, ws).post(`/llm/providers/${seg(id)}/test`, LlmTestResult);

/** `GET /api/w/:ws/llm/routing` */
export const getLlmRouting = (fetcher: HubFetcher, ws: string, signal?: AbortSignal) => wsHub(fetcher, ws).get('/llm/routing', LlmRouting, signal);

/** `PUT /api/w/:ws/llm/routing` */
export const saveLlmRouting = (fetcher: HubFetcher, ws: string, input: LlmRoutingInput) => wsHub(fetcher, ws).put('/llm/routing', LlmRouting, input);
