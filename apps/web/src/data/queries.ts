import type { LeadQuery } from '@gomfeed/contracts';
import { infiniteQueryOptions, keepPreviousData, queryOptions } from '@tanstack/react-query';

import type { HubPageQuery } from '@/lib/data-table-hub-query';

import type { HubFetcher } from './hub/fetcher';
import { listAccountPage, listAccounts } from './hub/accounts';
import { listAgentJobs } from './hub/agent-jobs';
import { listAgentPage, listAgents } from './hub/agents';
import { getItemActivity, getItemMatchCount, listItems, listItemVersions } from './hub/items';
import { getMe } from './hub/me';
import { getLead, getLeadCounts, listLeads } from './hub/leads';
import { listAudit } from './hub/audit';
import { listSystemAudit } from './hub/system/audit';
import { listGroupCandidates, listGroupSearches } from './hub/system/discovery';
import { getSystemIndustry, listSystemIndustries, listSystemIndustrySources } from './hub/system/industries';
import { listPoolFeeds } from './hub/system/pool';
import { getSignalSnapshot } from './hub/system/signals';
import { listSystemUsers } from './hub/system/users';
import { getSystemWorkspace, listSystemWorkspaces } from './hub/system/workspaces';
import { listApiKeys } from './hub/api-keys';
import { getDiscordIntegration, getTelegramIntegration, getZaloIntegration } from './hub/integrations';
import { listMemberLinks } from './hub/links';
import { getLlmRouting, listLlmProviderPage, listLlmProviders } from './hub/llm';
import { listInvitationPage, listInvitations, listMemberPage, listMembers } from './hub/members';
import { getOutreachSettings, getWorkspaceSettings } from './hub/settings';
import { getLeadExclusionCounts, getLeadSettings } from './hub/topics';
import { listPostAccounts } from './hub/post-accounts';
import { listOutreachBudgetPage, listOutreachBudgets, listOutreachPosts, listUnknownPosts } from './hub/outreach';
import { getUnseenReplies, listReplies } from './hub/replies';
import { getSystemSourceSummary, listSourcePage, listSourceRuns, listSources } from './hub/sources';
import { LEADS_PAGE_SIZE, type LeadsSearch, toItemsHubQuery, toLeadQuery } from './query-adapters';

// Query factories with the same keys as the hub client of the legacy app, so the live event
// stream invalidates them the same way. The server prefetches with them through its fetcher and the
// browser reads the same keys through its own. A table's key holds the hub query `toHubPageQuery`
// built from the URL, so the server and the browser meet on one key for one URL. A table keeps the
// page it shows while the next one loads, so paging and filtering do not flash empty.

export { LEADS_PAGE_SIZE } from './query-adapters';

/** Keys of a bounded list's table: under the list's own key, so whatever refreshes the list refreshes its table. */
const tableKey = (prefix: readonly unknown[], query: HubPageQuery) => [...prefix, 'table', query] as const;

/**
 * The signed-in user and their workspaces with what each role grants. The workspace layout seeds it
 * from the server's own read; it refreshes on focus because the hub sends no event when a role changes.
 */
export const meQuery = (fetcher: HubFetcher) =>
  queryOptions({ queryKey: ['me'] as const, queryFn: ({ signal }) => getMe(fetcher, signal), refetchOnWindowFocus: true });

/** Every workspace-scoped key starts with ['ws', workspaceId], so one invalidate covers a workspace. */
export const wsKey = (ws: string, ...rest: readonly unknown[]) => ['ws', ws, ...rest] as const;

/** Prefix of every source query of `ws`; a `source.run` event invalidates all of them. */
export const sourcesKey = (ws: string) => wsKey(ws, 'sources');

export const sourcesQuery = (fetcher: HubFetcher, ws: string) =>
  queryOptions({ queryKey: sourcesKey(ws), queryFn: ({ signal }) => listSources(fetcher, ws, signal) });

/** Under the sources prefix, and read again on `items.changed`: a delivery moves its last time. */
export const systemSummaryKey = (ws: string) => wsKey(ws, 'sources', 'system-summary');

export const systemSummaryQuery = (fetcher: HubFetcher, ws: string) =>
  queryOptions({ queryKey: systemSummaryKey(ws), queryFn: ({ signal }) => getSystemSourceSummary(fetcher, ws, signal) });

export const sourcesTableQuery = (fetcher: HubFetcher, ws: string, query: HubPageQuery) =>
  queryOptions({
    queryKey: tableKey(sourcesKey(ws), query),
    queryFn: ({ signal }) => listSourcePage(fetcher, ws, query, signal),
    placeholderData: keepPreviousData,
  });

export const sourceRunsQuery = (fetcher: HubFetcher, ws: string, sourceId: string) =>
  queryOptions({
    queryKey: [...sourcesKey(ws), sourceId, 'runs'] as const,
    queryFn: ({ signal }) => listSourceRuns(fetcher, ws, sourceId, signal),
  });

/** Prefix of every item list of `ws`, whatever its filters. */
export const itemListsKey = (ws: string) => wsKey(ws, 'items', 'list');

/** The earlier texts of one item; an edit adds a version, so `item.updated` invalidates every item query. */
export const itemVersionsQuery = (fetcher: HubFetcher, ws: string, itemId: string) =>
  queryOptions({ queryKey: wsKey(ws, 'items', 'versions', itemId), queryFn: ({ signal }) => listItemVersions(fetcher, ws, itemId, signal) });

/** One page of items; the key keeps the `since` preset, measured from the moment the page is read. */
export const itemsQuery = (fetcher: HubFetcher, ws: string, query: HubPageQuery) =>
  queryOptions({
    queryKey: [...itemListsKey(ws), query] as const,
    queryFn: ({ signal }) => listItems(fetcher, ws, toItemsHubQuery(query, Date.now()), signal),
    placeholderData: keepPreviousData,
  });

/**
 * How many posts may be clients of the workspace's industry. Under the item lists' key, so the
 * events that refresh the lists (new posts, new labels) refresh the count too.
 */
export const itemMatchCountQuery = (fetcher: HubFetcher, ws: string) =>
  queryOptions({ queryKey: [...itemListsKey(ws), 'matches'] as const, queryFn: ({ signal }) => getItemMatchCount(fetcher, ws, signal) });

/** Prefix of every lead query of `ws` (lists and details); a `lead.changed` event invalidates all of them. */
export const leadsKey = (ws: string) => wsKey(ws, 'leads');

export const leadsQuery = (fetcher: HubFetcher, ws: string, search: LeadsSearch) =>
  infiniteQueryOptions({
    queryKey: [...leadsKey(ws), 'list', search] as const,
    queryFn: ({ pageParam, signal }) => listLeads(fetcher, ws, toLeadQuery(search, pageParam, Date.now()), signal),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
  });

/** The first page of a hub query as it is, for a short list such as the dashboard's waiting leads. */
export const leadPreviewQuery = (fetcher: HubFetcher, ws: string, query: LeadQuery) =>
  queryOptions({
    queryKey: [...leadsKey(ws), 'preview', query] as const,
    queryFn: ({ signal }) => listLeads(fetcher, ws, query, signal),
  });

/** How far back the radar reads leads, by detection time. */
const RADAR_WINDOW_MS = 24 * 60 * 60_000;
/** The hub's largest page: the radar reads one. */
const RADAR_PAGE = 200;

/**
 * Leads detected in the last 24 hours, newest first, for the dashboard's radar. The window is
 * measured from `clock()` when the page is read, so the key stays the same while time passes; a
 * read every 5 minutes lets old leads leave even when no event comes.
 */
export const radarLeadsQuery = (fetcher: HubFetcher, ws: string, clock: () => number = Date.now) =>
  queryOptions({
    queryKey: [...leadsKey(ws), 'radar'] as const,
    queryFn: ({ signal }) =>
      listLeads(fetcher, ws, { since: new Date(clock() - RADAR_WINDOW_MS).toISOString(), sort: 'recent', limit: RADAR_PAGE }, signal),
    refetchInterval: 5 * 60_000,
  });

/**
 * Posts first read in each of the last 24 hours, per channel, for the radar's strip and dust. Under
 * the item lists' key, so new posts refresh it; the window moves like `radarLeadsQuery`'s. The
 * radar draws without it, so a failed read is not tried again until the next one is due.
 */
export const itemActivityQuery = (fetcher: HubFetcher, ws: string, clock: () => number = Date.now) =>
  queryOptions({
    queryKey: [...itemListsKey(ws), 'activity'] as const,
    queryFn: ({ signal }) => getItemActivity(fetcher, ws, new Date(clock() - RADAR_WINDOW_MS).toISOString(), signal),
    refetchInterval: 5 * 60_000,
    retry: false,
  });

// Scored leads only (`minScore` leaves the unscored out), and enough of them that the skipped and stale ones the dock drops still leave some.
const LATEST_LEADS: LeadQuery = { sort: 'recent', minScore: 0, limit: 50 };

/** The newest leads whatever their age, for the dashboard's dock when the day caught none. */
export const latestLeadsQuery = (fetcher: HubFetcher, ws: string) => leadPreviewQuery(fetcher, ws, LATEST_LEADS);

const PENDING_LEADS: LeadQuery = { status: 'pending_approval', limit: LEADS_PAGE_SIZE };

/** The first page of leads waiting for approval, as the dashboard lists them. */
export const pendingLeadsQuery = (fetcher: HubFetcher, ws: string) => leadPreviewQuery(fetcher, ws, PENDING_LEADS);

// The sidebar counts read the same lists as the screens, under keys of their own. The sidebar
// hydrates before the screen's streamed boundary, so a shared key would hand the screen data the
// server never had and the two renders would differ. The keys keep the list prefixes, so the
// events that refresh a list refresh its count too.

/** Every source of `ws`, for the count of failing ones beside Sources. */
export const navSourcesQuery = (fetcher: HubFetcher, ws: string) =>
  queryOptions({ queryKey: [...sourcesKey(ws), 'nav-count'] as const, queryFn: ({ signal }) => listSources(fetcher, ws, signal) });

/** The first page of leads waiting for approval, for the count beside Leads. */
export const navPendingLeadsQuery = (fetcher: HubFetcher, ws: string) =>
  queryOptions({ queryKey: [...leadsKey(ws), 'nav-count'] as const, queryFn: ({ signal }) => listLeads(fetcher, ws, PENDING_LEADS, signal) });

/** How many leads the workspace has and how many got a reply posted; `lead.changed` refreshes them. */
export const leadCountsQuery = (fetcher: HubFetcher, ws: string) =>
  queryOptions({ queryKey: [...leadsKey(ws), 'counts'] as const, queryFn: ({ signal }) => getLeadCounts(fetcher, ws, signal) });

/** One lead and its history, under the lead prefix so `lead.changed` refreshes the open lead too. */
export const leadDetailQuery = (fetcher: HubFetcher, ws: string, leadId: string) =>
  queryOptions({
    queryKey: [...leadsKey(ws), 'detail', leadId] as const,
    queryFn: ({ signal }) => getLead(fetcher, ws, leadId, signal),
  });

export const agentsQuery = (fetcher: HubFetcher, ws: string) =>
  queryOptions({ queryKey: wsKey(ws, 'agents'), queryFn: ({ signal }) => listAgents(fetcher, ws, signal) });

export const agentsTableQuery = (fetcher: HubFetcher, ws: string, query: HubPageQuery) =>
  queryOptions({
    queryKey: tableKey(wsKey(ws, 'agents'), query),
    queryFn: ({ signal }) => listAgentPage(fetcher, ws, query, signal),
    placeholderData: keepPreviousData,
  });

/** Prefix of every agent job page of `ws`; `agent.job` events refresh all of them. */
export const agentJobsKey = (ws: string) => wsKey(ws, 'agent-jobs');

/** One page of the workspace's agent job history. */
export const agentJobsQuery = (fetcher: HubFetcher, ws: string, query: HubPageQuery) =>
  queryOptions({
    queryKey: [...agentJobsKey(ws), query] as const,
    queryFn: ({ signal }) => listAgentJobs(fetcher, ws, query, signal),
    placeholderData: keepPreviousData,
  });

/** The workspace's members, for the names of lead holders and editors and the assignee filter. */
export const membersQuery = (fetcher: HubFetcher, ws: string) =>
  queryOptions({ queryKey: wsKey(ws, 'members'), queryFn: ({ signal }) => listMembers(fetcher, ws, signal) });

/** One page of the members table, read from the hub's own list; better-auth stays the source of changes. */
export const membersTableQuery = (fetcher: HubFetcher, ws: string, query: HubPageQuery) =>
  queryOptions({
    queryKey: tableKey(wsKey(ws, 'members'), query),
    queryFn: ({ signal }) => listMemberPage(fetcher, ws, query, signal),
    placeholderData: keepPreviousData,
  });

/** The accounts the member may approve a reply with; needs `draft:approve`. */
export const postAccountsQuery = (fetcher: HubFetcher, ws: string) =>
  queryOptions({ queryKey: wsKey(ws, 'post-accounts'), queryFn: ({ signal }) => listPostAccounts(fetcher, ws, signal) });

export const accountsQuery = (fetcher: HubFetcher, ws: string) =>
  queryOptions({ queryKey: wsKey(ws, 'accounts'), queryFn: ({ signal }) => listAccounts(fetcher, ws, signal) });

export const accountsTableQuery = (fetcher: HubFetcher, ws: string, query: HubPageQuery) =>
  queryOptions({
    queryKey: tableKey(wsKey(ws, 'accounts'), query),
    queryFn: ({ signal }) => listAccountPage(fetcher, ws, query, signal),
    placeholderData: keepPreviousData,
  });

/** Prefix of every replies query of `ws`: one invalidate refreshes the lists and the unseen count. */
export const repliesKey = (ws: string) => wsKey(ws, 'replies');

/** How many replies nobody marked seen, for the count beside Replies. */
export const repliesUnseenQuery = (fetcher: HubFetcher, ws: string) =>
  queryOptions({ queryKey: [...repliesKey(ws), 'unseen'] as const, queryFn: ({ signal }) => getUnseenReplies(fetcher, ws, signal) });

/** Replies, newest first; `unseen` keeps those nobody marked seen. */
export const repliesQuery = (fetcher: HubFetcher, ws: string, unseen: boolean) =>
  infiniteQueryOptions({
    queryKey: [...repliesKey(ws), 'list', unseen] as const,
    queryFn: ({ pageParam, signal }) => listReplies(fetcher, ws, unseen, pageParam, signal),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
  });

/** Prefix of the posting history, the budgets and the unknown writes of `ws`; `outreach.changed` invalidates it. */
export const outreachKey = (ws: string) => wsKey(ws, 'outreach');

/** One page of the posting history. */
export const outreachPostsQuery = (fetcher: HubFetcher, ws: string, query: HubPageQuery) =>
  queryOptions({
    queryKey: [...outreachKey(ws), 'posts', query] as const,
    queryFn: ({ signal }) => listOutreachPosts(fetcher, ws, query, signal),
    placeholderData: keepPreviousData,
  });

export const outreachBudgetsQuery = (fetcher: HubFetcher, ws: string) =>
  queryOptions({ queryKey: [...outreachKey(ws), 'budgets'] as const, queryFn: ({ signal }) => listOutreachBudgets(fetcher, ws, signal) });

export const outreachBudgetsTableQuery = (fetcher: HubFetcher, ws: string, query: HubPageQuery) =>
  queryOptions({
    queryKey: tableKey([...outreachKey(ws), 'budgets'], query),
    queryFn: ({ signal }) => listOutreachBudgetPage(fetcher, ws, query, signal),
    placeholderData: keepPreviousData,
  });

export const unknownPostsQuery = (fetcher: HubFetcher, ws: string) =>
  queryOptions({ queryKey: [...outreachKey(ws), 'unknown'] as const, queryFn: ({ signal }) => listUnknownPosts(fetcher, ws, signal) });

export const settingsQuery = (fetcher: HubFetcher, ws: string) =>
  queryOptions({ queryKey: wsKey(ws, 'settings', 'workspace'), queryFn: ({ signal }) => getWorkspaceSettings(fetcher, ws, signal) });

export const outreachSettingsQuery = (fetcher: HubFetcher, ws: string) =>
  queryOptions({ queryKey: wsKey(ws, 'settings', 'outreach'), queryFn: ({ signal }) => getOutreachSettings(fetcher, ws, signal) });

export const leadSettingsQuery = (fetcher: HubFetcher, ws: string) =>
  queryOptions({ queryKey: wsKey(ws, 'settings', 'topics'), queryFn: ({ signal }) => getLeadSettings(fetcher, ws, signal) });
/** How many recent posts each saved exclude keyword keeps out; its own key, so saving the settings can refresh it alone. */
export const leadExclusionsQuery = (fetcher: HubFetcher, ws: string) =>
  queryOptions({ queryKey: wsKey(ws, 'settings', 'topic-exclusions'), queryFn: ({ signal }) => getLeadExclusionCounts(fetcher, ws, signal) });

/** Invitations of every status; the members screen shows the pending ones. */
export const invitationsQuery = (fetcher: HubFetcher, ws: string) =>
  queryOptions({ queryKey: wsKey(ws, 'invitations'), queryFn: ({ signal }) => listInvitations(fetcher, ws, signal) });

/** One page of the pending invitations; read only by members who may invite (`invitation:create`). */
export const invitationsTableQuery = (fetcher: HubFetcher, ws: string, query: HubPageQuery) =>
  queryOptions({
    queryKey: tableKey(wsKey(ws, 'invitations'), query),
    queryFn: ({ signal }) => listInvitationPage(fetcher, ws, query, signal),
    placeholderData: keepPreviousData,
  });

/** Prefix of the provider list and the routing of `ws`: a provider change can touch both. */
export const llmKey = (ws: string) => wsKey(ws, 'llm');

export const llmProvidersQuery = (fetcher: HubFetcher, ws: string) =>
  queryOptions({ queryKey: [...llmKey(ws), 'providers'] as const, queryFn: ({ signal }) => listLlmProviders(fetcher, ws, signal) });

export const llmProvidersTableQuery = (fetcher: HubFetcher, ws: string, query: HubPageQuery) =>
  queryOptions({
    queryKey: tableKey([...llmKey(ws), 'providers'], query),
    queryFn: ({ signal }) => listLlmProviderPage(fetcher, ws, query, signal),
    placeholderData: keepPreviousData,
  });

export const llmRoutingQuery = (fetcher: HubFetcher, ws: string) =>
  queryOptions({ queryKey: [...llmKey(ws), 'routing'] as const, queryFn: ({ signal }) => getLlmRouting(fetcher, ws, signal) });

export const apiKeysQuery = (fetcher: HubFetcher, ws: string) =>
  queryOptions({ queryKey: wsKey(ws, 'api-keys'), queryFn: ({ signal }) => listApiKeys(fetcher, ws, signal) });

export const telegramIntegrationQuery = (fetcher: HubFetcher, ws: string) =>
  queryOptions({ queryKey: wsKey(ws, 'integrations', 'telegram'), queryFn: ({ signal }) => getTelegramIntegration(fetcher, ws, signal) });

export const discordIntegrationQuery = (fetcher: HubFetcher, ws: string) =>
  queryOptions({ queryKey: wsKey(ws, 'integrations', 'discord'), queryFn: ({ signal }) => getDiscordIntegration(fetcher, ws, signal) });

export const zaloIntegrationQuery = (fetcher: HubFetcher, ws: string) =>
  queryOptions({ queryKey: wsKey(ws, 'integrations', 'zalo'), queryFn: ({ signal }) => getZaloIntegration(fetcher, ws, signal) });

/** The calling member's own chat links in `ws`. */
export const memberLinksQuery = (fetcher: HubFetcher, ws: string) =>
  queryOptions({ queryKey: wsKey(ws, 'me', 'links'), queryFn: ({ signal }) => listMemberLinks(fetcher, ws, signal) });

/** Prefix of every audit page of `ws`. */
export const auditKey = (ws: string) => wsKey(ws, 'audit');

/** One page of the audit trail. */
export const auditQuery = (fetcher: HubFetcher, ws: string, query: HubPageQuery) =>
  queryOptions({
    queryKey: [...auditKey(ws), query] as const,
    queryFn: ({ signal }) => listAudit(fetcher, ws, query, signal),
    placeholderData: keepPreviousData,
  });

// The back office. Its keys start with ['system'], apart from every workspace's, and no event
// stream refreshes them. Two reads leave an audit row on each request (the accounts and one
// workspace's detail): they are read once in the browser when the screen opens and again
// only when the admin asks, never on a window focus or by the server's render.

/** Prefix of every back-office query. */
export const systemKey = (...rest: readonly unknown[]) => ['system', ...rest] as const;

/** Options of a read the hub audits on every request: only an explicit reload reads it again. */
const AUDITED_READ = { staleTime: Infinity, refetchOnWindowFocus: false, refetchOnReconnect: false } as const;

export const systemWorkspacesQuery = (fetcher: HubFetcher, query: HubPageQuery) =>
  queryOptions({
    queryKey: tableKey(systemKey('workspaces'), query),
    queryFn: ({ signal }) => listSystemWorkspaces(fetcher, query, signal),
    placeholderData: keepPreviousData,
  });

export const systemWorkspaceQuery = (fetcher: HubFetcher, id: string) =>
  queryOptions({ queryKey: systemKey('workspaces', id), queryFn: ({ signal }) => getSystemWorkspace(fetcher, id, signal), ...AUDITED_READ });

export const systemUsersQuery = (fetcher: HubFetcher, query: HubPageQuery) =>
  queryOptions({
    queryKey: tableKey(systemKey('users'), query),
    queryFn: ({ signal }) => listSystemUsers(fetcher, query, signal),
    placeholderData: keepPreviousData,
    ...AUDITED_READ,
  });

export const systemIndustriesQuery = (fetcher: HubFetcher, query: HubPageQuery) =>
  queryOptions({
    queryKey: tableKey(systemKey('industries'), query),
    queryFn: ({ signal }) => listSystemIndustries(fetcher, query, signal),
    placeholderData: keepPreviousData,
  });

export const systemIndustryQuery = (fetcher: HubFetcher, id: string) =>
  queryOptions({ queryKey: systemKey('industries', id), queryFn: ({ signal }) => getSystemIndustry(fetcher, id, signal) });

export const systemIndustrySourcesQuery = (fetcher: HubFetcher, id: string, query: HubPageQuery) =>
  queryOptions({
    queryKey: tableKey(systemKey('industries', id, 'sources'), query),
    queryFn: ({ signal }) => listSystemIndustrySources(fetcher, id, query, signal),
    placeholderData: keepPreviousData,
  });

export const poolFeedsQuery = (fetcher: HubFetcher, query: HubPageQuery) =>
  queryOptions({
    queryKey: tableKey(systemKey('pool-feeds'), query),
    queryFn: ({ signal }) => listPoolFeeds(fetcher, query, signal),
    placeholderData: keepPreviousData,
  });

export const groupCandidatesQuery = (fetcher: HubFetcher, query: HubPageQuery) =>
  queryOptions({
    queryKey: tableKey(systemKey('group-discovery', 'candidates'), query),
    queryFn: ({ signal }) => listGroupCandidates(fetcher, query, signal),
    placeholderData: keepPreviousData,
  });

export const groupSearchesQuery = (fetcher: HubFetcher, industryId: string | undefined) =>
  queryOptions({
    queryKey: systemKey('group-discovery', 'searches', industryId ?? null),
    queryFn: ({ signal }) => listGroupSearches(fetcher, industryId, signal),
    placeholderData: keepPreviousData,
  });

export const systemAuditQuery = (fetcher: HubFetcher, query: HubPageQuery) =>
  queryOptions({
    queryKey: tableKey(systemKey('audit'), query),
    queryFn: ({ signal }) => listSystemAudit(fetcher, query, signal),
    placeholderData: keepPreviousData,
  });

/**
 * The signal room's snapshot. Its stream keeps it current, so it is read again only when the room
 * asks: on opening, after the stream reconnects or resyncs, and after the tab was hidden a while.
 */
export const systemSignalsQuery = (fetcher: HubFetcher) =>
  queryOptions({
    queryKey: systemKey('signals'),
    queryFn: ({ signal }) => getSignalSnapshot(fetcher, signal),
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
