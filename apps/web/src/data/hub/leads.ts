import { type DecideInput, type DraftEditInput, Lead, LeadCounts, LeadDetail, LeadPage, type LeadQuery } from '@gomfeed/contracts';

import type { HubFetcher } from './fetcher';
import { wsHub } from './request';
import { queryString, seg } from './search-params';

/** `GET /api/w/:ws/leads`, best score first, one cursor page. */
export const listLeads = (fetcher: HubFetcher, ws: string, query: LeadQuery, signal?: AbortSignal) =>
  wsHub(fetcher, ws).get(`/leads${queryString(query)}`, LeadPage, signal);

/** `GET /api/w/:ws/leads/counts`: every lead, and those with a reply posted. */
export const getLeadCounts = (fetcher: HubFetcher, ws: string, signal?: AbortSignal) => wsHub(fetcher, ws).get('/leads/counts', LeadCounts, signal);

/** `GET /api/w/:ws/leads/:id`; an unknown id fails with `NOT_FOUND`. */
export const getLead = (fetcher: HubFetcher, ws: string, leadId: string, signal?: AbortSignal) =>
  wsHub(fetcher, ws).get(`/leads/${seg(leadId)}`, LeadDetail, signal);

/**
 * `POST /api/w/:ws/leads/:id/claim` or `/release` against the version the member saw; `CONFLICT`
 * when the lead moved on or someone else took it first.
 */
export const claimLead = (fetcher: HubFetcher, ws: string, lead: Pick<Lead, 'id' | 'version'>, action: 'claim' | 'release') =>
  wsHub(fetcher, ws).post(`/leads/${seg(lead.id)}/${action}`, Lead, { version: lead.version });

/** `PATCH /api/w/:ws/leads/:id/draft`; `CONFLICT` when `version` is no longer the lead's. */
export const editDraft = (fetcher: HubFetcher, ws: string, leadId: string, input: DraftEditInput) =>
  wsHub(fetcher, ws).patch(`/leads/${seg(leadId)}/draft`, Lead, input);

/** `POST /api/w/:ws/leads/:id/decide`: approve with an account (and the edited text), skip, or mark posted by hand. */
export const decideLead = (fetcher: HubFetcher, ws: string, leadId: string, input: DecideInput) =>
  wsHub(fetcher, ws).post(`/leads/${seg(leadId)}/decide`, Lead, input);
