import { AgentList } from '@gomfeed/contracts';

import { ago, fixtureId, ID_PREFIX, OWNER_USER, TEAMMATE_USER } from './workspace';

export const AGENT_ID = {
  macMini1: fixtureId(ID_PREFIX.agent, 1),
  macMini2: fixtureId(ID_PREFIX.agent, 2),
  winSales: fixtureId(ID_PREFIX.agent, 3),
  oldLaptop: fixtureId(ID_PREFIX.agent, 4),
} as const;

/** One healthy agent, one whose browser went away, one below the minimum version, one revoked. */
export const AGENT_LIST: AgentList = AgentList.parse({
  minVersion: '0.9.0',
  items: [
    {
      id: AGENT_ID.macMini1,
      hostname: 'mac-mini-01',
      os: 'darwin',
      version: '0.9.4',
      owner: { userId: OWNER_USER, name: 'Nguyễn Văn An' },
      profiles: ['facebook-sales', 'x-ops', 'reddit-main'],
      status: 'online',
      outdated: false,
      writes: true,
      lastSeenAt: ago(0.5),
      createdAt: ago(60 * 24 * 40),
      revokedAt: null,
    },
    {
      id: AGENT_ID.macMini2,
      hostname: 'mac-mini-02',
      os: 'darwin',
      version: '0.9.4',
      owner: { userId: OWNER_USER, name: 'Nguyễn Văn An' },
      profiles: ['instagram-studio', 'threads-main'],
      status: 'offline',
      outdated: false,
      writes: false,
      lastSeenAt: ago(14),
      createdAt: ago(60 * 24 * 21),
      revokedAt: null,
    },
    {
      id: AGENT_ID.winSales,
      hostname: 'DESKTOP-SALES-7',
      os: 'win32',
      version: '0.8.2',
      owner: { userId: TEAMMATE_USER, name: 'Trần Thị Bình' },
      profiles: ['facebook-hiring'],
      status: 'online',
      outdated: true,
      writes: false,
      lastSeenAt: ago(1),
      createdAt: ago(60 * 24 * 90),
      revokedAt: null,
    },
    {
      id: AGENT_ID.oldLaptop,
      hostname: 'old-thinkpad',
      os: 'linux',
      version: '0.7.0',
      owner: { userId: TEAMMATE_USER, name: null },
      profiles: [],
      status: 'revoked',
      outdated: true,
      writes: false,
      lastSeenAt: ago(60 * 24 * 30),
      createdAt: ago(60 * 24 * 200),
      revokedAt: ago(60 * 24 * 29),
    },
  ],
});
