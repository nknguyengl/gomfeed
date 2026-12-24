import {
  AgentJobQuery,
  CreateApiKeyInput,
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
  Invitation,
  Member,
  type OutreachBudget,
  type OutreachPost,
  type IndustryProfile,
  ItemQuery,
  type SocialAccount,
  MarkRepliesSeen,
  OutreachQuery,
  ReplyQuery,
  ResolveUnknownInput,
  SuggestIndustryRequest,
  WriteLimitsInput,
} from '@gomfeed/contracts';
import type { z } from 'zod';

import { type FakeMode, type FakeRoute as Route, createDataFetcher, fail, has, json, listAnswer, pageOfRows, paginate, parsed, sortRows, withQuery } from '@/data/fake/data-fetcher';
import type { HubFetcher } from '@/data/hub/fetcher';
import { matchesText } from '@/lib/text-match';

import { ACCOUNT_LIST } from './fixtures/accounts';
import { AGENT_JOBS, CLI_AUTHORIZATION, ENROLLMENT } from './fixtures/agent-jobs';
import { AGENT_LIST } from './fixtures/agents';
import { GROUP_CANDIDATES, GROUP_SEARCHES } from './fixtures/discovery';
import { ITEM_SOURCE, ITEM_VERSIONS, ITEMS } from './fixtures/items';
import { LEAD_DETAILS } from './fixtures/leads';
import { MEMBER_ROWS, POST_ACCOUNTS } from './fixtures/members';
import { OUTREACH_BUDGETS, OUTREACH_POSTS, UNKNOWN_POSTS } from './fixtures/outreach';
import { REPLIES } from './fixtures/replies';
import { SIGNAL_SNAPSHOT } from './fixtures/signals';
import {
  API_KEYS,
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
import { SOURCE_LIST, SYSTEM_SUMMARY } from './fixtures/sources';
import { FIXTURE_NOW, fixtureId, ID_PREFIX } from './fixtures/workspace';
import { ME } from './fixtures/workspace';
import { TEST_ME, TEST_WORKSPACE_ID } from './workspace';

export type { FakeMode };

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

/** What a paged list answers in a workspace with nothing, for the page it was asked. */
const emptyPage = (schema: z.ZodType<{ page: number; perPage: number }>) => (_id: string, params: URLSearchParams) =>
  withQuery(schema, params, ({ page, perPage }) => json(200, { items: [], total: 0, page, perPage }));

const noContent = () => new Response(null, { status: 204 });

/** The key a created API key is answered with, made up: the only answer that holds one. */
export const FAKE_API_KEY = `gfk_${'a1'.repeat(16)}_${'0f'.repeat(32)}`;
const createdApiKey: Route['full'] = (_id, _params, { body }) =>
  parsed(CreateApiKeyInput, body, ({ name, scopes, expiresInDays }) => {
    const expiresAt = expiresInDays === null ? null : new Date(FIXTURE_NOW + expiresInDays * 86_400_000).toISOString();
    return json(201, { key: { ...API_KEYS[0], name, scopes, expiresAt, lastUsedAt: null }, secret: FAKE_API_KEY });
  });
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
  { path: '/api-keys', full: () => json(200, { items: API_KEYS }), empty: () => json(200, { items: [] }) },
  { method: 'POST', path: '/api-keys', full: createdApiKey, empty: createdApiKey },
  { method: 'DELETE', path: '/api-keys/:id', full: (id) => (API_KEYS.some((key) => key.id === id) ? noContent() : fail(404, 'NOT_FOUND', 'No such API key')), empty: () => fail(404, 'NOT_FOUND', 'No such API key') },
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
  // The writes answer as the hub does but change nothing: a test reads what was sent from its spy.
  { method: 'POST', path: '/sources', full: () => json(201, { id: CREATED_SOURCE_ID }), empty: () => json(201, { id: CREATED_SOURCE_ID }) },
  { method: 'PATCH', path: '/sources/:id', full: (id) => (sourceExists(id) ? noContent() : noSource()), empty: noSource },
  { method: 'DELETE', path: '/sources/:id', full: (id) => (sourceExists(id) ? noContent() : noSource()), empty: noSource },
  { method: 'POST', path: '/sources/:id/run', full: (id) => (sourceExists(id) ? json(202, { runId: STARTED_RUN_ID }) : noSource()), empty: noSource },
  {
    path: '/items',
    full: (_, params) => withQuery(ItemQuery, params, (query) => json(200, filterItems(query))),
    empty: emptyPage(ItemQuery),
  },
  {
    path: '/items/:id/versions',
    full: (id) => {
      if (ITEM_VERSIONS.has(id)) return json(200, ITEM_VERSIONS.get(id));
      return ITEMS.some((item) => item.id === id) ? json(200, { items: [] }) : fail(404, 'NOT_FOUND', 'No item with this id.');
    },
    empty: () => fail(404, 'NOT_FOUND', 'No item with this id.'),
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
  { method: 'POST', path: '/agents/:id/end-rest', full: (id) => (agentExists(id) ? noContent() : noAgent()), empty: noAgent },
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
  { method: 'POST', path: '/accounts', full: () => json(201, { id: CREATED_ACCOUNT_ID }), empty: () => json(201, { id: CREATED_ACCOUNT_ID }) },
  { method: 'POST', path: '/accounts/assignments', full: (_, __, { body }) => bulkAssign(body), empty: (_, __, { body }) => bulkAssign(body, []) },
  { method: 'PATCH', path: '/accounts/:id', full: toAccount(noContent), empty: noAccount },
  { method: 'DELETE', path: '/accounts/:id', full: toAccount(noContent), empty: noAccount },
  { method: 'POST', path: '/accounts/:id/unlock', full: toAccount(noContent), empty: noAccount },
  { method: 'PUT', path: '/accounts/:id/grants/:memberId', full: toAccount(noContent), empty: noAccount },
  { method: 'DELETE', path: '/accounts/:id/grants/:memberId', full: toAccount(noContent), empty: noAccount },
  { method: 'POST', path: '/accounts/:id/test-read', full: toAccount(() => json(201, { jobId: TEST_READ_JOB_ID })), empty: noAccount },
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

/** The routes only the tests ask: the better-auth invitations and the back office; null for any other path. */
function testOnlyAnswer(path: string, init: RequestInit | undefined, empty: boolean): Response | null {
  const url = new URL(path, 'http://hub.invalid');
  if (url.pathname === '/auth/organization/list-invitations') {
    if (url.searchParams.get('organizationId') !== TEST_WORKSPACE_ID) return fail(403, 'FORBIDDEN', 'You are not a member of this workspace.');
    return json(200, empty ? [] : INVITATION_ROWS);
  }
  if (url.pathname.startsWith('/system/') && (init?.method ?? 'GET') === 'GET') {
    return systemAnswer(url.pathname.split('/').slice(2).map(decodeURIComponent), url.searchParams, empty);
  }
  return null;
}

/**
 * The hub's reads answered from the fixtures (see `createDataFetcher`). `mode` forces one state on
 * every read.
 */
export function createFakeFetcher(mode: FakeMode | null = null): HubFetcher {
  // Each fake hub starts from the fixtures and keeps its own lead writes, a minute after the lead's last change.
  const hub = createDataFetcher(
    {
      workspaceId: TEST_WORKSPACE_ID,
      me: TEST_ME,
      memberId: ME,
      members: MEMBER_ROWS,
      postAccounts: POST_ACCOUNTS,
      leads: new Map(LEAD_DETAILS),
      items: ITEMS,
      sources: SOURCE_LIST,
      sourceRuns: SOURCE_RUNS,
      systemSummary: SYSTEM_SUMMARY,
      agents: AGENT_LIST,
      accounts: ACCOUNT_LIST,
      unseenReplies: UNSEEN_REPLY_COUNT,
    },
    (lead) => new Date(Date.parse(lead.updatedAt) + 60_000).toISOString(),
    { mode, routes: ROUTES },
  );
  return async (path, init) => (mode === 'loading' || mode === 'error' ? null : testOnlyAnswer(path, init, mode === 'empty')) ?? hub(path, init);
}
