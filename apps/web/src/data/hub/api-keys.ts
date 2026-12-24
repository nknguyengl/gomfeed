import { ApiKeyList, CreatedApiKey, type CreateApiKeyInput } from '@gomfeed/contracts';

import type { HubFetcher } from './fetcher';
import { NoContent, wsHub } from './request';

/** `GET /api/w/:ws/api-keys`: the member's own keys, and everyone's for `apiKey:manage`. */
export const listApiKeys = (fetcher: HubFetcher, ws: string, signal?: AbortSignal) => wsHub(fetcher, ws).get('/api-keys', ApiKeyList, signal);

/** `POST /api/w/:ws/api-keys`: the answer is the only time the whole key exists outside the member's hands. */
export const createApiKey = (fetcher: HubFetcher, ws: string, input: CreateApiKeyInput) => wsHub(fetcher, ws).post('/api-keys', CreatedApiKey, input);

/** `DELETE /api/w/:ws/api-keys/:id`: the key stops working at once. */
export const revokeApiKey = (fetcher: HubFetcher, ws: string, id: string) => wsHub(fetcher, ws).del(`/api-keys/${id}`, NoContent);
