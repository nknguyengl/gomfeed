import {
  ApiKey,
  AuditEntry,
  DiscordIntegration,
  Industry,
  IndustryProfile,
  LeadExclusionCounts,
  LeadSettings,
  LlmProviderList,
  LlmRouting,
  MemberLinkList,
  OutreachSettings,
  TelegramIntegration,
  ZaloIntegration,
  WorkspaceSettings,
} from '@gomfeed/contracts';

import type { InvitationRow } from '@/data/hub/members';
import { TEST_WORKSPACE_ID } from '@/test/workspace';

import { ACCOUNT_ID } from './accounts';
import { TEAMMATE_NAME } from './members';
import { SOURCE_ID } from './sources';
import { ago, ahead, fixtureId, ID_PREFIX, ME, TEAMMATE } from './workspace';

export const WORKSPACE_SETTINGS: WorkspaceSettings = WorkspaceSettings.parse({
  id: TEST_WORKSPACE_ID,
  name: 'Gomfeed Studio',
  slug: 'gomfeed-studio',
  timezone: 'Asia/Ho_Chi_Minh',
  updatedAt: ago(60 * 24 * 3),
});

/** An approved industry of the shared catalog: software made to order. */
export const INDUSTRY: Industry = Industry.parse({
  id: '0193a000-0000-7000-8000-000000000e01',
  nameVi: 'Phát triển phần mềm theo yêu cầu',
  nameEn: 'Custom software development',
  leadDefinition: 'A business or person who wants an app, a website or a system built for them.',
  scoreCriteria: {
    realClient: 'The author needs the software for their own business.',
    budgetOrDeadline: 'A budget or a launch date.',
    serviceMatch: 'Web, mobile or ERP/CRM work.',
    detail: 'Features, platforms or users are described.',
  },
  defaultKeywords: ['làm app', 'thuê dev'],
  defaultExcludeKeywords: ['tuyển dev', 'nhận làm app'],
  defaultServiceProfile: { services: ['Web app', 'Mobile app'], tone: 'Lịch sự, 2–4 câu.', notes: '' },
  status: 'approved',
});

/** A profile the suggester writes for a workspace no catalog industry fits: wedding photography. */
export const INDUSTRY_PROPOSAL: IndustryProfile = IndustryProfile.parse({
  nameVi: 'Chụp ảnh cưới',
  nameEn: 'Wedding photography',
  leadDefinition: 'A couple or their family looking for a photographer for the wedding or the pre-wedding shoot.',
  scoreCriteria: {
    realClient: 'The author or their partner is getting married.',
    budgetOrDeadline: 'A budget or the wedding date.',
    serviceMatch: 'Wedding, pre-wedding or engagement photos.',
    detail: 'Place, style or number of guests is described.',
  },
  defaultKeywords: ['chụp ảnh cưới', 'pre-wedding'],
  defaultExcludeKeywords: ['studio nhận chụp'],
  defaultServiceProfile: { services: ['Ảnh cưới', 'Ảnh pre-wedding'], tone: 'Thân thiện, 2–3 câu.', notes: '' },
});

/** The id the hub gives the proposal above. */
export const CREATED_INDUSTRY_ID = '0193a000-0000-7000-8000-000000000e02';

/** Saved settings: the industry above, two keywords, one rule sending a Facebook group to the teammate. */
export const LEAD_SETTINGS: LeadSettings = LeadSettings.parse({
  industryId: INDUSTRY.id,
  industry: INDUSTRY,
  keywords: ['làm app', 'thuê dev'],
  excludeKeywords: ['tuyển dev', 'nhận làm app'],
  minScore: 0.6,
  staleAfterHours: 72,
  language: 'vi',
  serviceProfile: {
    services: ['Web app', 'Mobile app', 'ERP/CRM'],
    tone: 'Xưng "mình/bên mình", lịch sự, 2–4 câu.',
    notes: '',
  },
  siteUrl: 'https://xuongapp.example.com/',
  assignmentRules: [{ sourceId: SOURCE_ID.facebookFreelance, memberId: TEAMMATE }],
  updatedAt: ago(60 * 24),
});

/** The saved exclude keywords: the first keeps 12 posts out of the last 72 hours, the second none. */
export const LEAD_EXCLUSION_COUNTS: LeadExclusionCounts = LeadExclusionCounts.parse({
  windowHours: 72,
  items: [
    { keyword: 'nhận làm app', posts: 0 },
    { keyword: 'tuyển dev', posts: 12 },
  ],
});

/** Auto-post on for Facebook, the ToS accepted by the owner. */
export const OUTREACH_SETTINGS: OutreachSettings = OutreachSettings.parse({
  activeHours: [8, 22],
  autoPost: { enabled: true, threshold: 0.85, accounts: [ACCOUNT_ID.facebookSales] },
  tosAcceptedBy: ME,
  tosAcceptedAt: ago(60 * 24 * 7),
  updatedAt: ago(60 * 24 * 7),
});

export const LLM_PROVIDER_ID = {
  ollama: fixtureId(ID_PREFIX.llm, 1),
  anthropic: fixtureId(ID_PREFIX.llm, 2),
} as const;

/** A local Ollama without a key, and Anthropic with one. */
export const LLM_PROVIDERS: LlmProviderList = LlmProviderList.parse({
  items: [
    {
      id: LLM_PROVIDER_ID.ollama,
      kind: 'ollama',
      name: 'Ollama trên máy',
      baseUrl: 'http://127.0.0.1:11434',
      model: 'qwen2.5:7b',
      keyLast4: null,
      hasKey: false,
      createdAt: ago(60 * 24 * 10),
      updatedAt: ago(60 * 24 * 10),
    },
    {
      id: LLM_PROVIDER_ID.anthropic,
      kind: 'anthropic',
      name: 'Anthropic',
      baseUrl: null,
      model: 'claude-opus-5-5',
      keyLast4: 'k9Qz',
      hasKey: true,
      createdAt: ago(60 * 24 * 5),
      updatedAt: ago(60 * 24 * 2),
    },
  ],
});

/** Drafting on Anthropic, the rest on the local model; the hub drafts on a larger model than the rest. */
export const LLM_ROUTING: LlmRouting = LlmRouting.parse({
  routes: { classify: LLM_PROVIDER_ID.ollama, detect: LLM_PROVIDER_ID.ollama, score: null, draft: LLM_PROVIDER_ID.anthropic },
  hubModels: { classify: 'qwen2.5:7b', detect: 'qwen2.5:7b', score: 'qwen2.5:7b', draft: 'qwen2.5:14b', suggest_industry: 'qwen2.5:7b' },
});

export const TELEGRAM_INTEGRATION: TelegramIntegration = TelegramIntegration.parse({
  configured: true,
  botId: '7012345678',
  botUsername: 'gomfeed_studio_bot',
  tokenLast4: 'x7Yw',
  status: 'ok',
  lastError: null,
  lastErrorCode: null,
  updatedAt: ago(60 * 24 * 4),
});

export const TELEGRAM_NONE: TelegramIntegration = TelegramIntegration.parse({
  configured: false,
  botId: null,
  botUsername: null,
  tokenLast4: null,
  status: null,
  lastError: null,
  lastErrorCode: null,
  updatedAt: null,
});

/** Saved, but the bot has not joined the server yet. */
export const DISCORD_INTEGRATION: DiscordIntegration = DiscordIntegration.parse({
  configured: true,
  status: 'no_guild',
  botUsername: 'Gomfeed',
  applicationId: '112233445566778899',
  guildId: '998877665544332211',
  guildName: null,
  tokenLast4: 'Ab3d',
  lastError: null,
  lastErrorCode: null,
  updatedAt: ago(60 * 5),
  inviteUrl: 'https://discord.com/oauth2/authorize?client_id=112233445566778899&scope=bot%20applications.commands&permissions=0',
});

export const DISCORD_NONE: DiscordIntegration = DiscordIntegration.parse({
  configured: false,
  status: null,
  botUsername: null,
  applicationId: null,
  guildId: null,
  guildName: null,
  tokenLast4: null,
  lastError: null,
  lastErrorCode: null,
  updatedAt: null,
  inviteUrl: null,
});

/** Over the free plan's monthly messages: Zalo refuses notices until the quota resets. */
export const ZALO_INTEGRATION: ZaloIntegration = ZaloIntegration.parse({
  configured: true,
  botId: '1234567890123456789',
  botName: 'Gomfeed Studio',
  tokenLast4: 'Zq8k',
  status: 'quota',
  lastError: 'Zalo 429: Too many requests',
  lastErrorCode: 'RATE_LIMITED',
  updatedAt: ago(60 * 24),
});

export const ZALO_NONE: ZaloIntegration = ZaloIntegration.parse({
  configured: false,
  botId: null,
  botName: null,
  tokenLast4: null,
  status: null,
  lastError: null,
  lastErrorCode: null,
  updatedAt: null,
});

/** Linked on Telegram; Discord's bot is saved but not usable for linking yet; Zalo can link. */
export const MEMBER_LINKS: MemberLinkList = MemberLinkList.parse({
  items: [{ channel: 'telegram', display: '@an_demo', linkedAt: ago(60 * 24 * 2), blocked: false }],
  telegram: { available: true, botUsername: 'gomfeed_studio_bot' },
  discord: { available: true, botUsername: 'Gomfeed', guildName: 'Gomfeed Studio' },
  zalo: { available: true, botName: 'Gomfeed Studio' },
});

/** One pending invitation, as better-auth lists it. */
export const INVITATION_ROWS: InvitationRow[] = [
  { id: fixtureId(ID_PREFIX.invitation, 1), email: 'mai@example.com', role: 'viewer', status: 'pending', expiresAt: ahead(60 * 24 * 2) },
  { id: fixtureId(ID_PREFIX.invitation, 2), email: 'old@example.com', role: 'member', status: 'accepted', expiresAt: ago(60 * 24) },
];

const auditEntry = (
  n: number,
  minutes: number,
  action: string,
  target: { id: string; name: string | null } | null,
  metadata: Record<string, unknown> = {},
  actor: 'user' | 'system' = 'user',
) => ({
  id: fixtureId(ID_PREFIX.audit, n),
  at: ago(minutes),
  actorType: actor,
  actorId: actor === 'user' ? ME : null,
  actorName: actor === 'user' ? 'Nguyễn Văn An' : null,
  action,
  target: target?.id ?? null,
  targetName: target?.name ?? null,
  metadata,
});

/**
 * Newest first: a role change, a settings change, a computer removed since, an action this web
 * build does not know yet, an invitation and the workspace's creation.
 */
export const AUDIT_ENTRIES: AuditEntry[] = AuditEntry.array().parse([
  auditEntry(1, 30, 'member.role_changed', { id: TEAMMATE, name: TEAMMATE_NAME }, { from: 'viewer', to: 'operator' }),
  auditEntry(2, 60 * 5, 'workspace.settings_updated', { id: TEST_WORKSPACE_ID, name: null }, { timezone: { from: 'Asia/Bangkok', to: 'Asia/Ho_Chi_Minh' } }),
  auditEntry(3, 60 * 8, 'agent.revoked', { id: fixtureId(ID_PREFIX.audit, 99), name: null }),
  auditEntry(4, 60 * 12, 'future.thing_done', null, { detail: 'x' }, 'system'),
  auditEntry(5, 60 * 24, 'member.invited', { id: fixtureId(ID_PREFIX.invitation, 1), name: 'mai@example.com' }, { role: 'viewer' }),
  auditEntry(6, 60 * 24 * 30, 'workspace.created', { id: TEST_WORKSPACE_ID, name: null }, { slug: 'gomfeed-studio' }, 'system'),
]);

/** The keys of the workspace as an owner sees them: two of their own, one expired, and a teammate's. */
export const API_KEYS: ApiKey[] = [
  { n: 1, name: 'Claude Code trên laptop', scopes: ['read', 'draft'], mine: true, expiresAt: ahead(60 * 24 * 60), lastUsedAt: ago(12) },
  { n: 2, name: 'Thử nghiệm', scopes: ['read'], mine: true, expiresAt: ago(60 * 24), lastUsedAt: null },
  { n: 3, name: 'Trợ lý của Huy', scopes: ['read', 'mark'], mine: false, expiresAt: null, lastUsedAt: ago(60 * 5) },
].map(({ n, mine, ...key }) =>
  ApiKey.parse({
    ...key,
    id: fixtureId(ID_PREFIX.apiKey, n),
    hint: `gfk_${ID_PREFIX.apiKey}`,
    memberId: mine ? ME : TEAMMATE,
    memberName: mine ? 'Bạn' : TEAMMATE_NAME,
    mine,
    createdAt: ago(60 * 24 * 10 * n),
  }),
);
