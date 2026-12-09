import { describe, expect, it } from 'vitest';
import {
  AGENT_FORGOTTEN_DAYS,
  AGENT_SILENT_MIN,
  HUB_SILENT_MIN,
  agentAlerts,
  alertsOf,
  llmAlerts,
  poolAlerts,
  readAlerts,
  readFailureLevel,
  silentHubAlerts,
  tiktokAlerts,
  type TiktokReads,
} from '../../src/modules/identity/app/signal-alert-rules.ts';

const NOW = new Date('2026-12-04T10:00:00Z');
const minutesAgo = (m: number) => new Date(NOW.getTime() - m * 60_000);
const agent = (lastSeenAt: Date | null) => ({ agentId: 'a1', hostname: 'may-1', workspaceId: 'w1', lastSeenAt });

describe('read failure alerts', () => {
  it('stays quiet below 10 reads, whatever fails', () => {
    expect(readFailureLevel(9, 9)).toBeNull();
    expect(readAlerts([{ channel: 'facebook', reads: 9, failed: 9 }])).toEqual([]);
  });

  it('warns from 30% failed and is bad from 60%', () => {
    expect(readFailureLevel(10, 2)).toBeNull();
    expect(readFailureLevel(10, 3)).toBe('warn');
    expect(readFailureLevel(10, 5)).toBe('warn');
    expect(readFailureLevel(10, 6)).toBe('bad');
  });

  it('keys the alert by channel and carries its counts', () => {
    expect(readAlerts([{ channel: 'facebook', reads: 10, failed: 6 }, { channel: 'reddit', reads: 20, failed: 0 }])).toEqual([
      { key: 'reads:facebook', level: 'bad', facts: { channel: 'facebook', reads: 10, failed: 6, rate: 0.6 } },
    ]);
  });
});

describe('agent alerts', () => {
  it('warns for an agent silent longer than 30 minutes, not at 30', () => {
    expect(agentAlerts([agent(minutesAgo(AGENT_SILENT_MIN))], NOW)).toEqual([]);
    expect(agentAlerts([agent(minutesAgo(AGENT_SILENT_MIN + 1))], NOW)).toEqual([
      { key: 'agent:a1', level: 'warn', facts: { agentId: 'a1', hostname: 'may-1', workspaceId: 'w1', minutes: AGENT_SILENT_MIN + 1 } },
    ]);
  });

  it('forgets an agent silent past 7 days, and one never seen', () => {
    expect(agentAlerts([agent(minutesAgo(8 * 24 * 60))], NOW)).toEqual([]);
    expect(agentAlerts([agent(minutesAgo(AGENT_FORGOTTEN_DAYS * 24 * 60 - 1))], NOW)).toHaveLength(1);
    expect(agentAlerts([agent(null)], NOW)).toEqual([]);
  });
});

describe('model call alerts', () => {
  it('stays quiet below 20 calls', () => {
    expect(llmAlerts([{ task: 'classify', calls: 19, errors: 19 }])).toEqual([]);
  });

  it('warns from 10% errors and is bad from 30%', () => {
    expect(llmAlerts([{ task: 'classify', calls: 20, errors: 1 }])).toEqual([]);
    expect(llmAlerts([{ task: 'classify', calls: 20, errors: 2 }])).toMatchObject([{ key: 'llm:classify', level: 'warn' }]);
    expect(llmAlerts([{ task: 'score', calls: 20, errors: 6 }])).toEqual([
      { key: 'llm:score', level: 'bad', facts: { task: 'score', calls: 20, errors: 6, rate: 0.3 } },
    ]);
  });
});

describe('silent hub alert', () => {
  it('is bad when nothing was read for longer than 15 minutes with sources to read', () => {
    expect(silentHubAlerts(minutesAgo(HUB_SILENT_MIN), 3, NOW)).toEqual([]);
    expect(silentHubAlerts(minutesAgo(HUB_SILENT_MIN + 1), 3, NOW)).toEqual([{ key: 'reads:silent', level: 'bad', facts: { minutes: HUB_SILENT_MIN + 1 } }]);
    expect(silentHubAlerts(null, 3, NOW)).toEqual([{ key: 'reads:silent', level: 'bad', facts: {} }]);
  });

  it('never fires without enabled sources', () => {
    expect(silentHubAlerts(null, 0, NOW)).toEqual([]);
  });
});

it('alertsOf joins every rule', () => {
  const keys = alertsOf({
    now: NOW,
    reads: [{ channel: 'facebook', reads: 10, failed: 3 }],
    offlineAgents: [agent(minutesAgo(45))],
    llm: [{ task: 'draft', calls: 30, errors: 10 }],
    lastReadAt: minutesAgo(20),
    activeSources: 1,
    poolWithoutClassify: true,
    emptyCatalogs: [{ industryId: 'i1', industry: 'Nha khoa', workspaces: 2, retired: false }],
    tiktok: { lastReached: { ok: false, at: minutesAgo(5) }, lastOkAt: null, liveFeeds: 1, oldestFeedAt: minutesAgo(40 * 60) },
  }).map((a) => `${a.key}=${a.level}`);
  expect(keys).toEqual([
    'reads:facebook=warn',
    'agent:a1=warn',
    'llm:draft=bad',
    'reads:silent=bad',
    'pool:no-classify=bad',
    'catalog:empty:i1=warn',
    'tiktok:cookie=bad',
    'tiktok:silent=bad',
  ]);
});

describe('pool alerts', () => {
  it('is bad when the pool runs without a classify model', () => {
    expect(poolAlerts(true, [])).toEqual([{ key: 'pool:no-classify', level: 'bad', facts: {} }]);
    expect(poolAlerts(false, [])).toEqual([]);
  });

  it('warns once per industry in use whose catalog reads nothing', () => {
    expect(
      poolAlerts(false, [
        { industryId: 'i1', industry: 'Nha khoa', workspaces: 2, retired: false },
        { industryId: 'i2', industry: 'Spa', workspaces: 1, retired: false },
        { industryId: 'i3', industry: 'Gym', workspaces: 3, retired: true },
      ]),
    ).toEqual([
      { key: 'catalog:empty:i1', level: 'warn', facts: { industry: 'Nha khoa', workspaces: 2 } },
      { key: 'catalog:empty:i2', level: 'warn', facts: { industry: 'Spa', workspaces: 1 } },
      { key: 'catalog:retired:i3', level: 'warn', facts: { industry: 'Gym', workspaces: 3 } },
    ]);
  });
});

describe('TikTok alerts', () => {
  const hoursAgo = (h: number) => minutesAgo(h * 60);
  const fine: TiktokReads = { lastReached: { ok: true, at: hoursAgo(1) }, lastOkAt: hoursAgo(1), liveFeeds: 3, oldestFeedAt: hoursAgo(100) };

  it('opens the cookie alert while the last read that reached the reader asked for setup', () => {
    expect(tiktokAlerts({ ...fine, lastReached: { ok: false, at: minutesAgo(30) } }, NOW)).toContainEqual({
      key: 'tiktok:cookie',
      level: 'bad',
      facts: { minutes: 30 },
    });
  });

  it('keeps the cookie alert open through busy reads, and closes it with a good read after', () => {
    // A busy reader or a spent day is not a read that reached TikTok: the last one that did is
    // still the setup failure.
    const afterBusy: TiktokReads = { ...fine, lastReached: { ok: false, at: hoursAgo(3) }, lastOkAt: hoursAgo(5) };
    expect(tiktokAlerts(afterBusy, NOW).map((a) => a.key)).toEqual(['tiktok:cookie']);
    const afterGood: TiktokReads = { ...afterBusy, lastReached: { ok: true, at: hoursAgo(1) }, lastOkAt: hoursAgo(1) };
    expect(tiktokAlerts(afterGood, NOW)).toEqual([]);
  });

  it('opens the silent alert after 36 hours without a good read, whatever failed', () => {
    const blocked: TiktokReads = { lastReached: { ok: true, at: hoursAgo(40) }, lastOkAt: hoursAgo(40), liveFeeds: 3, oldestFeedAt: hoursAgo(100) };
    expect(tiktokAlerts(blocked, NOW)).toEqual([{ key: 'tiktok:silent', level: 'bad', facts: { feeds: 3, hours: 40 } }]);
    expect(tiktokAlerts({ ...blocked, lastReached: null, lastOkAt: null }, NOW)).toEqual([{ key: 'tiktok:silent', level: 'bad', facts: { feeds: 3 } }]);
    expect(tiktokAlerts({ ...blocked, lastOkAt: hoursAgo(35) }, NOW)).toEqual([]);
  });

  it('keeps the silent alert quiet without a TikTok feed older than 36 hours', () => {
    expect(tiktokAlerts({ lastReached: null, lastOkAt: null, liveFeeds: 2, oldestFeedAt: hoursAgo(20) }, NOW)).toEqual([]);
    expect(tiktokAlerts({ lastReached: null, lastOkAt: null, liveFeeds: 0, oldestFeedAt: null }, NOW)).toEqual([]);
  });
});
