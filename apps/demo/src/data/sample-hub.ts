import { LeadSettings, Me } from '@gomfeed/contracts';

import type { FakeData } from '@/data/fake/data-fetcher';
import type { WorkspaceProfile } from '@/lib/workspace-profile';

import { DEMO_USER_ID, DEMO_WORKSPACE_ID, ME, sampleId, TEAMMATE, TEAMMATE_USER_ID } from './ids';
import { sampleLeads } from './sample-leads';
import { sampleSources } from './sample-sources';

const DAY_MS = 86_400_000;

/** Every permission the hub grants an owner, so the visitor sees every button of the four screens. */
const OWNER_PERMISSIONS = [
  'organization:update',
  'organization:delete',
  'member:create',
  'member:update',
  'member:delete',
  'invitation:create',
  'invitation:cancel',
  'workspace:read',
  'agent:manage',
  'secret:manage',
  'socialAccount:manage',
  'source:manage',
  'llm:manage',
  'audit:read',
  'lead:read',
  'lead:claim',
  'lead:configure',
  'draft:edit',
  'draft:approve',
  'draft:publish',
  'apiKey:manage',
];

export const SAMPLE_ME: Me = Me.parse({
  user: { id: DEMO_USER_ID, email: 'ha@example.com', name: 'Nguyễn Ngọc Hà' },
  workspaces: [{ id: DEMO_WORKSPACE_ID, name: 'Xưởng Web Sao Mai', slug: 'xuong-web-sao-mai', role: 'owner', permissions: OWNER_PERMISSIONS }],
  defaultWorkspaceId: DEMO_WORKSPACE_ID,
  workspaceLlm: true,
  siteReading: true,
});

/** The sample workspace as the shell shows it: the visitor is its owner. */
export const SAMPLE_WORKSPACE: WorkspaceProfile = {
  id: DEMO_WORKSPACE_ID,
  name: 'Xưởng Web Sao Mai',
  role: 'owner',
  permissions: OWNER_PERMISSIONS,
  memberId: ME,
  userId: DEMO_USER_ID,
  memberName: SAMPLE_ME.user.name,
  memberEmail: SAMPLE_ME.user.email,
  workspaceLlm: true,
  gettingStartedHidden: false,
  supportUrl: null,
  systemAdmin: false,
};

/** The sample workspace's data and lead settings; each page load makes its own and changes it. */
export interface SampleHub {
  data: FakeData;
  settings: LeadSettings;
}

/** The sample workspace dated back from `now`, so it never looks old. */
export function createSampleHub(now: number): SampleHub {
  const at = (daysAgo: number) => new Date(now - daysAgo * DAY_MS).toISOString();
  const industryId = sampleId('1d', 1);
  return {
    data: {
      workspaceId: DEMO_WORKSPACE_ID,
      me: SAMPLE_ME,
      memberId: ME,
      members: {
        members: [
          { id: ME, userId: DEMO_USER_ID, role: 'owner', createdAt: at(64), user: { name: SAMPLE_ME.user.name, email: SAMPLE_ME.user.email } },
          { id: TEAMMATE, userId: TEAMMATE_USER_ID, role: 'operator', createdAt: at(40), user: { name: 'Trần Quốc Bảo', email: 'bao@example.com' } },
        ],
      },
      unseenReplies: 0,
      ...sampleLeads(now),
      ...sampleSources(now),
    },
    settings: LeadSettings.parse({
      industryId,
      industry: {
        id: industryId,
        nameVi: 'Thiết kế website và app',
        nameEn: 'Website and app development',
        leadDefinition: 'A shop, clinic or office that wants a website or an app built for its own business.',
        scoreCriteria: {
          realClient: 'The author needs it for their own business.',
          budgetOrDeadline: 'A budget or a date.',
          serviceMatch: 'A website, an app or a booking page.',
          detail: 'Features or numbers are described.',
        },
        defaultKeywords: ['cần làm website', 'tìm người làm app'],
        defaultExcludeKeywords: ['nhận thiết kế website'],
        defaultServiceProfile: { services: ['Website', 'App đặt lịch'], tone: 'Lịch sự, 2–4 câu.', notes: '' },
        status: 'approved',
      },
      keywords: ['cần làm website', 'tìm người làm app'],
      excludeKeywords: ['nhận thiết kế website'],
      minScore: 0.6,
      staleAfterHours: 72,
      language: 'vi',
      serviceProfile: { services: ['Website', 'App đặt lịch'], tone: 'Lịch sự, 2–4 câu.', notes: '' },
      siteUrl: 'https://saomai.example.com/',
      assignmentRules: [],
      updatedAt: at(5),
    }),
  };
}
