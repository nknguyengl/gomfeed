import { AgentList, type Channel, PostAccountList, SocialAccountList, SourceList, SourceRunList, SystemSourceSummary } from '@gomfeed/contracts';

import { DEMO_USER_ID, ME, sampleId, TEAMMATE } from './ids';

const MINUTE = 60_000;
const DAY = 24 * 60;

const AGENT_ID = sampleId('a9e', 1);
const HOSTNAME = 'may-van-phong';

/** The accounts the sample workspace reads and posts with, one per network; the handles are made up. */
const ACCOUNTS = [
  { platform: 'facebook', handle: 'saomai.mau', label: 'Facebook bán hàng', runsToday: 21 },
  { platform: 'threads', handle: 'saomai.mau', label: null, runsToday: 9 },
  { platform: 'instagram', handle: 'saomai.mau', label: null, runsToday: 6 },
  { platform: 'x', handle: 'saomai_mau', label: null, runsToday: 14 },
  { platform: 'reddit', handle: 'saomai_mau', label: null, runsToday: 4 },
] as const;

const accountId = (platform: (typeof ACCOUNTS)[number]['platform']) => sampleId('acc', ACCOUNTS.findIndex((account) => account.platform === platform) + 1);

/** The account that posts on each network; a network without one is answered by hand. */
export const ACCOUNT_OF: Partial<Record<Channel, string>> = Object.fromEntries(ACCOUNTS.map(({ platform }) => [platform, accountId(platform)]));

interface SourceSpec {
  id: string;
  channel: Channel;
  action: string;
  params: Record<string, string>;
  label: string | null;
  account: boolean;
  every: number;
  /** Minutes since the last run ended; null: it never ran. */
  ran: number | null;
  fresh: number;
  items: number;
  days: number;
  off?: boolean;
}

const spec = (n: number, rest: Omit<SourceSpec, 'id'>): SourceSpec => ({ id: sampleId('50', n), ...rest });

/** The sample sources by what they read. Groups and communities are made up. */
export const SOURCE = {
  restaurants: spec(1, { channel: 'facebook', action: 'group', params: { group: 'hoi-chu-quan-an-mau' }, label: 'Hội chủ quán ăn', account: true, every: 20, ran: 7, fresh: 6, items: 1842, days: 64 }),
  spas: spec(2, { channel: 'facebook', action: 'group', params: { group: 'chu-spa-va-shop-mau' }, label: 'Cộng đồng chủ spa và shop', account: true, every: 30, ran: 14, fresh: 4, items: 1207, days: 64 }),
  homestays: spec(3, { channel: 'facebook', action: 'group', params: { group: 'homestay-va-du-lich-mau' }, label: 'Homestay và du lịch', account: true, every: 30, ran: 12, fresh: 3, items: 964, days: 41 }),
  websiteSearch: spec(4, { channel: 'threads', action: 'search', params: { q: 'cần làm website', type: 'recent' }, label: null, account: false, every: 30, ran: 22, fresh: 5, items: 731, days: 55 }),
  appSearch: spec(5, { channel: 'threads', action: 'search', params: { q: 'tìm người làm app', type: 'recent' }, label: null, account: false, every: 45, ran: 31, fresh: 2, items: 418, days: 55 }),
  timeline: spec(6, { channel: 'x', action: 'feed', params: { type: 'for-you' }, label: null, account: true, every: 30, ran: 18, fresh: 11, items: 2290, days: 38 }),
  instagram: spec(7, { channel: 'instagram', action: 'explore', params: {}, label: null, account: true, every: 60, ran: 36, fresh: 3, items: 655, days: 29 }),
  smallBusiness: spec(8, { channel: 'reddit', action: 'subreddit', params: { sub: 'cong_dong_mau' }, label: null, account: false, every: 60, ran: 44, fresh: 1, items: 322, days: 29 }),
  hiring: spec(9, { channel: 'bluesky', action: 'search', params: { q: 'cần thiết kế web' }, label: null, account: false, every: 120, ran: 52, fresh: 1, items: 87, days: 12 }),
  classes: spec(10, { channel: 'facebook', action: 'group', params: { group: 'trung-tam-day-hoc-mau' }, label: 'Trung tâm dạy học', account: true, every: 60, ran: null, fresh: 0, items: 0, days: 1, off: true }),
} as const satisfies Record<string, SourceSpec>;
export type SourceKey = keyof typeof SOURCE;

/** How many past runs the drawer of a source shows. */
const HISTORY = 8;

/** The sample sources, their runs, the machine that reads them and its accounts, dated back from `now`. */
export function sampleSources(now: number) {
  const ago = (minutes: number) => new Date(now - minutes * MINUTE).toISOString();
  const sourceRuns = new Map<string, SourceRunList>();
  const rows = Object.values(SOURCE as Record<SourceKey, SourceSpec>).map((source, index) => {
    const runs = Array.from({ length: source.ran === null ? 0 : HISTORY }, (_, step) => {
      const ended = (source.ran ?? 0) + step * source.every;
      const fresh = step === 0 ? source.fresh : (index * 5 + step * 3) % 9;
      return {
        id: sampleId('4a', index * HISTORY + step + 1),
        startedAt: ago(ended + 1),
        finishedAt: ago(ended),
        jobId: source.account ? sampleId('10b', index * HISTORY + step + 1) : null,
        fetched: fresh + 12,
        new: fresh,
        updated: step % 3,
        errorCode: null,
        errorMessage: null,
        warnings: [],
      };
    });
    sourceRuns.set(source.id, SourceRunList.parse({ items: runs }));
    return {
      id: source.id,
      channel: source.channel,
      action: source.action,
      params: source.params,
      backend: source.account ? 'account' : 'public',
      socialAccountId: source.account ? ACCOUNT_OF[source.channel] : null,
      everyMinutes: source.every,
      maxItems: 20,
      enabled: !source.off,
      label: source.label,
      nextRunAt: source.off || source.ran === null ? null : ago(source.ran - source.every),
      failCount: 0,
      emptyCount: 0,
      lastRun: runs[0] ?? null,
      itemCount: source.items,
      createdAt: ago(source.days * DAY),
    };
  });

  const agents = AgentList.parse({
    minVersion: '0.1.0',
    items: [
      {
        id: AGENT_ID,
        hostname: HOSTNAME,
        os: 'darwin',
        version: '0.1.12',
        owner: { userId: DEMO_USER_ID, name: 'Nguyễn Ngọc Hà' },
        profiles: ACCOUNTS.map(({ platform }) => platform),
        status: 'online',
        outdated: false,
        writes: true,
        lastSeenAt: ago(0.5),
        createdAt: ago(64 * DAY),
        revokedAt: null,
      },
    ],
  });
  const accounts = SocialAccountList.parse({
    items: ACCOUNTS.map(({ platform, handle, label, runsToday }) => ({
      id: accountId(platform),
      platform,
      handle,
      label,
      assignment: { agentId: AGENT_ID, profile: platform, hostname: HOSTNAME },
      health: { lockedUntil: null, strikes: 0, lastErrorCode: null, lastErrorAt: null, runsToday },
      grants: [ME, TEAMMATE],
      createdAt: ago(64 * DAY),
    })),
  });
  return {
    sources: SourceList.parse({ collecting: true, items: rows }),
    sourceRuns,
    systemSummary: SystemSourceSummary.parse({
      industry: { nameVi: 'Thiết kế website và app', nameEn: 'Website and app development' },
      kinds: [
        { channel: 'facebook', action: 'group', count: 8, ready: 8 },
        { channel: 'threads', action: 'search', count: 4, ready: 4 },
        { channel: 'reddit', action: 'subreddit', count: 2, ready: 2 },
      ],
      lastDeliveredAt: ago(11),
    }),
    agents,
    accounts,
    postAccounts: PostAccountList.parse({
      items: accounts.items.map(({ id, platform, handle, label }) => ({ id, platform, handle, label, via: 'grant' })),
    }),
  };
}
