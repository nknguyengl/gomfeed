import { describe, expect, it } from 'vitest';

import { attentionItems, failingSources, itemsByChannel, pendingLeads, recentRuns, sourceTotals } from './dashboard-view';
import { ACCOUNT_LIST } from '@/test/fixtures/accounts';
import { AGENT_LIST } from '@/test/fixtures/agents';
import { LEADS } from '@/test/fixtures/leads';
import { SOURCE_LIST } from '@/test/fixtures/sources';
import { FIXTURE_NOW } from '@/test/fixtures/workspace';

const SOURCES = SOURCE_LIST.items;

describe('sourceTotals', () => {
  it('adds up kept posts and counts enabled sources', () => {
    const totals = sourceTotals(SOURCES);
    expect(totals.items).toBe(SOURCES.reduce((sum, s) => sum + s.itemCount, 0));
    expect(totals.sources).toBe(SOURCES.length);
    expect(totals.enabled).toBe(SOURCES.filter((s) => s.enabled).length);
    expect(sourceTotals([])).toEqual({ items: 0, sources: 0, enabled: 0 });
  });
});

describe('failingSources', () => {
  it('keeps sources whose last run failed, with each code once', () => {
    const { sources, codes } = failingSources(SOURCES);
    expect(sources.every((s) => s.lastRun?.errorCode)).toBe(true);
    expect(codes).toEqual(expect.arrayContaining(['BROWSER_OFFLINE', 'NEED_LOGIN']));
    expect(new Set(codes).size).toBe(codes.length);
  });
});

describe('pendingLeads', () => {
  const waiting = LEADS.filter((l) => l.status === 'pending_approval');

  it('counts the waiting list as exact when it ends', () => {
    expect(pendingLeads({ items: waiting, nextCursor: null })).toEqual({ count: 3, more: false });
  });

  it('marks the count as a floor when the list has more pages', () => {
    expect(pendingLeads({ items: waiting, nextCursor: 'next' })).toEqual({ count: 3, more: true });
  });
});

describe('itemsByChannel', () => {
  it('groups by channel and action, largest first, with the share of the largest', () => {
    const rows = itemsByChannel(SOURCES);
    expect(rows[0]?.share).toBe(1);
    expect(rows.map((r) => r.items)).toEqual([...rows.map((r) => r.items)].sort((a, b) => b - a));
    expect(new Set(rows.map((r) => `${r.channel}:${r.action}`)).size).toBe(rows.length);
    expect(rows.reduce((sum, r) => sum + r.items, 0)).toBe(sourceTotals(SOURCES).items);
    expect(rows.every((r) => r.items > 0)).toBe(true);
  });

  it('is empty without posts', () => {
    expect(itemsByChannel([])).toEqual([]);
  });
});

describe('recentRuns', () => {
  it('lists last runs latest first and skips sources that never ran', () => {
    const runs = recentRuns(SOURCES, 50);
    expect(runs).toHaveLength(SOURCES.filter((s) => s.lastRun).length);
    const starts = runs.map((r) => Date.parse(r.run.startedAt));
    expect(starts).toEqual([...starts].sort((a, b) => b - a));
    expect(recentRuns(SOURCES)).toHaveLength(6);
  });

  it('tells a running, a failed and a finished run apart', () => {
    const kinds = new Set(recentRuns(SOURCES, 50).map((r) => r.outcome.kind));
    expect(kinds).toEqual(new Set(['running', 'ok', 'error']));
  });
});

describe('attentionItems', () => {
  const items = attentionItems(AGENT_LIST.items, ACCOUNT_LIST.items, SOURCES, FIXTURE_NOW);

  it('covers failed accounts, offline, revoked and outdated agents and failing sources', () => {
    const reasons = new Set(items.map((i) => `${i.kind}:${i.reason}`));
    expect(reasons).toEqual(
      new Set(['account:error', 'agent:offline', 'agent:revoked', 'agent:outdated', 'source:failing']),
    );
  });

  it('puts errors before warnings before the rest', () => {
    const rank = { err: 0, warn: 1, info: 2, off: 3, ok: 4 };
    const ranks = items.map((i) => rank[i.tone]);
    expect(ranks).toEqual([...ranks].sort((a, b) => a - b));
  });

  it('shows a lock that has not passed yet, and no lock that has', () => {
    const [account] = ACCOUNT_LIST.items;
    if (!account) throw new Error('no account fixture');
    const healthy = { ...account, health: { ...account.health, lastErrorCode: null } };
    const until = new Date(FIXTURE_NOW + 60_000).toISOString();
    expect(attentionItems([], [{ ...healthy, health: { ...healthy.health, lockedUntil: until } }], [], FIXTURE_NOW)).toMatchObject([{ reason: 'locked' }]);
    expect(attentionItems([], [{ ...healthy, health: { ...healthy.health, lockedUntil: until } }], [], FIXTURE_NOW + 120_000)).toEqual([]);
  });
});
