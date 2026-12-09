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
  }).map((a) => `${a.key}=${a.level}`);
  expect(keys).toEqual([
    'reads:facebook=warn',
    'agent:a1=warn',
    'llm:draft=bad',
    'reads:silent=bad',
    'pool:no-classify=bad',
    'catalog:empty:i1=warn',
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
