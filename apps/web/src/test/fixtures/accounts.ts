import { SocialAccountList } from '@gomfeed/contracts';

import { AGENT_ID } from './agents';
import { ago, ahead, fixtureId, ID_PREFIX, ME, TEAMMATE } from './workspace';

export const ACCOUNT_ID = {
  facebookSales: fixtureId(ID_PREFIX.account, 1),
  xOps: fixtureId(ID_PREFIX.account, 2),
  redditMain: fixtureId(ID_PREFIX.account, 3),
  instagramStudio: fixtureId(ID_PREFIX.account, 4),
  threadsMain: fixtureId(ID_PREFIX.account, 5),
  facebookHiring: fixtureId(ID_PREFIX.account, 6),
} as const;

const healthy = (runsToday: number) => ({ lockedUntil: null, strikes: 0, lastErrorCode: null, lastErrorAt: null, runsToday });

/** Accounts in every health the dashboard reports: signed out, locked by a checkpoint, unassigned, fine. */
export const ACCOUNT_LIST: SocialAccountList = SocialAccountList.parse({
  items: [
    {
      id: ACCOUNT_ID.facebookSales,
      platform: 'facebook',
      handle: 'sales-01',
      label: 'Facebook bán hàng',
      assignment: { agentId: AGENT_ID.macMini1, profile: 'facebook-sales', hostname: 'mac-mini-01' },
      health: { lockedUntil: null, strikes: 0, lastErrorCode: 'NEED_LOGIN', lastErrorAt: ago(35), runsToday: 7 },
      readLimits: { dailyRunCap: 30, activeHours: [7, 23] },
      grants: [ME, TEAMMATE],
      createdAt: ago(60 * 24 * 40),
    },
    {
      id: ACCOUNT_ID.xOps,
      platform: 'x',
      handle: 'northside_ops',
      label: null,
      assignment: { agentId: AGENT_ID.macMini1, profile: 'x-ops', hostname: 'mac-mini-01' },
      health: { lockedUntil: ahead(5 * 60), strikes: 1, lastErrorCode: 'CHECKPOINT', lastErrorAt: ago(60), runsToday: 4 },
      readLimits: { dailyRunCap: 48, activeHours: null },
      grants: [ME],
      createdAt: ago(60 * 24 * 38),
    },
    {
      id: ACCOUNT_ID.redditMain,
      platform: 'reddit',
      handle: 'gomfeed_scout',
      label: null,
      assignment: { agentId: AGENT_ID.macMini1, profile: 'reddit-main', hostname: 'mac-mini-01' },
      health: healthy(12),
      readLimits: { dailyRunCap: 48, activeHours: null },
      grants: [],
      createdAt: ago(60 * 24 * 30),
    },
    {
      id: ACCOUNT_ID.instagramStudio,
      platform: 'instagram',
      handle: 'studio_demo',
      label: 'Instagram studio',
      assignment: { agentId: AGENT_ID.macMini2, profile: 'instagram-studio', hostname: 'mac-mini-02' },
      health: { lockedUntil: null, strikes: 0, lastErrorCode: 'BROWSER_OFFLINE', lastErrorAt: ago(14), runsToday: 3 },
      readLimits: { dailyRunCap: 24, activeHours: [8, 22] },
      grants: [],
      createdAt: ago(60 * 24 * 21),
    },
    {
      id: ACCOUNT_ID.threadsMain,
      platform: 'threads',
      handle: 'studio.demo',
      label: null,
      assignment: { agentId: AGENT_ID.macMini2, profile: 'threads-main', hostname: 'mac-mini-02' },
      health: healthy(9),
      readLimits: { dailyRunCap: 30, activeHours: null },
      grants: [ME],
      createdAt: ago(60 * 24 * 21),
    },
    {
      id: ACCOUNT_ID.facebookHiring,
      platform: 'facebook',
      handle: 'tuyen-dung-td',
      label: 'Nhóm tuyển dụng',
      // The agent that held it was revoked; the account waits for a new machine.
      assignment: null,
      health: healthy(0),
      readLimits: { dailyRunCap: 30, activeHours: null },
      grants: [TEAMMATE],
      createdAt: ago(60 * 24 * 90),
    },
  ],
});
