import {
  AgentQuery,
  type AgentList,
  type AgentSummary,
  type ErrorCode,
  ITEM_ACTIVITY_HOURS,
  type Item,
  type ItemActivity,
  ItemActivityQuery,
  type Lead,
  type LeadDetail,
  type LeadEventKind,
  type LeadPage,
  LeadQuery,
  type Me,
  type MemberId,
  type PostAccountList,
  type SkipKind,
  type SocialAccountList,
  SocialAccountQuery,
  type Sort,
  type Source,
  type SourceList,
  SourceQuery,
  type SourceRunList,
  type SystemSourceSummary,
} from '@gomfeed/contracts';
import type { z } from 'zod';

import type { HubFetcher } from '@/data/hub/fetcher';
import type { MemberRows } from '@/data/hub/members';
import { matchesText } from '@/lib/text-match';

/** One state forced on every read: rows that never come, a busy hub, or a workspace with nothing. */
export type FakeMode = 'loading' | 'error' | 'empty';

/** The workspace a fake hub answers from. Writes change it, so each fetcher needs its own copy. */
export interface FakeData {
  workspaceId: string;
  me: Me;
  /** The signed-in user's member id in the workspace. */
  memberId: MemberId;
  members: MemberRows;
  postAccounts: PostAccountList;
  leads: Map<string, LeadDetail>;
  items: readonly Item[];
  sources: SourceList;
  sourceRuns: ReadonlyMap<string, SourceRunList>;
  systemSummary: SystemSourceSummary;
  agents: AgentList;
  accounts: SocialAccountList;
  unseenReplies: number;
}

/** The moment a write to `lead` lands, as an ISO time. */
export type FakeClock = (lead: Lead) => string;

/** What an answer works with: the data, the clock of its writes and the request body. */
export interface FakeState {
  data: FakeData;
  clock: FakeClock;
  body: unknown;
}

export type FakeAnswer = (id: string, params: URLSearchParams, state: FakeState) => Response;

export interface FakeRoute {
  /** `GET` when left out. */
  method?: 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  /** Path under `/w/:ws`; a `:id` segment is handed to the answers, any other `:name` matches anything. */
  path: string;
  full: FakeAnswer;
  empty: FakeAnswer;
}

/** A page of `rows` from the offset `cursor` names, with the next offset or null at the end. */
export function paginate<T>(rows: readonly T[], cursor: string | undefined, limit: number) {
  const start = cursor ? Number.parseInt(cursor, 10) || 0 : 0;
  const end = start + limit;
  return { items: rows.slice(start, end), nextCursor: end < rows.length ? String(end) : null };
}

/** One page of `rows` with the count of all of them, as the hub's paged lists answer. */
export function pageOfRows<T>(rows: readonly T[], { page, perPage }: { page: number; perPage: number }) {
  return { items: rows.slice((page - 1) * perPage, page * perPage), total: rows.length, page, perPage };
}

export type SortValue = string | number | null;

/**
 * `rows` ordered by `sort` through the accessor of its field; without one they keep their order.
 * An empty value sorts as the largest (first when descending), or last either way for `nullsLast` fields.
 */
export function sortRows<T, F extends string>(rows: readonly T[], sort: Sort<F> | undefined, by: Record<F, (row: T) => SortValue>, nullsLast: readonly F[] = []): T[] {
  if (!sort) return [...rows];
  const value = by[sort.field];
  const sign = sort.dir === 'asc' ? 1 : -1;
  const last = nullsLast.includes(sort.field);
  return [...rows].sort((a, b) => {
    const x = value(a);
    const y = value(b);
    if (x === y) return 0;
    if (x === null) return last ? 1 : sign;
    if (y === null) return last ? -1 : -sign;
    return (x < y ? -1 : 1) * sign;
  });
}

/** `answer` with the query the hub would read from `params`, or the hub's 400 when it refuses them. */
export const withQuery = <S extends z.ZodType>(schema: S, params: URLSearchParams, answer: (query: z.infer<S>) => Response) =>
  parsed(schema, Object.fromEntries(params), answer);

/** A bounded list: the whole filtered list without `page`, else one page of it beside the list's other fields. */
export function listAnswer<L extends { items: readonly unknown[] }>(list: L, rows: L['items'], query: { page?: number | undefined; perPage: number }) {
  if (query.page === undefined) return json(200, { ...list, items: rows });
  return json(200, { ...list, ...pageOfRows(rows, { page: query.page, perPage: query.perPage }) });
}

export const has = <T,>(values: readonly T[] | undefined, value: T) => !values || values.includes(value);

export const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

export const fail = (status: number, code: ErrorCode, message: string) => json(status, { error: { code, message } });

/** Settles only when the read is cancelled: the screen stays in its loading state. */
function pending(signal: AbortSignal | null | undefined): Promise<never> {
  return new Promise((_, reject) => {
    if (signal?.aborted) reject(signal.reason);
    else signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
  });
}

/** `answer` with the body parsed by `schema`, or the hub's 400 when it does not fit. */
export function parsed<S extends z.ZodType>(schema: S, body: unknown, answer: (input: z.infer<S>) => Response): Response {
  const input = schema.safeParse(body);
  return input.success ? answer(input.data) : fail(400, 'BAD_INPUT', input.error.issues[0]?.message ?? 'Bad input.');
}

/** Best score first, unscored last, then newest: the hub's order without a `sort`. */
const byScore = (a: Lead, b: Lead) => (b.score ?? -1) - (a.score ?? -1) || b.detectedAt.localeCompare(a.detectedAt) || b.id.localeCompare(a.id);

function filterLeads({ leads, memberId }: FakeData, query: LeadQuery): LeadPage {
  const rows = [...leads.values()].map((detail) => detail.lead).filter(
    (lead) =>
      (!query.status || lead.status === query.status) &&
      (query.minScore === undefined || (lead.score !== null && lead.score >= query.minScore)) &&
      (query.assignee === undefined ||
        (query.assignee === 'none' ? lead.assignee === null : lead.assignee === (query.assignee === 'me' ? memberId : query.assignee))) &&
      (!query.channel || lead.item.channel === query.channel) &&
      (!query.since || lead.detectedAt >= query.since),
  );
  const sorted = query.sort === 'recent' ? rows.toSorted((a, b) => b.detectedAt.localeCompare(a.detectedAt) || b.id.localeCompare(a.id)) : rows.toSorted(byScore);
  return paginate(sorted, query.cursor, query.limit);
}

/** The posts first read in the 24 hours after `since`, counted per hour and channel as the hub counts them. */
function itemActivity(items: readonly Item[], since: string): ItemActivity {
  const from = Date.parse(since);
  const buckets = new Map<string, ItemActivity['buckets'][number]>();
  for (const item of items) {
    const hour = Math.floor((Date.parse(item.firstSeenAt) - from) / 3_600_000);
    if (hour < 0 || hour >= ITEM_ACTIVITY_HOURS) continue;
    const key = `${String(hour).padStart(2, '0')}-${item.channel}`;
    const bucket = buckets.get(key) ?? { hour, channel: item.channel, items: 0, matches: 0 };
    bucket.items += 1;
    if (item.industryMatch) bucket.matches += 1;
    buckets.set(key, bucket);
  }
  return { since, buckets: [...buckets.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, bucket]) => bucket) };
}

const noLead = () => fail(404, 'NOT_FOUND', 'No lead with this id.');
const OPEN_STATUSES: readonly Lead['status'][] = ['detected', 'drafted', 'pending_approval'];

/** The version a write was made against, from its body. */
const versionOf = (body: unknown) => (body as { version?: unknown } | null)?.version;

/**
 * A lead write as the hub checks it: an unknown lead is NOT_FOUND, a stale version or a refused
 * move is CONFLICT; otherwise the change is applied with one more event and the new lead returned.
 */
function writeLead(
  state: FakeState,
  id: string,
  change: (lead: Lead, at: string) => { lead: Partial<Lead>; kind: LeadEventKind } | string,
): Response {
  const detail = state.data.leads.get(id);
  if (!detail) return noLead();
  if (versionOf(state.body) !== detail.lead.version) return fail(409, 'CONFLICT', 'The lead changed since it was read.');
  const at = state.clock(detail.lead);
  const outcome = change(detail.lead, at);
  if (typeof outcome === 'string') return fail(409, 'CONFLICT', outcome);
  const lead: Lead = { ...detail.lead, ...outcome.lead, version: detail.lead.version + 1, updatedAt: at };
  state.data.leads.set(id, { lead, events: [...detail.events, { kind: outcome.kind, fromStatus: detail.lead.status, toStatus: lead.status, actor: state.data.memberId, at }] });
  return json(200, lead);
}

const LEAD_WRITES: FakeRoute[] = [
  {
    method: 'POST',
    path: '/leads/:id/claim',
    full: (id, _, state) =>
      writeLead(state, id, (lead, at) =>
        lead.assignee !== null ? 'Someone else holds this lead.' : { lead: { assignee: state.data.memberId, claimedAt: at }, kind: 'claimed' },
      ),
    empty: noLead,
  },
  {
    method: 'POST',
    path: '/leads/:id/release',
    full: (id, _, state) =>
      writeLead(state, id, (lead) => (lead.assignee === null ? 'Nobody holds this lead.' : { lead: { assignee: null, claimedAt: null }, kind: 'released' })),
    empty: noLead,
  },
  {
    method: 'PATCH',
    path: '/leads/:id/draft',
    full: (id, _, state) =>
      writeLead(state, id, (lead, at) => {
        if (!OPEN_STATUSES.includes(lead.status)) return `The draft of a ${lead.status} lead can no longer change.`;
        const text = (state.body as { text: string }).text;
        const draft = { text, model: lead.draft?.model ?? null, promptVersion: lead.draft?.promptVersion ?? null, draftedAt: lead.draft?.draftedAt ?? at, editedBy: state.data.memberId, editedAt: at, needsReview: false };
        return { lead: { draft, status: lead.status === 'detected' ? 'drafted' : lead.status, assignee: lead.assignee ?? state.data.memberId }, kind: 'draft_edited' };
      }),
    empty: noLead,
  },
  {
    method: 'POST',
    path: '/leads/:id/decide',
    full: (id, _, state) =>
      writeLead(state, id, (lead, at) => {
        const body = state.body as { action: 'approve' | 'skip' | 'posted_manually'; accountId?: string; text?: string; kind?: SkipKind };
        if (body.action === 'skip') return { lead: { status: 'skipped', assignee: lead.assignee ?? state.data.memberId, skipKind: body.kind ?? null }, kind: 'skipped' };
        const draft = lead.draft && body.text !== undefined ? { ...lead.draft, text: body.text, editedBy: state.data.memberId, editedAt: at, needsReview: false } : lead.draft;
        if (body.action === 'posted_manually') {
          if (lead.status !== 'drafted' && lead.status !== 'pending_approval') return `A ${lead.status} lead cannot be marked posted by hand`;
          return { lead: { status: 'posted', draft, assignee: lead.assignee ?? state.data.memberId, manualPost: { by: state.data.memberId, at } }, kind: 'posted_manually' };
        }
        return {
          lead: { status: 'approved', draft, assignee: lead.assignee ?? state.data.memberId, approval: { accountId: body.accountId as never, by: state.data.memberId, at } },
          kind: 'approved',
        };
      }),
    empty: noLead,
  },
];

function filterSources(sources: SourceList, query: SourceQuery) {
  const rows = sources.items.filter(
    (source) =>
      has(query.channel, source.channel) &&
      (query.enabled === undefined || source.enabled === query.enabled) &&
      matchesText([source.label, source.channel, source.action, ...Object.values(source.params).map(String)], query.q ?? ''),
  );
  const by = {
    name: (source: Source) => (source.label ?? source.action).toLowerCase(),
    everyMinutes: (source: Source) => source.everyMinutes,
    itemCount: (source: Source) => source.itemCount,
    nextRunAt: (source: Source) => source.nextRunAt,
  };
  return sortRows(rows, query.sort, by, ['nextRunAt']);
}

function filterAgents(agents: AgentList, query: AgentQuery) {
  const rows = agents.items.filter((agent) => has(query.status, agent.status) && (query.writes === undefined || agent.writes === query.writes));
  const by = { lastSeenAt: (agent: AgentSummary) => agent.lastSeenAt, createdAt: (agent: AgentSummary) => agent.createdAt, hostname: (agent: AgentSummary) => agent.hostname };
  return sortRows(rows, query.sort, by, ['lastSeenAt']);
}

function filterAccounts(accounts: SocialAccountList, query: SocialAccountQuery) {
  const now = new Date().toISOString();
  const rows = accounts.items.filter(
    (account) =>
      has(query.platform, account.platform) &&
      has(query.health, account.health.lockedUntil !== null && account.health.lockedUntil > now ? 'locked' : 'ready') &&
      (query.assigned === undefined || (account.assignment !== null) === query.assigned) &&
      matchesText([account.handle], query.q ?? ''),
  );
  return sortRows(rows, query.sort, { handle: (account) => account.handle, platform: (account) => account.platform });
}

/** A cursor page of leads with nothing in it. */
const EMPTY_PAGE = { items: [], nextCursor: null };
/** The system reads nothing for a workspace with nothing. */
const NO_SYSTEM_SUMMARY: SystemSourceSummary = { industry: null, kinds: [], lastDeliveredAt: null };

/** What the hub answers from the data: every read of the four main screens, and the writes on a lead. */
const DATA_ROUTES: FakeRoute[] = [
  {
    path: '/sources',
    full: (_id, params, { data }) => withQuery(SourceQuery, params, (query) => listAnswer(data.sources, filterSources(data.sources, query), query)),
    empty: (_id, params, { data }) => withQuery(SourceQuery, params, (query) => listAnswer(data.sources, [], query)),
  },
  { path: '/sources/system-summary', full: (_id, _params, { data }) => json(200, data.systemSummary), empty: () => json(200, NO_SYSTEM_SUMMARY) },
  {
    path: '/sources/:id/runs',
    full: (id, _params, { data }) => {
      const runs = data.sourceRuns.get(id);
      return runs ? json(200, runs) : fail(404, 'NOT_FOUND', 'No source with this id.');
    },
    empty: () => json(200, { items: [] }),
  },
  {
    path: '/items/activity',
    full: (_, params, { data }) => withQuery(ItemActivityQuery, params, ({ since }) => json(200, itemActivity(data.items, since))),
    empty: (_, params) => withQuery(ItemActivityQuery, params, ({ since }) => json(200, { since, buckets: [] })),
  },
  { path: '/items/matches', full: (_id, _params, { data }) => json(200, { industry: data.items.filter((item) => item.industryMatch).length }), empty: () => json(200, { industry: 0 }) },
  {
    path: '/leads',
    full: (_, params, { data }) => json(200, filterLeads(data, LeadQuery.parse(Object.fromEntries(params)))),
    empty: () => json(200, EMPTY_PAGE),
  },
  {
    path: '/leads/counts',
    full: (_id, _params, { data }) => {
      const leads = [...data.leads.values()].map((detail) => detail.lead);
      const posted = leads.filter((lead) => lead.status === 'posted' || lead.status === 'verified');
      return json(200, { total: leads.length, posted: posted.length, postedManually: posted.filter((lead) => lead.manualPost !== null).length });
    },
    empty: () => json(200, { total: 0, posted: 0, postedManually: 0 }),
  },
  {
    path: '/leads/:id',
    full: (id, _, { data }) => {
      const detail = data.leads.get(id);
      return detail ? json(200, detail) : noLead();
    },
    empty: noLead,
  },
  ...LEAD_WRITES,
  { path: '/post-accounts', full: (_id, _params, { data }) => json(200, data.postAccounts), empty: () => json(200, { items: [] }) },
  {
    path: '/agents',
    full: (_id, params, { data }) => withQuery(AgentQuery, params, (query) => listAnswer(data.agents, filterAgents(data.agents, query), query)),
    empty: (_id, params, { data }) => withQuery(AgentQuery, params, (query) => listAnswer(data.agents, [], query)),
  },
  {
    path: '/accounts',
    full: (_id, params, { data }) => withQuery(SocialAccountQuery, params, (query) => listAnswer(data.accounts, filterAccounts(data.accounts, query), query)),
    empty: (_id, params, { data }) => withQuery(SocialAccountQuery, params, (query) => listAnswer(data.accounts, [], query)),
  },
  { path: '/replies/unseen-count', full: (_id, _params, { data }) => json(200, { count: data.unseenReplies }), empty: () => json(200, { count: 0 }) },
];

/** The `:id` of `segments` when they fit `route`, '' when the route has none, null when they do not fit. */
function matchRoute(route: string, segments: string[]): string | null {
  const parts = route.split('/').slice(1);
  if (parts.length !== segments.length) return null;
  let id = '';
  for (const [i, part] of parts.entries()) {
    const segment = segments[i] ?? '';
    if (part === ':id') id = decodeURIComponent(segment);
    else if (!part.startsWith(':') && part !== segment) return null;
  }
  return id;
}

export interface FakeOptions {
  /** Forces one state on every read. */
  mode?: FakeMode | null;
  /** Routes tried before the data's own, for what else the caller's screens ask. */
  routes?: readonly FakeRoute[];
  /** The answer to a path no route covers; a 404 like the hub's when left out. */
  unknown?: (method: string, path: string) => Response;
}

/**
 * The hub answered from `data` over real `Response`s, with its filters, order, cursor pages and
 * error bodies, so the screens run through the same hub client as against `/api`. It never reaches
 * the network: a path no route covers is refused.
 */
export function createDataFetcher(data: FakeData, clock: FakeClock, { mode = null, routes = [], unknown }: FakeOptions = {}): HubFetcher {
  const all = [...routes, ...DATA_ROUTES];
  return async (path, init) => {
    if (mode === 'loading') return pending(init?.signal);
    if (mode === 'error') return fail(503, 'BUSY', 'The hub is busy; try again in a moment.');
    const url = new URL(path, 'http://hub.invalid');
    const method = init?.method ?? 'GET';
    const refuse = () => unknown?.(method, path) ?? fail(404, 'NOT_FOUND', `No fake route for ${path}`);
    if (url.pathname === '/me') return json(200, data.me);
    if (url.pathname === '/auth/organization/list-members') {
      return url.searchParams.get('organizationId') === data.workspaceId ? json(200, data.members) : fail(403, 'FORBIDDEN', 'You are not a member of this workspace.');
    }
    const [, w, ws, ...segments] = url.pathname.split('/');
    if (w !== 'w' || !ws) return refuse();
    if (decodeURIComponent(ws) !== data.workspaceId) return fail(403, 'FORBIDDEN', 'You are not a member of this workspace.');
    for (const route of all) {
      if ((route.method ?? 'GET') !== method) continue;
      const id = matchRoute(route.path, segments);
      if (id !== null) {
        const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : null;
        return (mode === 'empty' ? route.empty : route.full)(id, url.searchParams, { data, clock, body });
      }
    }
    return refuse();
  };
}
