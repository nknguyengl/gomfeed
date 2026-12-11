import {
  AgentJobQuery,
  AgentQuery,
  PoolFeedQuery,
  SystemGroupCandidateQuery,
  SystemGroupSearchQuery,
  SystemAuditQuery,
  SystemIndustryQuery,
  SystemIndustrySourceQuery,
  SystemUserQuery,
  SystemWorkspaceQuery,
  DeleteWorkspaceRequest,
  AuditQuery,
  InvitationQuery,
  LlmProviderQuery,
  MemberQuery,
  OutreachBudgetQuery,
  SocialAccountQuery,
  SourceQuery,
  type Sort,
  CreateIndustryRequest,
  CreateLinkCode,
  CreateLlmProviderInput,
  DEFAULT_WRITE_LIMITS,
  LeadSettingsInput,
  LlmRoutingInput,
  OutreachSettingsInput,
  PutDiscordIntegration,
  PutTelegramIntegration,
  PutZaloIntegration,
  UpdateLlmProviderInput,
  WorkspaceSettingsPatch,
  type AgentSummary,
  type ErrorCode,
  Invitation,
  Member,
  type OutreachBudget,
  type OutreachPost,
  type Source,
  type SkipKind,
  type IndustryProfile,
  ITEM_ACTIVITY_HOURS,
  type ItemActivity,
  ItemActivityQuery,
  ItemQuery,
  type Lead,
  type SocialAccount,
  type LeadDetail,
  type LeadEventKind,
  type LeadPage,
  LeadQuery,
  MarkRepliesSeen,
  OutreachQuery,
  ReplyQuery,
  ResolveUnknownInput,
  SuggestIndustryRequest,
  WriteLimitsInput,
} from '@gomfeed/contracts';
import type { z } from 'zod';

import type { HubFetcher } from '@/data/hub/fetcher';
import { matchesText } from '@/lib/text-match';

import { ACCOUNT_LIST } from './fixtures/accounts';
import { AGENT_JOBS, CLI_AUTHORIZATION, ENROLLMENT } from './fixtures/agent-jobs';
import { AGENT_LIST } from './fixtures/agents';
import { GROUP_CANDIDATES, GROUP_SEARCHES } from './fixtures/discovery';
import { ITEM_SOURCE, ITEM_VERSIONS, ITEMS } from './fixtures/items';
import { LEAD_DETAILS, LEADS } from './fixtures/leads';
import { MEMBER_ROWS, POST_ACCOUNTS } from './fixtures/members';
import { OUTREACH_BUDGETS, OUTREACH_POSTS, UNKNOWN_POSTS } from './fixtures/outreach';
import { REPLIES } from './fixtures/replies';
import { SIGNAL_SNAPSHOT } from './fixtures/signals';
import {
  AUDIT_ENTRIES,
  DISCORD_INTEGRATION,
  DISCORD_NONE,
  INVITATION_ROWS,
  CREATED_INDUSTRY_ID,
  INDUSTRY,
  INDUSTRY_PROPOSAL,
  LEAD_EXCLUSION_COUNTS,
  LEAD_SETTINGS,
  LLM_PROVIDERS,
  LLM_ROUTING,
  MEMBER_LINKS,
  OUTREACH_SETTINGS,
  TELEGRAM_INTEGRATION,
  TELEGRAM_NONE,
  WORKSPACE_SETTINGS,
  ZALO_INTEGRATION,
  ZALO_NONE,
} from './fixtures/settings';
import { SOURCE_RUNS } from './fixtures/source-runs';
import {
  POOL_FEEDS,
  SYSTEM_AUDIT,
  NO_INDUSTRY_COVERAGE,
  SYSTEM_INDUSTRIES,
  SYSTEM_INDUSTRY_COVERAGE,
  SYSTEM_INDUSTRY_SOURCES,
  SYSTEM_ME,
  SYSTEM_USERS,
  SYSTEM_WORKSPACES,
  systemWorkspaceDetail,
} from './fixtures/system';
import { NO_SYSTEM_SUMMARY, SOURCE_LIST, SYSTEM_SUMMARY } from './fixtures/sources';
import { FIXTURE_NOW, fixtureId, ID_PREFIX } from './fixtures/workspace';
import { ME } from './fixtures/workspace';
import { TEST_ME, TEST_WORKSPACE_ID } from './workspace';

/** One state forced on every read: rows that never come, a busy hub, or a workspace with nothing. */
export type FakeMode = 'loading' | 'error' | 'empty';

/** A page of `rows` from the offset `cursor` names, with the next offset or null at the end. */
function paginate<T>(rows: readonly T[], cursor: string | undefined, limit: number) {
  const start = cursor ? Number.parseInt(cursor, 10) || 0 : 0;
  const end = start + limit;
  return { items: rows.slice(start, end), nextCursor: end < rows.length ? String(end) : null };
}

/** One page of `rows` with the count of all of them, as the hub's paged lists answer. */
function pageOfRows<T>(rows: readonly T[], { page, perPage }: { page: number; perPage: number }) {
  return { items: rows.slice((page - 1) * perPage, page * perPage), total: rows.length, page, perPage };
}

type SortValue = string | number | null;

/**
 * `rows` ordered by `sort` through the accessor of its field; without one they keep their order.
 * An empty value sorts as the largest (first when descending), or last either way for `nullsLast` fields.
 */
function sortRows<T, F extends string>(rows: readonly T[], sort: Sort<F> | undefined, by: Record<F, (row: T) => SortValue>, nullsLast: readonly F[] = []): T[] {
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
const withQuery = <S extends z.ZodType>(schema: S, params: URLSearchParams, answer: (query: z.infer<S>) => Response) =>
  parsed(schema, Object.fromEntries(params), answer);

/** A bounded list: the whole filtered list without `page`, else one page of it beside the list's other fields. */
function listAnswer<L extends { items: readonly unknown[] }>(list: L, rows: L['items'], query: { page?: number | undefined; perPage: number }) {
  if (query.page === undefined) return json(200, { ...list, items: rows });
  return json(200, { ...list, ...pageOfRows(rows, { page: query.page, perPage: query.perPage }) });
}

const has = <T,>(values: readonly T[] | undefined, value: T) => !values || values.includes(value);

/** The posts the fake classifier found matching the workspace's industry. */
const INDUSTRY_MATCHES = new Set<string>(ITEMS.filter((item) => item.industryMatch).map((item) => item.id));

function filterItems(query: ItemQuery) {
  const rows = ITEMS.filter(
    (item) =>
      has(query.channel, item.channel) &&
      (!query.sourceId || ITEM_SOURCE.get(item.id) === query.sourceId) &&
      (!query.topic || query.topic.some((topic) => item.topics?.includes(topic) ?? false)) &&
      (query.match !== 'industry' || INDUSTRY_MATCHES.has(item.id)) &&
      (!query.since || item.firstSeenAt >= query.since) &&
      matchesText([item.author, item.text], query.q ?? ''),
  );
  return pageOfRows(sortRows(rows, query.sort, { firstSeenAt: (item) => item.firstSeenAt, postedAt: (item) => item.postedAt ?? null }), query);
}

function filterLeads(leads: ReadonlyMap<string, LeadDetail>, query: LeadQuery): LeadPage {
  // The hub's order is kept from the fixtures; a write changes a lead in place, not its rank.
  const rows = LEADS.map((lead) => leads.get(lead.id)?.lead ?? lead).filter(
    (lead) =>
      (!query.status || lead.status === query.status) &&
      (query.minScore === undefined || (lead.score !== null && lead.score >= query.minScore)) &&
      (query.assignee === undefined ||
        (query.assignee === 'none' ? lead.assignee === null : lead.assignee === (query.assignee === 'me' ? ME : query.assignee))) &&
      (!query.channel || lead.item.channel === query.channel) &&
      (!query.since || lead.detectedAt >= query.since),
  );
  const sorted = query.sort === 'recent' ? rows.toSorted((a, b) => b.detectedAt.localeCompare(a.detectedAt) || b.id.localeCompare(a.id)) : rows;
  return paginate(sorted, query.cursor, query.limit);
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const fail = (status: number, code: ErrorCode, message: string) => json(status, { error: { code, message } });

/** Settles only when the read is cancelled: the screen stays in its loading state. */
function pending(signal: AbortSignal | null | undefined): Promise<never> {
  return new Promise((_, reject) => {
    if (signal?.aborted) reject(signal.reason);
    else signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
  });
}

/** What a fake hub holds for its lifetime: the leads its writes changed, and the request body. */
interface FakeState {
  leads: Map<string, LeadDetail>;
  body: unknown;
}

type Answer = (id: string, params: URLSearchParams, state: FakeState) => Response;

interface Route {
  /** `GET` when left out. */
  method?: 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  /** Path under `/w/:ws`; a `:id` segment is handed to the answers, any other `:name` matches anything. */
  path: string;
  full: Answer;
  empty: Answer;
}

/** A cursor page of leads with nothing in it. */
const EMPTY_PAGE = { items: [], nextCursor: null };

/** The fixture posts first read in the 24 hours after `since`, counted per hour and channel as the hub counts them. */
function itemActivity(since: string): ItemActivity {
  const from = Date.parse(since);
  const buckets = new Map<string, ItemActivity['buckets'][number]>();
  for (const item of ITEMS) {
    const hour = Math.floor((Date.parse(item.firstSeenAt) - from) / 3_600_000);
    if (hour < 0 || hour >= ITEM_ACTIVITY_HOURS) continue;
    const key = `${String(hour).padStart(2, '0')}-${item.channel}`;
    const bucket = buckets.get(key) ?? { hour, channel: item.channel, items: 0, matches: 0 };
    bucket.items += 1;
    if (INDUSTRY_MATCHES.has(item.id)) bucket.matches += 1;
    buckets.set(key, bucket);
  }
  return { since, buckets: [...buckets.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, bucket]) => bucket) };
}

/** What a paged list answers in a workspace with nothing, for the page it was asked. */
const emptyPage = (schema: z.ZodType<{ page: number; perPage: number }>) => (_id: string, params: URLSearchParams) =>
  withQuery(schema, params, ({ page, perPage }) => json(200, { items: [], total: 0, page, perPage }));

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
  change: (lead: Lead) => { lead: Partial<Lead>; kind: LeadEventKind } | string,
): Response {
  const detail = state.leads.get(id);
  if (!detail) return noLead();
  if (versionOf(state.body) !== detail.lead.version) return fail(409, 'CONFLICT', 'The lead changed since it was read.');
  const outcome = change(detail.lead);
  if (typeof outcome === 'string') return fail(409, 'CONFLICT', outcome);
  const at = new Date(Date.parse(detail.lead.updatedAt) + 60_000).toISOString();
  const lead: Lead = { ...detail.lead, ...outcome.lead, version: detail.lead.version + 1, updatedAt: at };
  state.leads.set(id, { lead, events: [...detail.events, { kind: outcome.kind, fromStatus: detail.lead.status, toStatus: lead.status, actor: ME, at }] });
  return json(200, lead);
}

const LEAD_WRITES: Route[] = [
  {
    method: 'POST',
    path: '/leads/:id/claim',
    full: (id, _, state) =>
      writeLead(state, id, (lead) =>
        lead.assignee !== null ? 'Someone else holds this lead.' : { lead: { assignee: ME, claimedAt: lead.updatedAt }, kind: 'claimed' },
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
      writeLead(state, id, (lead) => {
        if (!OPEN_STATUSES.includes(lead.status)) return `The draft of a ${lead.status} lead can no longer change.`;
        const text = (state.body as { text: string }).text;
        const draft = { text, model: lead.draft?.model ?? null, promptVersion: lead.draft?.promptVersion ?? null, draftedAt: lead.draft?.draftedAt ?? lead.updatedAt, editedBy: ME, editedAt: lead.updatedAt };
        return { lead: { draft, status: lead.status === 'detected' ? 'drafted' : lead.status, assignee: lead.assignee ?? ME }, kind: 'draft_edited' };
      }),
    empty: noLead,
  },
  {
    method: 'POST',
    path: '/leads/:id/decide',
    full: (id, _, state) =>
      writeLead(state, id, (lead) => {
        const body = state.body as { action: 'approve' | 'skip' | 'posted_manually'; accountId?: string; text?: string; kind?: SkipKind };
        if (body.action === 'skip') return { lead: { status: 'skipped', assignee: lead.assignee ?? ME, skipKind: body.kind ?? null }, kind: 'skipped' };
        const draft = lead.draft && body.text !== undefined ? { ...lead.draft, text: body.text, editedBy: ME, editedAt: lead.updatedAt } : lead.draft;
        if (body.action === 'posted_manually') {
          if (lead.status !== 'drafted' && lead.status !== 'pending_approval') return `A ${lead.status} lead cannot be marked posted by hand`;
          return { lead: { status: 'posted', draft, assignee: lead.assignee ?? ME, manualPost: { by: ME, at: lead.updatedAt } }, kind: 'posted_manually' };
        }
        return {
          lead: { status: 'approved', draft, assignee: lead.assignee ?? ME, approval: { accountId: body.accountId as never, by: ME, at: lead.updatedAt } },
          kind: 'approved',
        };
      }),
    empty: noLead,
  },
];

const noContent = () => new Response(null, { status: 204 });
const sourceExists = (id: string) => SOURCE_LIST.items.some((source) => source.id === id);
const noSource = () => fail(404, 'NOT_FOUND', 'No source with this id.');

/** The id the fake hub gives a source it creates. */
export const CREATED_SOURCE_ID = fixtureId(ID_PREFIX.source, 0xfff);
/** The run the fake hub starts for Run now. */
export const STARTED_RUN_ID = fixtureId(ID_PREFIX.run, 0xfff);

/** Replies nobody marked seen in the fixture workspace. */
export const UNSEEN_REPLY_COUNT = REPLIES.filter((reply) => reply.seenAt === null).length;

function filterOutreach(query: OutreachQuery) {
  const rows = OUTREACH_POSTS.filter((post) => has(query.state, post.state) && (!query.accountId || post.accountId === query.accountId));
  // Rows carry no approval time; the reserved slot stands in for it.
  const by = { createdAt: (post: OutreachPost) => post.notBefore, notBefore: (post: OutreachPost) => post.notBefore, finishedAt: (post: OutreachPost) => post.finishedAt };
  return pageOfRows(sortRows(rows, query.sort, by), query);
}

function filterReplies(params: URLSearchParams) {
  const query = ReplyQuery.parse(Object.fromEntries(params));
  const { items, nextCursor } = paginate(query.unseen ? REPLIES.filter((reply) => reply.seenAt === null) : REPLIES, query.cursor, query.limit);
  return { replies: items, nextCursor };
}

function filterSources(query: SourceQuery) {
  const rows = SOURCE_LIST.items.filter(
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

function filterAgents(query: AgentQuery) {
  const rows = AGENT_LIST.items.filter((agent) => has(query.status, agent.status) && (query.writes === undefined || agent.writes === query.writes));
  const by = { lastSeenAt: (agent: AgentSummary) => agent.lastSeenAt, createdAt: (agent: AgentSummary) => agent.createdAt, hostname: (agent: AgentSummary) => agent.hostname };
  return sortRows(rows, query.sort, by, ['lastSeenAt']);
}

function filterAccounts(query: SocialAccountQuery) {
  const now = new Date().toISOString();
  const rows = ACCOUNT_LIST.items.filter(
    (account) =>
      has(query.platform, account.platform) &&
      has(query.health, account.health.lockedUntil !== null && account.health.lockedUntil > now ? 'locked' : 'ready') &&
      (query.assigned === undefined || (account.assignment !== null) === query.assigned) &&
      matchesText([account.handle], query.q ?? ''),
  );
  return sortRows(rows, query.sort, { handle: (account) => account.handle, platform: (account) => account.platform });
}

function filterBudgets(query: OutreachBudgetQuery) {
  const rows = OUTREACH_BUDGETS.items.filter((budget) => has(query.platform, budget.platform));
  const by = { handle: (budget: OutreachBudget) => budget.handle, usedToday: (budget: OutreachBudget) => budget.usedToday, nextSlotAt: (budget: OutreachBudget) => budget.nextSlotAt };
  return sortRows(rows, query.sort, by, ['nextSlotAt']);
}

/** The workspace's members as `GET /members` reads them from better-auth's rows. */
const MEMBERS: Member[] = Member.array().parse(MEMBER_ROWS.members.map(({ id, userId, role, createdAt, user }) => ({ id, userId, role, createdAt, name: user.name, email: user.email })));

function filterMembers(query: MemberQuery) {
  const rows = MEMBERS.filter((member) => (!query.role || query.role.some((role) => member.role.split(',').includes(role))) && matchesText([member.name, member.email], query.q ?? ''));
  return pageOfRows(sortRows(rows, query.sort, { createdAt: (member) => member.createdAt, name: (member) => member.name.toLowerCase() }), query);
}

function filterInvitations(query: InvitationQuery) {
  // Expiry is measured on the fixture clock, as the screens are.
  const now = new Date(FIXTURE_NOW).toISOString();
  const pending = INVITATION_ROWS.filter((row) => row.status === 'pending' && row.expiresAt > now && (!query.role || query.role.some((role) => role === row.role)));
  const rows = Invitation.array().parse(pending.map(({ id, email, role, expiresAt }) => ({ id, email, role, expiresAt })));
  return pageOfRows(sortRows(rows, query.sort, { expiresAt: (row) => row.expiresAt }), query);
}

const noBudget = () => fail(404, 'NOT_FOUND', 'No social account with this id.');
/** A budget write as the hub answers it: `limits: null` puts the platform defaults back. */
function writeBudget(id: string, body: unknown): Response {
  const budget = OUTREACH_BUDGETS.items.find((row) => row.accountId === id);
  if (!budget) return noBudget();
  const input = WriteLimitsInput.parse(body);
  const { perHour, perDay, minGapMinutes, jitterMinutes } = DEFAULT_WRITE_LIMITS[budget.platform];
  const limits = input.limits ?? { perHour, perDay, minGapMinutes, jitterMinutes };
  return json(200, { ...budget, limits, custom: input.limits !== null, rampUp: input.rampUp ?? budget.rampUp });
}

const noUnknown = () => fail(404, 'NOT_FOUND', 'No write with an unknown outcome has this id.');
/** "Not posted" needs a check that found nothing after the last sign of life, else CONFLICT. */
function resolveUnknown(id: string, body: unknown): Response {
  const item = UNKNOWN_POSTS.items.find((row) => row.post.jobId === id);
  if (!item) return noUnknown();
  const input = ResolveUnknownInput.parse(body);
  if (input.outcome === 'not_posted') {
    return item.canMarkNotPosted ? json(200, { ...item.post, state: 'cancelled' }) : fail(409, 'CONFLICT', 'No check found the comment missing yet.');
  }
  return json(200, { ...item.post, state: 'posted', commentUrl: input.commentUrl ?? null });
}

const agentExists = (id: string) => AGENT_LIST.items.some((agent) => agent.id === id && agent.status !== 'revoked');
const noAgent = () => fail(404, 'NOT_FOUND', 'No agent with this id.');

/** The id the fake hub gives an account it creates, and the job a test read queues. */
export const CREATED_ACCOUNT_ID = fixtureId(ID_PREFIX.account, 0xfff);
export const TEST_READ_JOB_ID = fixtureId(ID_PREFIX.job, 0xfff);
const accountExists = (id: string) => ACCOUNT_LIST.items.some((account) => account.id === id);
const noAccount = () => fail(404, 'NOT_FOUND', 'No social account with this id.');
const toAccount = (answer: () => Response) => (id: string) => (accountExists(id) ? answer() : noAccount());

/**
 * A bulk assignment as the hub answers it, simplified: an account already on the agent is skipped,
 * an unknown one too, any other lands on the profile named after its platform.
 */
function bulkAssign(body: unknown, accounts: readonly SocialAccount[] = ACCOUNT_LIST.items): Response {
  const { accountIds, agentId } = body as { accountIds: string[]; agentId: string };
  if (!AGENT_LIST.items.some((agent) => agent.id === agentId && agent.status !== 'revoked')) return fail(400, 'BAD_INPUT', 'No active agent with that id in this workspace');
  const assigned: { accountId: string; profile: string }[] = [];
  const skipped: { accountId: string; reason: string }[] = [];
  for (const accountId of [...accountIds].sort()) {
    const account = accounts.find((a) => a.id === accountId);
    if (!account) skipped.push({ accountId, reason: 'not_found' });
    else if (account.assignment?.agentId === agentId) skipped.push({ accountId, reason: 'already_assigned' });
    else assigned.push({ accountId, profile: account.platform });
  }
  return json(200, { assigned, skipped });
}

/** A description naming software matches the catalog industry; any other one gets the new profile. The source it proposes is one the fixtures have as assigned by the system. */
const SUGGESTED_COMPANY = { name: 'Xưởng App Việt', summary: 'Làm app và phần mềm theo yêu cầu cho doanh nghiệp nhỏ.', services: ['App di động', 'Web quản lý'], area: 'TP.HCM', customers: ['Chủ cửa hàng', 'Startup'] };
const SUGGESTED_SOURCES = [{ channel: 'threads', action: 'search', params: { q: 'cần làm website', type: 'recent' }, why: 'Chủ shop hỏi giá làm app.' }];

/** The suggestion for a request: a link reads as a website (its own host), a description as itself. */
/** Keywords the fake model writes from the buyers' words; without them the industry's defaults apply. */
export const SUGGESTED_BUYER_KEYWORDS = ['cần làm app gấp', 'tìm người làm web'];
/** Exclude keywords the fake model writes from who is not a buyer. */
export const SUGGESTED_EXCLUDE_KEYWORDS = ['tuyển lập trình viên'];

type SuggestInput = { url?: string | undefined; description?: string | undefined; buyerWords?: string | undefined; notBuyers?: string | undefined };

function suggestionFor({ url, description, buyerWords, notBuyers }: SuggestInput) {
  const read = url
    ? { kind: 'website', url: new URL(/^https?:/.test(url) ? url : `https://${url}`).toString(), pages: 2, chars: 2400, problem: null }
    : { kind: 'description', url: null, pages: 0, chars: 0, problem: null };
  const rest = {
    company: SUGGESTED_COMPANY,
    read,
    sources: SUGGESTED_SOURCES,
    keywords: buyerWords ? SUGGESTED_BUYER_KEYWORDS : [],
    excludeKeywords: notBuyers ? SUGGESTED_EXCLUDE_KEYWORDS : [],
  };
  return url || /app|phần mềm|software/i.test(description ?? '')
    ? { match: INDUSTRY, proposal: null, reason: 'Mô tả nói về làm phần mềm theo yêu cầu.', ...rest }
    : { match: null, proposal: INDUSTRY_PROPOSAL, reason: 'Chưa có ngành nào khớp với mô tả.', ...rest };
}

/** The hub's stream for a request: the steps, the card as it is written, then the suggestion. */
function suggestEventsFor(input: SuggestInput): unknown[] {
  const suggestion = suggestionFor(input);
  const reading = input.url ? [{ type: 'reading', kind: 'website', host: new URL(suggestion.read.url!).host }, { type: 'read', read: suggestion.read }] : [];
  return [
    ...reading,
    { type: 'thinking' },
    { type: 'draft', stage: 'company', company: { name: SUGGESTED_COMPANY.name } },
    { type: 'draft', stage: 'industry', company: SUGGESTED_COMPANY },
    { type: 'done', suggestion },
  ];
}

/** A `text/event-stream` answer carrying `events` as `data` lines, with a keep-alive comment first. */
export function eventStream(events: readonly unknown[]): Response {
  const text = `: keep-alive\n\n${events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('')}`;
  return new Response(text, { status: 200, headers: { 'content-type': 'text/event-stream; charset=utf-8' } });
}

/** The lead settings after a new industry: its id, pending, and the saved keywords kept. */
const createdSettings = (profile: IndustryProfile) => ({
  ...LEAD_SETTINGS,
  industryId: CREATED_INDUSTRY_ID,
  industry: { id: CREATED_INDUSTRY_ID, ...profile, status: 'approved' },
  updatedAt: new Date().toISOString(),
});

/** What the hub stores for `input`: left-out fields keep `savedExcludes` and the saved link and language. */
function savedLeadSettings({ siteUrl, language, excludeKeywords, ...input }: LeadSettingsInput, savedExcludes: readonly string[]) {
  return {
    ...input,
    excludeKeywords: excludeKeywords ?? savedExcludes,
    siteUrl: siteUrl === undefined ? LEAD_SETTINGS.siteUrl : siteUrl,
    language: language ?? LEAD_SETTINGS.language,
    industry: input.industryId === INDUSTRY.id ? INDUSTRY : null,
    updatedAt: new Date().toISOString(),
  };
}

/** `answer` with the body parsed by `schema`, or the hub's 400 when it does not fit. */
function parsed<S extends z.ZodType>(schema: S, body: unknown, answer: (input: z.infer<S>) => Response): Response {
  const input = schema.safeParse(body);
  return input.success ? answer(input.data) : fail(400, 'BAD_INPUT', input.error.issues[0]?.message ?? 'Bad input.');
}

export const CREATED_LLM_PROVIDER_ID = fixtureId(ID_PREFIX.llm, 0xfff);
export const LINK_CODE = 'K7P2QX';
const LLM_PROVIDER_ID_OLLAMA = LLM_PROVIDERS.items[0]?.id;
const llmExists = (id: string) => LLM_PROVIDERS.items.some((provider) => provider.id === id);
const noLlm = () => fail(404, 'NOT_FOUND', 'No LLM provider with this id.');
const noRun = () => fail(404, 'NOT_FOUND', 'No suggestion is running or recently ended');

function deleteAnswer(body: unknown): Response {
  return parsed(DeleteWorkspaceRequest, body, ({ name }) => {
    if (name !== WORKSPACE_SETTINGS.name) return fail(400, 'NAME_MISMATCH', 'The name does not match the workspace');
    return noContent();
  });
}

const SETTINGS_ROUTES: Route[] = [
  { path: '/settings/workspace', full: () => json(200, WORKSPACE_SETTINGS), empty: () => json(200, WORKSPACE_SETTINGS) },
  {
    method: 'PATCH',
    path: '/settings/workspace',
    full: (_id, _params, { body }) => parsed(WorkspaceSettingsPatch, body, (patch) => json(200, { ...WORKSPACE_SETTINGS, ...patch, updatedAt: new Date().toISOString() })),
    empty: (_id, _params, { body }) => parsed(WorkspaceSettingsPatch, body, (patch) => json(200, { ...WORKSPACE_SETTINGS, ...patch })),
  },
  {
    method: 'POST',
    path: '/delete',
    full: (_id, _params, { body }) => deleteAnswer(body),
    empty: (_id, _params, { body }) => deleteAnswer(body),
  },
  { path: '/settings/outreach', full: () => json(200, OUTREACH_SETTINGS), empty: () => json(200, { ...OUTREACH_SETTINGS, autoPost: { enabled: false, threshold: 0.85, accounts: [] }, tosAcceptedBy: null, tosAcceptedAt: null, updatedAt: null }) },
  {
    method: 'PUT',
    path: '/settings/outreach',
    full: (_id, _params, { body }) =>
      parsed(OutreachSettingsInput, body, ({ activeHours, autoPost }) => json(200, { ...OUTREACH_SETTINGS, activeHours, autoPost, updatedAt: new Date().toISOString() })),
    empty: (_id, _params, { body }) =>
      parsed(OutreachSettingsInput, body, ({ activeHours, autoPost, acceptTos }) =>
        autoPost.enabled && !acceptTos
          ? fail(400, 'BAD_INPUT', 'Accept the terms before turning auto-post on.')
          : json(200, { activeHours, autoPost, tosAcceptedBy: acceptTos ? ME : null, tosAcceptedAt: acceptTos ? new Date().toISOString() : null, updatedAt: new Date().toISOString() }),
      ),
  },
  { path: '/topics', full: () => json(200, LEAD_SETTINGS), empty: () => json(200, { ...LEAD_SETTINGS, keywords: [], excludeKeywords: [], assignmentRules: [], updatedAt: null }) },
  {
    method: 'PUT',
    path: '/topics',
    full: (_id, _params, { body }) => parsed(LeadSettingsInput, body, (input) => json(200, savedLeadSettings(input, LEAD_SETTINGS.excludeKeywords))),
    empty: (_id, _params, { body }) => parsed(LeadSettingsInput, body, (input) => json(200, savedLeadSettings(input, []))),
  },
  { path: '/topics/exclusions', full: () => json(200, LEAD_EXCLUSION_COUNTS), empty: () => json(200, { windowHours: LEAD_SETTINGS.staleAfterHours, items: [] }) },
  {
    method: 'POST',
    path: '/industries/suggest',
    full: (_id, _params, { body }) => parsed(SuggestIndustryRequest, body, (input) => json(200, suggestionFor(input))),
    empty: (_id, _params, { body }) => parsed(SuggestIndustryRequest, body, (input) => json(200, suggestionFor(input))),
  },
  {
    method: 'POST',
    path: '/industries/suggest/stream',
    full: (_id, _params, { body }) => parsed(SuggestIndustryRequest, body, (input) => eventStream(suggestEventsFor(input))),
    empty: (_id, _params, { body }) => parsed(SuggestIndustryRequest, body, (input) => eventStream(suggestEventsFor(input))),
  },
  // No run to read again: tests that drop a stream answer this route themselves.
  { path: '/industries/suggest/stream', full: () => noRun(), empty: () => noRun() },
  {
    method: 'POST',
    path: '/industries',
    full: (_id, _params, { body }) => parsed(CreateIndustryRequest, body, ({ profile }) => json(201, createdSettings(profile))),
    empty: (_id, _params, { body }) => parsed(CreateIndustryRequest, body, ({ profile }) => json(201, createdSettings(profile))),
  },
  {
    path: '/llm/providers',
    full: (_id, params) =>
      withQuery(LlmProviderQuery, params, (query) => {
        const rows = LLM_PROVIDERS.items.filter((provider) => has(query.kind, provider.kind));
        return listAnswer(LLM_PROVIDERS, sortRows(rows, query.sort, { createdAt: (row) => row.createdAt, name: (row) => row.name }), query);
      }),
    empty: (_id, params) => withQuery(LlmProviderQuery, params, (query) => listAnswer({ items: [] }, [], query)),
  },
  {
    method: 'POST',
    path: '/llm/providers',
    full: (_id, _params, { body }) =>
      parsed(CreateLlmProviderInput, body, ({ apiKey, baseUrl, ...rest }) => {
        const at = new Date().toISOString();
        const keyLast4 = apiKey && apiKey.length >= 8 ? apiKey.slice(-4) : null;
        return json(201, { id: CREATED_LLM_PROVIDER_ID, ...rest, baseUrl: baseUrl ?? null, keyLast4, hasKey: apiKey !== undefined, createdAt: at, updatedAt: at });
      }),
    empty: noLlm,
  },
  {
    method: 'PATCH',
    path: '/llm/providers/:id',
    full: (id, _params, { body }) =>
      parsed(UpdateLlmProviderInput, body, ({ apiKey, ...patch }) => {
        const provider = LLM_PROVIDERS.items.find((row) => row.id === id);
        if (!provider) return noLlm();
        const key = apiKey === undefined ? { keyLast4: provider.keyLast4, hasKey: provider.hasKey } : { keyLast4: apiKey ? apiKey.slice(-4) : null, hasKey: apiKey !== null };
        return json(200, { ...provider, ...patch, ...key, updatedAt: new Date().toISOString() });
      }),
    empty: noLlm,
  },
  { method: 'DELETE', path: '/llm/providers/:id', full: (id) => (llmExists(id) ? noContent() : noLlm()), empty: noLlm },
  {
    method: 'POST',
    path: '/llm/providers/:id/test',
    full: (id) =>
      id === LLM_PROVIDER_ID_OLLAMA
        ? json(200, { ok: true, latencyMs: 840, errorCode: null, message: null })
        : llmExists(id)
          ? json(200, { ok: false, latencyMs: 120, errorCode: 'UPSTREAM_BROKEN', message: 'The provider refused the key.' })
          : noLlm(),
    empty: noLlm,
  },
  { path: '/llm/routing', full: () => json(200, LLM_ROUTING), empty: () => json(200, { routes: { classify: null, detect: null, score: null, draft: null, suggest_industry: null }, hubModels: { classify: null, detect: null, score: null, draft: null, suggest_industry: null } }) },
  {
    method: 'PUT',
    path: '/llm/routing',
    full: (_id, _params, { body }) => parsed(LlmRoutingInput, body, ({ routes }) => json(200, { routes, hubModels: LLM_ROUTING.hubModels })),
    empty: (_id, _params, { body }) => parsed(LlmRoutingInput, body, ({ routes }) => json(200, { routes, hubModels: { classify: null, detect: null, score: null, draft: null, suggest_industry: null } })),
  },
  { path: '/integrations/telegram', full: () => json(200, TELEGRAM_INTEGRATION), empty: () => json(200, TELEGRAM_NONE) },
  {
    method: 'PUT',
    path: '/integrations/telegram',
    full: (_id, _params, { body }) =>
      parsed(PutTelegramIntegration, body, ({ token }) =>
        json(200, { ...TELEGRAM_INTEGRATION, botId: token.split(':')[0], tokenLast4: token.slice(-4), updatedAt: new Date().toISOString() }),
      ),
    empty: (_id, _params, { body }) =>
      parsed(PutTelegramIntegration, body, ({ token }) =>
        json(200, { ...TELEGRAM_INTEGRATION, botId: token.split(':')[0], tokenLast4: token.slice(-4), updatedAt: new Date().toISOString() }),
      ),
  },
  { method: 'DELETE', path: '/integrations/telegram', full: noContent, empty: noContent },
  { path: '/integrations/discord', full: () => json(200, DISCORD_INTEGRATION), empty: () => json(200, DISCORD_NONE) },
  {
    method: 'PUT',
    path: '/integrations/discord',
    full: (_id, _params, { body }) =>
      parsed(PutDiscordIntegration, body, ({ token, guildId }) => json(200, { ...DISCORD_INTEGRATION, guildId, tokenLast4: token.slice(-4), updatedAt: new Date().toISOString() })),
    empty: (_id, _params, { body }) =>
      parsed(PutDiscordIntegration, body, ({ token, guildId }) => json(200, { ...DISCORD_INTEGRATION, guildId, tokenLast4: token.slice(-4), updatedAt: new Date().toISOString() })),
  },
  { method: 'DELETE', path: '/integrations/discord', full: noContent, empty: noContent },
  { path: '/integrations/zalo', full: () => json(200, ZALO_INTEGRATION), empty: () => json(200, ZALO_NONE) },
  {
    method: 'PUT',
    path: '/integrations/zalo',
    full: (_id, _params, { body }) =>
      parsed(PutZaloIntegration, body, ({ token }) =>
        json(200, { ...ZALO_INTEGRATION, botId: token.split(':')[0], status: 'ok', lastError: null, lastErrorCode: null, tokenLast4: token.slice(-4), updatedAt: new Date().toISOString() }),
      ),
    empty: (_id, _params, { body }) =>
      parsed(PutZaloIntegration, body, ({ token }) =>
        json(200, { ...ZALO_INTEGRATION, botId: token.split(':')[0], status: 'ok', lastError: null, lastErrorCode: null, tokenLast4: token.slice(-4), updatedAt: new Date().toISOString() }),
      ),
  },
  { method: 'DELETE', path: '/integrations/zalo', full: noContent, empty: noContent },
  {
    path: '/me/links',
    full: () => json(200, MEMBER_LINKS),
    empty: () => json(200, { items: [], telegram: { available: false, botUsername: null }, discord: { available: false, botUsername: null, guildName: null }, zalo: { available: false, botName: null } }),
  },
  {
    method: 'POST',
    path: '/me/links/codes',
    full: (_id, _params, { body }) =>
      parsed(CreateLinkCode, body, ({ channel }) =>
        json(201, {
          channel,
          code: LINK_CODE,
          expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
          deepLink: channel === 'telegram' ? `https://t.me/${MEMBER_LINKS.telegram.botUsername}?start=${LINK_CODE}` : null,
        }),
      ),
    empty: () => fail(400, 'BAD_INPUT', 'The workspace has no bot for this chat app.'),
  },
  { method: 'DELETE', path: '/me/links/:id', full: noContent, empty: noContent },
  {
    path: '/audit',
    full: (_id, params) =>
      withQuery(AuditQuery, params, (query) => {
        const rows = AUDIT_ENTRIES.filter(
          (entry) => has(query.action, entry.action) && (!query.from || entry.at >= query.from) && (!query.to || entry.at < query.to),
        );
        return json(200, pageOfRows(sortRows(rows, query.sort, { at: (entry) => entry.at }), query));
      }),
    empty: emptyPage(AuditQuery),
  },
];

const ROUTES: Route[] = [
  ...SETTINGS_ROUTES,
  {
    path: '/sources',
    full: (_id, params) => withQuery(SourceQuery, params, (query) => listAnswer(SOURCE_LIST, filterSources(query), query)),
    empty: (_id, params) => withQuery(SourceQuery, params, (query) => listAnswer(SOURCE_LIST, [], query)),
  },
  { path: '/sources/system-summary', full: () => json(200, SYSTEM_SUMMARY), empty: () => json(200, NO_SYSTEM_SUMMARY) },
  // The writes answer as the hub does but change nothing: a test reads what was sent from its spy.
  { method: 'POST', path: '/sources', full: () => json(201, { id: CREATED_SOURCE_ID }), empty: () => json(201, { id: CREATED_SOURCE_ID }) },
  { method: 'PATCH', path: '/sources/:id', full: (id) => (sourceExists(id) ? noContent() : noSource()), empty: noSource },
  { method: 'DELETE', path: '/sources/:id', full: (id) => (sourceExists(id) ? noContent() : noSource()), empty: noSource },
  { method: 'POST', path: '/sources/:id/run', full: (id) => (sourceExists(id) ? json(202, { runId: STARTED_RUN_ID }) : noSource()), empty: noSource },
  {
    path: '/sources/:id/runs',
    full: (id) => {
      const runs = [...SOURCE_RUNS].find(([key]) => key === id)?.[1];
      return runs ? json(200, runs) : fail(404, 'NOT_FOUND', 'No source with this id.');
    },
    empty: () => json(200, { items: [] }),
  },
  {
    path: '/items',
    full: (_, params) => withQuery(ItemQuery, params, (query) => json(200, filterItems(query))),
    empty: emptyPage(ItemQuery),
  },
  {
    path: '/items/activity',
    full: (_, params) => withQuery(ItemActivityQuery, params, ({ since }) => json(200, itemActivity(since))),
    empty: (_, params) => withQuery(ItemActivityQuery, params, ({ since }) => json(200, { since, buckets: [] })),
  },
  { path: '/items/matches', full: () => json(200, { industry: INDUSTRY_MATCHES.size }), empty: () => json(200, { industry: 0 }) },
  {
    path: '/items/:id/versions',
    full: (id) => {
      if (ITEM_VERSIONS.has(id)) return json(200, ITEM_VERSIONS.get(id));
      return ITEMS.some((item) => item.id === id) ? json(200, { items: [] }) : fail(404, 'NOT_FOUND', 'No item with this id.');
    },
    empty: () => fail(404, 'NOT_FOUND', 'No item with this id.'),
  },
  {
    path: '/leads',
    full: (_, params, state) => json(200, filterLeads(state.leads, LeadQuery.parse(Object.fromEntries(params)))),
    empty: () => json(200, EMPTY_PAGE),
  },
  {
    path: '/leads/counts',
    full: (_id, _params, state) => {
      const leads = LEADS.map((lead) => state.leads.get(lead.id)?.lead ?? lead);
      const posted = leads.filter((lead) => lead.status === 'posted' || lead.status === 'verified');
      return json(200, { total: leads.length, posted: posted.length, postedManually: posted.filter((lead) => lead.manualPost !== null).length });
    },
    empty: () => json(200, { total: 0, posted: 0, postedManually: 0 }),
  },
  {
    path: '/leads/:id',
    full: (id, _, state) => {
      const detail = state.leads.get(id);
      return detail ? json(200, detail) : noLead();
    },
    empty: noLead,
  },
  ...LEAD_WRITES,
  { path: '/post-accounts', full: () => json(200, POST_ACCOUNTS), empty: () => json(200, { items: [] }) },
  {
    path: '/agents',
    full: (_id, params) => withQuery(AgentQuery, params, (query) => listAnswer(AGENT_LIST, filterAgents(query), query)),
    empty: (_id, params) => withQuery(AgentQuery, params, (query) => listAnswer(AGENT_LIST, [], query)),
  },
  { method: 'POST', path: '/agents/enrollments', full: () => json(201, ENROLLMENT), empty: () => json(201, ENROLLMENT) },
  { method: 'POST', path: '/agents/cli-authorizations', full: () => json(201, CLI_AUTHORIZATION), empty: () => json(201, CLI_AUTHORIZATION) },
  { method: 'POST', path: '/agents/:id/revoke', full: (id) => (agentExists(id) ? noContent() : noAgent()), empty: noAgent },
  {
    method: 'DELETE',
    path: '/agents/:id',
    full: (id) => {
      const agent = AGENT_LIST.items.find((a) => a.id === id);
      if (!agent) return noAgent();
      return agent.status === 'revoked' ? noContent() : fail(409, 'CONFLICT', 'Revoke the agent before deleting it');
    },
    empty: noAgent,
  },
  { method: 'POST', path: '/agents/:id/rotate', full: (id) => (agentExists(id) ? noContent() : noAgent()), empty: noAgent },
  {
    path: '/agent-jobs',
    full: (_, params) =>
      withQuery(AgentJobQuery, params, (query) => {
        const rows = AGENT_JOBS.items.filter((job) => has(query.state, job.state) && has(query.kind, job.kind) && (!query.agentId || job.agentId === query.agentId));
        return json(200, pageOfRows(sortRows(rows, query.sort, { createdAt: (job) => job.createdAt, finishedAt: (job) => job.finishedAt }), query));
      }),
    empty: emptyPage(AgentJobQuery),
  },
  {
    path: '/accounts',
    full: (_id, params) => withQuery(SocialAccountQuery, params, (query) => listAnswer(ACCOUNT_LIST, filterAccounts(query), query)),
    empty: (_id, params) => withQuery(SocialAccountQuery, params, (query) => listAnswer(ACCOUNT_LIST, [], query)),
  },
  { method: 'POST', path: '/accounts', full: () => json(201, { id: CREATED_ACCOUNT_ID }), empty: () => json(201, { id: CREATED_ACCOUNT_ID }) },
  { method: 'POST', path: '/accounts/assignments', full: (_, __, { body }) => bulkAssign(body), empty: (_, __, { body }) => bulkAssign(body, []) },
  { method: 'PATCH', path: '/accounts/:id', full: toAccount(noContent), empty: noAccount },
  { method: 'DELETE', path: '/accounts/:id', full: toAccount(noContent), empty: noAccount },
  { method: 'POST', path: '/accounts/:id/unlock', full: toAccount(noContent), empty: noAccount },
  { method: 'PUT', path: '/accounts/:id/grants/:memberId', full: toAccount(noContent), empty: noAccount },
  { method: 'DELETE', path: '/accounts/:id/grants/:memberId', full: toAccount(noContent), empty: noAccount },
  { method: 'POST', path: '/accounts/:id/test-read', full: toAccount(() => json(201, { jobId: TEST_READ_JOB_ID })), empty: noAccount },
  { path: '/replies/unseen-count', full: () => json(200, { count: UNSEEN_REPLY_COUNT }), empty: () => json(200, { count: 0 }) },
  { path: '/replies', full: (_id, params) => json(200, filterReplies(params)), empty: () => json(200, { replies: [], nextCursor: null }) },
  {
    method: 'POST',
    path: '/replies/seen',
    full: (_id, _params, { body }) => {
      const input = MarkRepliesSeen.parse(body);
      const unseen = REPLIES.filter((reply) => reply.seenAt === null);
      const updated = 'ids' in input ? unseen.filter((reply) => input.ids.includes(reply.id)).length : unseen.filter((reply) => reply.firstSeenAt <= input.upTo).length;
      return json(200, { updated });
    },
    empty: () => json(200, { updated: 0 }),
  },
  { path: '/outreach', full: (_id, params) => withQuery(OutreachQuery, params, (query) => json(200, filterOutreach(query))), empty: emptyPage(OutreachQuery) },
  {
    path: '/outreach/budgets',
    full: (_id, params) => withQuery(OutreachBudgetQuery, params, (query) => listAnswer(OUTREACH_BUDGETS, filterBudgets(query), query)),
    empty: (_id, params) => withQuery(OutreachBudgetQuery, params, (query) => listAnswer({ items: [] }, [], query)),
  },
  {
    path: '/members',
    full: (_id, params) => withQuery(MemberQuery, params, (query) => json(200, filterMembers(query))),
    empty: emptyPage(MemberQuery),
  },
  {
    path: '/invitations',
    full: (_id, params) => withQuery(InvitationQuery, params, (query) => json(200, filterInvitations(query))),
    empty: emptyPage(InvitationQuery),
  },
  { method: 'PUT', path: '/outreach/budgets/:id', full: (id, _params, { body }) => writeBudget(id, body), empty: noBudget },
  { path: '/outreach/unknown', full: () => json(200, UNKNOWN_POSTS), empty: () => json(200, { items: [] }) },
  { method: 'POST', path: '/outreach/unknown/:id/resolve', full: (id, _params, { body }) => resolveUnknown(id, body), empty: noUnknown },
  {
    method: 'POST',
    path: '/outreach/unknown/:id/verify',
    full: (id) => (UNKNOWN_POSTS.items.some((row) => row.post.jobId === id) ? new Response(null, { status: 202 }) : noUnknown()),
    empty: noUnknown,
  },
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

const noSystemRow = () => fail(404, 'NOT_FOUND', 'Not found.');

/** A back-office list: the query parsed by its contract, a 400 like the hub's for anything else. */
function systemList<S extends z.ZodType>(schema: S, params: URLSearchParams, answer: (query: z.infer<S>) => unknown): Response {
  const query = schema.safeParse(Object.fromEntries(params));
  return query.success ? json(200, answer(query.data)) : fail(400, 'BAD_INPUT', query.error.issues[0]?.message ?? 'Bad query.');
}

const emptySystemPage = (query: { page: number; perPage: number }) => pageOfRows([], query);

/** `GET /api/system/*` as the hub answers a system admin; every write is left to the test. */
function systemAnswer(segments: readonly string[], params: URLSearchParams, empty: boolean): Response {
  const [first, id, sub] = segments;
  switch (first) {
    case 'me':
      return json(200, SYSTEM_ME);
    case 'signals':
      return json(200, SIGNAL_SNAPSHOT);
    case 'workspaces': {
      if (id) {
        const row = SYSTEM_WORKSPACES.find((w) => w.id === id);
        return row ? json(200, systemWorkspaceDetail(row)) : noSystemRow();
      }
      return systemList(SystemWorkspaceQuery, params, (q) => {
        if (empty) return emptySystemPage(q);
        const rows = SYSTEM_WORKSPACES.filter(
          (w) =>
            (!q.state || (q.state === 'deleted') === (w.deletedAt !== null)) &&
            (!q.industryId || w.industry?.id === q.industryId) &&
            matchesText([w.name, w.slug], q.q ?? ''),
        );
        return pageOfRows(sortRows(rows, q.sort, { createdAt: (w) => w.createdAt, name: (w) => w.name.toLowerCase() }), q);
      });
    }
    case 'users':
      return systemList(SystemUserQuery, params, (q) => {
        if (empty) return emptySystemPage(q);
        const rows = SYSTEM_USERS.filter((u) => matchesText([u.email, u.name], q.q ?? ''));
        return pageOfRows(sortRows(rows, q.sort, { createdAt: (u) => u.createdAt, email: (u) => u.email }), q);
      });
    case 'industries': {
      if (id) {
        const row = SYSTEM_INDUSTRIES.find((i) => i.id === id);
        if (!row) return noSystemRow();
        if (!sub) return json(200, row);
        if (sub !== 'sources') return noSystemRow();
        return systemList(SystemIndustrySourceQuery, params, (q) => {
          if (empty) return emptySystemPage(q);
          const rows = SYSTEM_INDUSTRY_SOURCES.filter((s) => s.industryId === id && (q.enabled === undefined || s.enabled === q.enabled) && (!q.channel || s.channel === q.channel));
          return pageOfRows(sortRows(rows, q.sort, { createdAt: (s) => s.createdAt, channel: (s) => s.channel }), q);
        });
      }
      return systemList(SystemIndustryQuery, params, (q) => {
        if (empty) return emptySystemPage(q);
        // The list rows leave the profile out and carry the coverage.
        const rows = SYSTEM_INDUSTRIES.filter((i) => (!q.status || i.status === q.status) && matchesText([i.nameVi, i.nameEn], q.q ?? '')).map(
          ({ leadDefinition: _l, scoreCriteria: _s, defaultKeywords: _k, defaultExcludeKeywords: _e, defaultServiceProfile: _p, ...row }) => ({
            ...row,
            coverage: SYSTEM_INDUSTRY_COVERAGE[row.id] ?? NO_INDUSTRY_COVERAGE,
          }),
        );
        return pageOfRows(sortRows(rows, q.sort, { createdAt: (i) => i.createdAt, nameVi: (i) => i.nameVi }), q);
      });
    }
    case 'pool-feeds':
      return systemList(PoolFeedQuery, params, (q) => {
        if (empty) return emptySystemPage(q);
        const rows = POOL_FEEDS.filter((f) => !q.industryId || f.industryIds.includes(q.industryId));
        return pageOfRows(sortRows(rows, q.sort, { nextRunAt: (f) => f.nextRunAt, postCount: (f) => f.postCount }), q);
      });
    case 'group-discovery': {
      if (id === 'searches') {
        return systemList(SystemGroupSearchQuery, params, (q) => ({
          days: 7,
          items: empty ? [] : GROUP_SEARCHES.filter((s) => !q.industryId || s.industryId === q.industryId),
        }));
      }
      if (id) return fail(404, 'NOT_FOUND', `No fake route for /system/${segments.join('/')}`);
      return systemList(SystemGroupCandidateQuery, params, (q) => {
        if (empty) return emptySystemPage(q);
        const rows = GROUP_CANDIDATES.filter(
          (c) => (!q.industryId || c.scores.some((s) => s.industryId === q.industryId)) && (!q.state || c.state === q.state),
        );
        return pageOfRows(sortRows(rows, q.sort, { createdAt: (c) => c.createdAt }), q);
      });
    }
    case 'audit':
      return systemList(SystemAuditQuery, params, (q) => {
        if (empty) return emptySystemPage(q);
        const rows = SYSTEM_AUDIT.filter(
          (e) =>
            (!q.workspaceId || e.workspaceId === q.workspaceId) &&
            (!q.scope || (q.scope === 'system') === (e.workspaceId === null)) &&
            has(q.action, e.action) &&
            (!q.actorType || e.actorType === q.actorType),
        );
        return pageOfRows(sortRows(rows, q.sort, { at: (e) => e.at }), q);
      });
    default:
      return fail(404, 'NOT_FOUND', `No fake route for /system/${segments.join('/')}`);
  }
}

/**
 * The hub's reads answered from the fixtures over real `Response`s, with its filters, order, cursor
 * pages and error bodies, so the screens run through the same hub client as against `/api`.
 * `mode` forces one state on every read.
 */
export function createFakeFetcher(mode: FakeMode | null = null): HubFetcher {
  // Each fake hub starts from the fixtures and keeps its own lead writes.
  const leads = new Map(LEAD_DETAILS);
  return async (path, init) => {
    if (mode === 'loading') return pending(init?.signal);
    if (mode === 'error') return fail(503, 'BUSY', 'The hub is busy; try again in a moment.');
    const url = new URL(path, 'http://hub.invalid');
    if (url.pathname === '/me') return json(200, TEST_ME);
    if (url.pathname === '/auth/organization/list-members') {
      return url.searchParams.get('organizationId') === TEST_WORKSPACE_ID ? json(200, MEMBER_ROWS) : fail(403, 'FORBIDDEN', 'You are not a member of this workspace.');
    }
    if (url.pathname === '/auth/organization/list-invitations') {
      if (url.searchParams.get('organizationId') !== TEST_WORKSPACE_ID) return fail(403, 'FORBIDDEN', 'You are not a member of this workspace.');
      return json(200, mode === 'empty' ? [] : INVITATION_ROWS);
    }
    if (url.pathname.startsWith('/system/') && (init?.method ?? 'GET') === 'GET') {
      return systemAnswer(url.pathname.split('/').slice(2).map(decodeURIComponent), url.searchParams, mode === 'empty');
    }
    const [, w, ws, ...segments] = url.pathname.split('/');
    if (w !== 'w' || !ws) return fail(404, 'NOT_FOUND', `No fake route for ${path}`);
    if (decodeURIComponent(ws) !== TEST_WORKSPACE_ID) return fail(403, 'FORBIDDEN', 'You are not a member of this workspace.');
    const method = init?.method ?? 'GET';
    for (const route of ROUTES) {
      if ((route.method ?? 'GET') !== method) continue;
      const id = matchRoute(route.path, segments);
      if (id !== null) {
        const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : null;
        return (mode === 'empty' ? route.empty : route.full)(id, url.searchParams, { leads, body });
      }
    }
    return fail(404, 'NOT_FOUND', `No fake route for ${path}`);
  };
}
