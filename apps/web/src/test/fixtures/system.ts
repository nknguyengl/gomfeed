import {
  PoolFeed,
  SystemAuditEntry,
  SystemIndustryCoverage,
  SystemIndustryDetail,
  SystemIndustrySource,
  SystemMe,
  SystemUser,
  SystemWorkspace,
  SystemWorkspaceDetail,
} from '@gomfeed/contracts';

import { TEST_ME, TEST_WORKSPACE_ID } from '@/test/workspace';

import { INDUSTRY } from './settings';
import { ago, ahead, fixtureId } from './workspace';

// The back office's lists: three workspaces (one busy, one deleted), three accounts, the catalog
// with one pending proposal, an industry's sources (two of them with links no page may open), the
// pool's feeds and a day of the audit trail.

const ID = { agent: 'a6e00000', account: 'acc00000', workspace: '3a000000', industry: '0193a000', source: '5c000000', feed: 'fe000000', audit: 'ad100000', user: 'c5100000' } as const;

export const SYSTEM_ME = SystemMe.parse({ user: { id: TEST_ME.user.id, email: TEST_ME.user.email, name: TEST_ME.user.name } });

export const PROPOSED_INDUSTRY_ID = fixtureId(ID.industry, 0xe02);
export const DELETED_WORKSPACE_ID = fixtureId(ID.workspace, 2);
const INDUSTRY_REF = { id: INDUSTRY.id, nameVi: INDUSTRY.nameVi, nameEn: INDUSTRY.nameEn };

export const SYSTEM_WORKSPACES: SystemWorkspace[] = SystemWorkspace.array().parse([
  {
    id: TEST_WORKSPACE_ID,
    name: 'Nhà Đất Thủ Đức',
    slug: 'nha-dat-thu-duc',
    createdAt: ago(60 * 24 * 40),
    industry: INDUSTRY_REF,
    memberCount: 3,
    deletedAt: null,
    purgeAfter: null,
  },
  {
    id: fixtureId(ID.workspace, 1),
    name: 'Spa Hoa Sen',
    slug: 'spa-hoa-sen',
    createdAt: ago(60 * 24 * 3),
    industry: null,
    memberCount: 1,
    deletedAt: null,
    purgeAfter: null,
  },
  {
    id: DELETED_WORKSPACE_ID,
    name: 'Nội thất Gỗ Việt',
    slug: 'noi-that-go-viet',
    createdAt: ago(60 * 24 * 90),
    industry: INDUSTRY_REF,
    memberCount: 2,
    deletedAt: ago(60 * 24 * 2),
    purgeAfter: ahead(60 * 24 * 28),
  },
]);

/** The detail of a workspace, as `GET /api/system/workspaces/:id` answers it. */
export function systemWorkspaceDetail(row: SystemWorkspace): SystemWorkspaceDetail {
  const busy = row.id === TEST_WORKSPACE_ID;
  return SystemWorkspaceDetail.parse({
    ...row,
    industry: row.industry ? { ...row.industry, status: 'approved' } : null,
    usage: {
      classify: busy ? 4200 : 12,
      lead: busy ? 1700 : 0,
      countedFrom: ago(60 * 24 * 27),
      resetsAt: ahead(60 * 24 * 3),
    },
    timezone: 'Asia/Ho_Chi_Minh',
    owners: [{ id: TEST_ME.user.id, name: TEST_ME.user.name, email: TEST_ME.user.email }],
    health: busy ? BUSY_HEALTH : EMPTY_HEALTH,
  });
}

/** A workspace with nothing running yet. */
const EMPTY_HEALTH = {
  sources: { total: 0, enabled: 0, failing: 0, lastReadAt: null, failingList: [] },
  agents: [],
  accounts: [],
  pool: { subscribed: false, lastDeliveredAt: null, optOuts: 0 },
  last7Days: { newItems: 0, leads: 0, hotLeads: 0, lastItemAt: null, lastLeadAt: null },
};

/** The busy workspace: a failing group, one agent online and one gone, an account locked after a checkpoint. */
const BUSY_HEALTH = {
  sources: {
    total: 12,
    enabled: 10,
    failing: 1,
    lastReadAt: ago(4),
    failingList: [
      {
        id: fixtureId(ID.source, 0x90),
        channel: 'facebook',
        action: 'group',
        params: { group: 'thuephanmem.demo' },
        label: 'Thuê làm phần mềm',
        failCount: 3,
        emptyCount: 0,
        nextRunAt: ahead(25),
        lastErrorCode: 'CHECKPOINT',
      },
    ],
  },
  agents: [
    { id: fixtureId(ID.agent, 1), hostname: 'mac-mini-van-phong', os: 'darwin', version: '0.1.3', online: false, lastSeenAt: ago(60 * 2), writes: true, runningJobs: 1 },
    { id: fixtureId(ID.agent, 2), hostname: 'laptop-sale', os: 'windows', version: '0.1.2', online: true, lastSeenAt: ago(1), writes: false, runningJobs: 0 },
  ],
  accounts: [
    {
      id: fixtureId(ID.account, 1),
      platform: 'facebook',
      handle: 'nguyen.sale',
      label: 'Sale chính',
      agentHostname: 'mac-mini-van-phong',
      lockedUntil: ahead(60 * 5),
      strikes: 2,
      lastErrorCode: 'CHECKPOINT',
      lastErrorAt: ago(60),
      runsToday: 7,
      dailyRunCap: 40,
    },
    { id: fixtureId(ID.account, 2), platform: 'threads', handle: 'gomfeed.dev', label: null, agentHostname: null, lockedUntil: null, strikes: 0, lastErrorCode: null, lastErrorAt: null, runsToday: 0, dailyRunCap: 20 },
  ],
  pool: { subscribed: true, lastDeliveredAt: ago(9), optOuts: 1 },
  last7Days: { newItems: 340, leads: 12, hotLeads: 3, lastItemAt: ago(4), lastLeadAt: ago(60 * 6) },
};

export const SYSTEM_USERS: SystemUser[] = SystemUser.array().parse([
  { id: TEST_ME.user.id, email: TEST_ME.user.email, name: TEST_ME.user.name, createdAt: ago(60 * 24 * 40), workspaceCount: 2, providers: ['credential'] },
  { id: fixtureId(ID.user, 1), email: 'lan.spa@example.com', name: 'Nguyễn Thị Lan', createdAt: ago(60 * 24 * 3), workspaceCount: 1, providers: ['google'] },
  { id: fixtureId(ID.user, 2), email: 'hung.go@example.com', name: 'Phạm Văn Hùng', createdAt: ago(60 * 24 * 90), workspaceCount: 0, providers: ['credential', 'google'] },
]);

export const SYSTEM_INDUSTRIES: SystemIndustryDetail[] = SystemIndustryDetail.array().parse([
  {
    id: INDUSTRY.id,
    nameVi: INDUSTRY.nameVi,
    nameEn: INDUSTRY.nameEn,
    status: 'approved',
    createdByWorkspaceId: null,
    createdAt: ago(60 * 24 * 120),
    reviewedAt: ago(60 * 24 * 119),
    reviewedBy: 'operator',
    workspaces: 2,
    priority: true,
    leadDefinition: INDUSTRY.leadDefinition,
    scoreCriteria: INDUSTRY.scoreCriteria,
    defaultKeywords: INDUSTRY.defaultKeywords,
    defaultExcludeKeywords: INDUSTRY.defaultExcludeKeywords,
    defaultServiceProfile: INDUSTRY.defaultServiceProfile,
  },
  {
    id: PROPOSED_INDUSTRY_ID,
    nameVi: 'Chụp ảnh cưới',
    nameEn: 'Wedding photography',
    status: 'pending',
    createdByWorkspaceId: fixtureId(ID.workspace, 1),
    createdAt: ago(60 * 5),
    reviewedAt: null,
    reviewedBy: null,
    workspaces: 1,
    priority: false,
    leadDefinition: 'A couple looking for a wedding photographer.',
    scoreCriteria: { realClient: 'A wedding date is named.' },
    defaultKeywords: ['chụp ảnh cưới'],
    defaultExcludeKeywords: [],
    defaultServiceProfile: { services: ['Pre-wedding'] },
  },
]);

/** The coverage of the catalog list, by industry: the approved one is priority and thin (one group). */
export const SYSTEM_INDUSTRY_COVERAGE: Record<string, SystemIndustryCoverage> = {
  [INDUSTRY.id]: SystemIndustryCoverage.parse({
    sources: { 'facebook.group': 1, 'reddit.subreddit': 1 },
    groups: 1,
    posts7d: 240,
    labelled7d: 200,
    buyers7d: 30,
    lastSearchedAt: ago(60 * 24 * 3),
  }),
};

export const NO_INDUSTRY_COVERAGE: SystemIndustryCoverage = { sources: {}, groups: 0, posts7d: 0, labelled7d: 0, buyers7d: 0, lastSearchedAt: null };

/** Links a page must never open: they are shown as text. */
export const UNSAFE_SOURCE_URLS = ['javascript:alert(1)', 'data:text/html,<b>x</b>'] as const;

export const SYSTEM_INDUSTRY_SOURCES: SystemIndustrySource[] = SystemIndustrySource.array().parse([
  {
    id: fixtureId(ID.source, 1),
    industryId: INDUSTRY.id,
    channel: 'facebook',
    action: 'group',
    params: { url: 'https://www.facebook.com/groups/thuedev.demo' },
    note: 'Nhóm thuê dev lớn nhất',
    enabled: true,
    createdAt: ago(60 * 24 * 100),
    createdBy: 'operator',
  },
  { id: fixtureId(ID.source, 2), industryId: INDUSTRY.id, channel: 'facebook', action: 'group', params: { url: UNSAFE_SOURCE_URLS[0] }, note: null, enabled: false, createdAt: ago(60 * 24 * 50), createdBy: 'operator' },
  { id: fixtureId(ID.source, 3), industryId: INDUSTRY.id, channel: 'reddit', action: 'subreddit', params: { url: UNSAFE_SOURCE_URLS[1], name: 'forhire' }, note: null, enabled: true, createdAt: ago(60 * 24 * 10), createdBy: 'discovery' },
]);

export const POOL_FEEDS: PoolFeed[] = PoolFeed.array().parse([
  {
    id: fixtureId(ID.feed, 1),
    channel: 'facebook',
    action: 'group',
    params: { url: 'https://www.facebook.com/groups/thuedev.demo' },
    industryIds: [INDUSTRY.id],
    postCount: 412,
    nextRunAt: ahead(12),
    lastRunAt: ago(48),
    lastFetched: 20,
    failCount: 0,
    emptyCount: 0,
    lastErrorCode: null,
  },
  {
    id: fixtureId(ID.feed, 2),
    channel: 'reddit',
    action: 'subreddit',
    params: { name: 'forhire' },
    industryIds: [],
    postCount: 37,
    nextRunAt: ahead(240),
    lastRunAt: ago(60 * 5),
    lastFetched: null,
    failCount: 3,
    emptyCount: 1,
    lastErrorCode: 'RATE_LIMITED',
  },
]);

export const SYSTEM_AUDIT: SystemAuditEntry[] = SystemAuditEntry.array().parse([
  {
    id: fixtureId(ID.audit, 1),
    at: ago(5),
    workspaceId: null,
    workspaceName: null,
    actorType: 'system',
    actorId: `web:${TEST_ME.user.id}`,
    actorName: TEST_ME.user.name,
    action: 'user.listed',
    target: null,
    metadata: { reason: 'back office read', note: '<img src=x onerror=alert(1)>' },
  },
  {
    id: fixtureId(ID.audit, 2),
    at: ago(90),
    workspaceId: TEST_WORKSPACE_ID,
    workspaceName: 'Nhà Đất Thủ Đức',
    actorType: 'system',
    actorId: null,
    actorName: null,
    action: 'source.system_assigned',
    target: TEST_WORKSPACE_ID,
    metadata: {},
  },
]);
