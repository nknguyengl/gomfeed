import { SIGNAL_SERIES_DAYS, SignalRecent, SignalSnapshot } from '@gomfeed/contracts';

import { TEST_WORKSPACE, TEST_WORKSPACE_ID } from '@/test/workspace';

import { ago, FIXTURE_NOW, fixtureId, ID_PREFIX } from './workspace';

const WS = TEST_WORKSPACE_ID;
const WS_NAME = TEST_WORKSPACE.name;
export const SIGNAL_AGENT_ONLINE = fixtureId(ID_PREFIX.agent, 0x51);
export const SIGNAL_AGENT_OFFLINE = fixtureId(ID_PREFIX.agent, 0x52);
export const SIGNAL_INDUSTRY_SPA = fixtureId('1d000000', 1);
export const SIGNAL_INDUSTRY_HOME = fixtureId('1d000000', 2);

const series = (values: number[]) => [...Array(SIGNAL_SERIES_DAYS - values.length).fill(0), ...values];

/** A signal room as the hub answered at signal 100: one channel failing, one alert, one agent offline. */
export const SIGNAL_SNAPSHOT: SignalSnapshot = SignalSnapshot.parse({
  at: new Date(FIXTURE_NOW).toISOString(),
  lastEventId: 100,
  windowHours: 24,
  channels: [
    { channel: 'threads', reads: 160, failed: 4, state: 'ok' },
    { channel: 'facebook', reads: 40, failed: 26, state: 'bad' },
  ],
  steps: { reads: 200, newPosts: 900, classified: 850, considered: 300 },
  outs: { leads: 30, hotLeads: 12, notified: 20 },
  llm: {
    classify: { calls: 850, errors: 3 },
    detect: { calls: 300, errors: 0 },
    score: { calls: 30, errors: 0 },
    draft: { calls: 12, errors: 2 },
    suggest_industry: { calls: 1, errors: 0 },
  },
  recent: [
    { id: 100, at: ago(1), severity: 'ok', kind: 'lead', workspaceId: WS, score: 0.82, workspaceName: WS_NAME },
    { id: 99, at: ago(2), severity: 'bad', kind: 'read', scope: 'pool', channel: 'facebook', ok: false, new: 0, errorCode: 'NEED_SETUP', label: 'group · review spa' },
    { id: 98, at: ago(3), severity: 'info', kind: 'ops', text: 'Hub restarted' },
  ],
  agents: {
    online: 1,
    total: 2,
    list: [
      { id: SIGNAL_AGENT_OFFLINE, hostname: 'mac-studio-02', workspaceName: WS_NAME, online: false, lastSeenAt: ago(45), runningJobs: 0 },
      { id: SIGNAL_AGENT_ONLINE, hostname: 'mac-mini-hcm', workspaceName: WS_NAME, online: true, lastSeenAt: ago(1), runningJobs: 1 },
    ],
  },
  failingSources: [{ scope: 'pool', channel: 'facebook', label: 'group · review spa', failCount: 9, lastErrorCode: 'NEED_SETUP' }],
  workspaces: { total: 128, signupsToday: 4, series: series([3, 5, 2, 4]) },
  groups: { admitted: 19, capacity: 100, candidates: 214, probed: 163, retired: 3, series: series([1, 0, 2, 3]) },
  leadsByIndustry: {
    total: 30,
    top: [
      { industryId: SIGNAL_INDUSTRY_SPA, nameVi: 'Spa · thẩm mỹ', nameEn: 'Spa and beauty', leads: 20 },
      { industryId: SIGNAL_INDUSTRY_HOME, nameVi: 'Nội thất', nameEn: 'Interior design', leads: 10 },
    ],
  },
  alerts: [{ key: 'reads:facebook', severity: 'bad', facts: { channel: 'facebook', reads: 20, failed: 14, rate: 0.7 }, openedAt: ago(30) }],
  opsNotices: [{ id: 98, at: ago(3), text: 'Hub restarted' }],
});

const at = (id: number) => new Date(FIXTURE_NOW + (id - 100) * 1000).toISOString();

/** Signals 101 to 110, as the stream sends them after the snapshot above. */
export const SIGNAL_CHAIN: SignalRecent[] = SignalRecent.array().parse([
  { id: 101, at: at(101), severity: 'ok', kind: 'read', scope: 'workspace', workspaceId: WS, channel: 'threads', ok: true, new: 5, workspaceName: WS_NAME },
  { id: 102, at: at(102), severity: 'warn', kind: 'read', scope: 'workspace', workspaceId: WS, channel: 'reddit', ok: false, new: 0, errorCode: 'RATE_LIMITED', workspaceName: WS_NAME },
  { id: 103, at: at(103), severity: 'ok', kind: 'classify', scope: 'workspace', workspaceId: WS, posts: 5, matched: 3, llmCalls: 5, llmErrors: 1, workspaceName: WS_NAME },
  { id: 104, at: at(104), severity: 'ok', kind: 'detect', workspaceId: WS, industryId: SIGNAL_INDUSTRY_HOME, posts: 3, leads: 12, llmCalls: 3, llmErrors: 0, workspaceName: WS_NAME },
  { id: 105, at: at(105), severity: 'ok', kind: 'lead', workspaceId: WS, score: 0.9, workspaceName: WS_NAME },
  { id: 106, at: at(106), severity: 'ok', kind: 'lead', workspaceId: WS, score: 0.4, workspaceName: WS_NAME },
  { id: 107, at: at(107), severity: 'info', kind: 'llm', task: 'score', calls: 2, errors: 1, workspaceId: WS, workspaceName: WS_NAME },
  { id: 108, at: at(108), severity: 'ok', kind: 'notice', workspaceId: WS, via: 'telegram', workspaceName: WS_NAME },
  { id: 109, at: at(109), severity: 'info', kind: 'ops', text: 'Collector restarted' },
  { id: 110, at: at(110), severity: 'ok', kind: 'alert', key: 'reads:facebook', state: 'cleared', level: 'bad', facts: { channel: 'facebook' } },
]);

/** What the hub answers once the chain above is in: every count moved by it, nothing else. */
export const SIGNAL_SNAPSHOT_AFTER: SignalSnapshot = SignalSnapshot.parse({
  ...SIGNAL_SNAPSHOT,
  lastEventId: 110,
  channels: [
    { channel: 'threads', reads: 161, failed: 4, state: 'ok' },
    { channel: 'facebook', reads: 40, failed: 26, state: 'ok' },
    { channel: 'reddit', reads: 1, failed: 1, state: 'ok' },
  ],
  steps: { reads: 202, newPosts: 905, classified: 855, considered: 303 },
  outs: { leads: 42, hotLeads: 13, notified: 21 },
  llm: { ...SIGNAL_SNAPSHOT.llm, classify: { calls: 855, errors: 4 }, detect: { calls: 303, errors: 0 }, score: { calls: 32, errors: 1 } },
  recent: [...SIGNAL_CHAIN.slice(0, 9).reverse(), ...SIGNAL_SNAPSHOT.recent],
  leadsByIndustry: {
    total: 42,
    top: [
      { industryId: SIGNAL_INDUSTRY_HOME, nameVi: 'Nội thất', nameEn: 'Interior design', leads: 22 },
      { industryId: SIGNAL_INDUSTRY_SPA, nameVi: 'Spa · thẩm mỹ', nameEn: 'Spa and beauty', leads: 20 },
    ],
  },
  alerts: [],
  opsNotices: [{ id: 109, at: at(109), text: 'Collector restarted' }, ...SIGNAL_SNAPSHOT.opsNotices],
});
