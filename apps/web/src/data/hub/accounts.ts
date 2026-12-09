import {
  type BulkAssignInput,
  BulkAssignResult,
  type CreateSocialAccountInput,
  JobCreated,
  SocialAccountId,
  SocialAccountList,
  SocialAccountPage,
  type TestReadInput,
  type UpdateSocialAccountInput,
} from '@gomfeed/contracts';
import { z } from 'zod';

import type { HubPageQuery } from '@/lib/data-table-hub-query';

import type { HubFetcher } from './fetcher';
import { NoContent, wsHub } from './request';
import { queryString, seg } from './search-params';

const AccountCreated = z.strictObject({ id: SocialAccountId });

/** `GET /api/w/:ws/accounts` */
export const listAccounts = (fetcher: HubFetcher, ws: string, signal?: AbortSignal) =>
  wsHub(fetcher, ws).get('/accounts', SocialAccountList, signal);

/** `GET /api/w/:ws/accounts?page=…` */
export const listAccountPage = (fetcher: HubFetcher, ws: string, query: HubPageQuery, signal?: AbortSignal) =>
  wsHub(fetcher, ws).get(`/accounts${queryString(query)}`, SocialAccountPage, signal);

/** `POST /api/w/:ws/accounts`. */
export const createAccount = (fetcher: HubFetcher, ws: string, input: CreateSocialAccountInput) =>
  wsHub(fetcher, ws).post('/accounts', AccountCreated, input);

/** `PATCH /api/w/:ws/accounts/:id`: `assignment: null` unassigns; queued jobs follow the account. */
export const updateAccount = (fetcher: HubFetcher, ws: string, id: string, patch: UpdateSocialAccountInput) =>
  wsHub(fetcher, ws).patch(`/accounts/${seg(id)}`, NoContent, patch);

/** `DELETE /api/w/:ws/accounts/:id`: its open jobs are cancelled. */
export const deleteAccount = (fetcher: HubFetcher, ws: string, id: string) => wsHub(fetcher, ws).del(`/accounts/${seg(id)}`, NoContent);

/** `POST /api/w/:ws/accounts/:id/unlock`: lifts a checkpoint lock before it runs out. */
export const unlockAccount = (fetcher: HubFetcher, ws: string, id: string) => wsHub(fetcher, ws).post(`/accounts/${seg(id)}/unlock`, NoContent);

/** `PUT` (allow) or `DELETE` (deny) `/api/w/:ws/accounts/:id/grants/:memberId`: who may post with the account. */
export function setAccountGrant(fetcher: HubFetcher, ws: string, id: string, memberId: string, granted: boolean) {
  const path = `/accounts/${seg(id)}/grants/${seg(memberId)}`;
  return granted ? wsHub(fetcher, ws).put(path, NoContent) : wsHub(fetcher, ws).del(path, NoContent);
}

/** `POST /api/w/:ws/accounts/:id/test-read`: queues one feed read on the account's profile. */
export const testReadAccount = (fetcher: HubFetcher, ws: string, id: string, input: TestReadInput) =>
  wsHub(fetcher, ws).post(`/accounts/${seg(id)}/test-read`, JobCreated, input);

/** `POST /api/w/:ws/accounts/assignments`: each account onto a free profile of the agent; the rest come back as skipped. */
export const bulkAssignAccounts = (fetcher: HubFetcher, ws: string, input: BulkAssignInput) =>
  wsHub(fetcher, ws).post('/accounts/assignments', BulkAssignResult, input);
