import { type Channel, type LeadQuery, type LeadStatus, MemberId } from '@gomfeed/contracts';

import type { HubPageQuery } from '@/lib/data-table-hub-query';
import { SINCE_PRESETS, type SincePreset, sinceCutoff } from '@/lib/search-params';

export const LEADS_PAGE_SIZE = 50;

/** Whose leads: mine, the shared pool, or one member's by member id. */
export type AssigneeFilter = 'me' | 'none' | (string & {});

/** The filters of the Leads screen as the URL holds them; the hub applies each one. */
export interface LeadsSearch {
  status: LeadStatus | null;
  assignee: AssigneeFilter | null;
  /** The lowest score shown, in [0, 1]. */
  minScore: number | null;
  channel: Channel | null;
  /** When the lead was detected; the preset as the URL has it. */
  since: SincePreset;
}

/**
 * The query an items page is read with. The key keeps the `since` preset as the URL has it; it
 * becomes the instant it reaches back to at the moment of the read, so a reload stays meaningful.
 */
export function toItemsHubQuery(query: HubPageQuery, now: number): HubPageQuery {
  const { since, ...rest } = query;
  const preset = SINCE_PRESETS.find((value) => value === since);
  const cutoff = preset ? sinceCutoff(preset, now) : null;
  return cutoff ? { ...rest, since: cutoff.toISOString() } : rest;
}

/**
 * The hub query for one page of leads: every filter is the hub's own. The `since` preset becomes
 * the instant it reaches back to at the moment of the read, as for items.
 */
export function toLeadQuery(search: LeadsSearch, cursor: string | null, now: number): LeadQuery {
  const query: LeadQuery = { limit: LEADS_PAGE_SIZE };
  if (search.status) query.status = search.status;
  // The URL parser keeps only `me`, `none` or a uuid, so this parse cannot fail.
  const assignee = search.assignee;
  if (assignee === 'me') query.assignee = 'me';
  else if (assignee === 'none') query.assignee = 'none';
  else if (assignee) query.assignee = MemberId.parse(assignee);
  if (search.minScore !== null) query.minScore = search.minScore;
  if (search.channel) query.channel = search.channel;
  const cutoff = sinceCutoff(search.since, now);
  if (cutoff) query.since = cutoff.toISOString();
  if (cursor) query.cursor = cursor;
  return query;
}
