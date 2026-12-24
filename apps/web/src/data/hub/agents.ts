import { AgentList, AgentPage, CliAuthorizationCreated, type CreateCliAuthorizationInput, type CreateEnrollmentInput, EnrollmentCreated } from '@gomfeed/contracts';

import type { HubPageQuery } from '@/lib/data-table-hub-query';

import type { HubFetcher } from './fetcher';
import { NoContent, wsHub } from './request';
import { queryString, seg } from './search-params';

/** `GET /api/w/:ws/agents` */
export const listAgents = (fetcher: HubFetcher, ws: string, signal?: AbortSignal) => wsHub(fetcher, ws).get('/agents', AgentList, signal);

/** `GET /api/w/:ws/agents?page=…` */
export const listAgentPage = (fetcher: HubFetcher, ws: string, query: HubPageQuery, signal?: AbortSignal) =>
  wsHub(fetcher, ws).get(`/agents${queryString(query)}`, AgentPage, signal);

/**
 * `POST /api/w/:ws/agents/enrollments`: a one-time token for one machine, owned by `ownerUserId`
 * (the caller when absent). The hub keeps only its hash, so this answer is the only copy.
 */
export const createEnrollment = (fetcher: HubFetcher, ws: string, input: CreateEnrollmentInput) =>
  wsHub(fetcher, ws).post('/agents/enrollments', EnrollmentCreated, input);

/**
 * `POST /api/w/:ws/agents/cli-authorizations`: the member approves `gomfeed login` on a machine. The
 * code goes only to the CLI's loopback; it works once, with the CLI's PKCE verifier.
 */
export const createCliAuthorization = (fetcher: HubFetcher, ws: string, input: CreateCliAuthorizationInput) =>
  wsHub(fetcher, ws).post('/agents/cli-authorizations', CliAuthorizationCreated, input);

/** `POST /api/w/:ws/agents/:id/revoke`: cancels its pending jobs and unassigns its accounts; cannot be undone. */
export const revokeAgent = (fetcher: HubFetcher, ws: string, agentId: string) => wsHub(fetcher, ws).post(`/agents/${seg(agentId)}/revoke`, NoContent);

/** `DELETE /api/w/:ws/agents/:id`: removes a revoked agent with its job history; 409 `CONFLICT` while it is not revoked. */
export const deleteAgent = (fetcher: HubFetcher, ws: string, agentId: string) => wsHub(fetcher, ws).del(`/agents/${seg(agentId)}`, NoContent);

/** `POST /api/w/:ws/agents/:id/end-rest`: a resting agent works again at once; 409 `CONFLICT` when it is not resting. */
export const endAgentRest = (fetcher: HubFetcher, ws: string, agentId: string) => wsHub(fetcher, ws).post(`/agents/${seg(agentId)}/end-rest`, NoContent);

/** `POST /api/w/:ws/agents/:id/rotate`: the agent switches to a new secret on its next poll. */
export const rotateAgent = (fetcher: HubFetcher, ws: string, agentId: string) => wsHub(fetcher, ws).post(`/agents/${seg(agentId)}/rotate`, NoContent);
