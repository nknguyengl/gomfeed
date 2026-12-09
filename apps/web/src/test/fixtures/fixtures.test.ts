import {
  AgentList,
  Item,
  LEAD_STATUSES,
  LeadDetail,
  LeadId,
  SocialAccountList,
  SourceList,
  SourceRunList,
} from '@gomfeed/contracts';
import { describe, expect, it } from 'vitest';

import { TEST_WORKSPACE_ID } from '@/test/workspace';
import { listItems } from '@/data/hub/items';
import { getLead, listLeads } from '@/data/hub/leads';
import { listSources } from '@/data/hub/sources';

import { createFakeFetcher } from '../fake-fetcher';
import { ACCOUNT_LIST } from './accounts';
import { AGENT_LIST } from './agents';
import { ITEMS } from './items';
import { LEAD_DETAILS, LEADS } from './leads';
import { OUTREACH_POSTS, UNKNOWN_POSTS } from './outreach';
import { REPLIES } from './replies';
import { SOURCE_RUNS } from './source-runs';
import { SOURCE_LIST } from './sources';
import { FIXTURE_NOW, ME } from './workspace';

const WS = TEST_WORKSPACE_ID;

describe('fixtures', () => {
  it('parse with the contract schemas', () => {
    expect(() => SourceList.parse(SOURCE_LIST)).not.toThrow();
    for (const runs of SOURCE_RUNS.values()) expect(() => SourceRunList.parse(runs)).not.toThrow();
    for (const item of ITEMS) expect(() => Item.parse(item)).not.toThrow();
    for (const detail of LEAD_DETAILS.values()) expect(() => LeadDetail.parse(detail)).not.toThrow();
    expect(() => AgentList.parse(AGENT_LIST)).not.toThrow();
    expect(() => SocialAccountList.parse(ACCOUNT_LIST)).not.toThrow();
    expect(OUTREACH_POSTS.length).toBeGreaterThan(0);
    expect(UNKNOWN_POSTS.items.length).toBeGreaterThan(0);
    expect(REPLIES.length).toBeGreaterThan(0);
  });

  it('use unique ids', () => {
    const ids = [...SOURCE_LIST.items.map((s) => s.id), ...ITEMS.map((i) => i.id), ...LEADS.map((l) => l.id)];
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('cover the source states the table shows', () => {
    const sources = SOURCE_LIST.items;
    expect(sources.some((s) => s.lastRun === null)).toBe(true);
    expect(sources.some((s) => s.lastRun?.finishedAt === null)).toBe(true);
    expect(sources.some((s) => s.lastRun?.errorCode === 'BROWSER_OFFLINE')).toBe(true);
    expect(sources.some((s) => s.lastRun?.errorCode === 'NEED_LOGIN')).toBe(true);
    expect(sources.some((s) => !s.enabled)).toBe(true);
    expect(new Set(sources.map((s) => s.backend))).toEqual(new Set(['account', 'public']));
    expect(sources.filter((s) => s.backend === 'public').every((s) => s.socialAccountId === null)).toBe(true);
  });

  it('cover every lead status, an unscored lead and both holders', () => {
    expect(new Set(LEADS.map((l) => l.status))).toEqual(new Set(LEAD_STATUSES));
    expect(LEADS.some((l) => l.score === null)).toBe(true);
    expect(LEADS.some((l) => l.assignee === ME)).toBe(true);
    expect(LEADS.some((l) => l.assignee !== null && l.assignee !== ME)).toBe(true);
  });

  it('give each lead a history that ends in its status', () => {
    for (const { lead, events } of LEAD_DETAILS.values()) {
      expect(events[0]?.kind).toBe('detected');
      expect(events.at(-1)?.toStatus).toBe(lead.status);
      expect(lead.version).toBe(events.length);
    }
  });

  it('cover long text, a missing author and an unclassified post', () => {
    expect(ITEMS.some((i) => i.text.length > 400)).toBe(true);
    expect(ITEMS.some((i) => i.author === null)).toBe(true);
    expect(ITEMS.some((i) => i.topics === null)).toBe(true);
    expect(ITEMS.some((i) => i.postedAt === null)).toBe(true);
  });

  it('cover agents offline, outdated and revoked, and a locked account', () => {
    const agents = AGENT_LIST.items;
    expect(agents.some((a) => a.status === 'offline')).toBe(true);
    expect(agents.some((a) => a.status === 'revoked')).toBe(true);
    expect(agents.some((a) => a.outdated && a.status === 'online')).toBe(true);
    expect(ACCOUNT_LIST.items.some((a) => a.health.lockedUntil !== null && Date.parse(a.health.lockedUntil) > FIXTURE_NOW)).toBe(true);
  });

  it('give each approved lead with a delivery one posting attempt, on the account it was approved for', () => {
    const delivered = LEADS.filter((lead) => lead.post);
    expect(OUTREACH_POSTS.map((post) => post.jobId).sort()).toEqual(delivered.map((lead) => lead.post?.jobId).sort());
    for (const post of OUTREACH_POSTS) expect(post.accountId).toBe(LEADS.find((lead) => lead.id === post.leadId)?.approval?.accountId);
  });

  it('date everything at or before the fixture clock, except what is scheduled', () => {
    expect(ITEMS.every((i) => Date.parse(i.firstSeenAt) <= FIXTURE_NOW)).toBe(true);
    expect(LEADS.every((l) => Date.parse(l.updatedAt) <= FIXTURE_NOW)).toBe(true);
  });
});

describe('createFakeFetcher', () => {
  const fetcher = createFakeFetcher();

  it('pages items newest first by page number, with the total', async () => {
    const first = await listItems(fetcher, WS, { page: 1, perPage: 50, sort: 'firstSeenAt.desc' });
    expect(first.items).toHaveLength(50);
    expect(first.total).toBe(ITEMS.length);
    const second = await listItems(fetcher, WS, { page: 2, perPage: 50, sort: 'firstSeenAt.desc' });
    expect(second.total).toBe(ITEMS.length);
    const all = [...first.items, ...second.items];
    expect(all).toHaveLength(ITEMS.length);
    expect(all.map((i) => i.firstSeenAt)).toEqual([...all.map((i) => i.firstSeenAt)].sort().reverse());
  });

  it('filters items like the hub', async () => {
    const since = new Date(FIXTURE_NOW - 24 * 3_600_000).toISOString();
    const page = await listItems(fetcher, WS, { page: 1, perPage: 100, sort: 'firstSeenAt.desc', channel: 'facebook', since, q: 'website' });
    expect(page.items.length).toBeGreaterThan(0);
    expect(page.items.every((i) => i.channel === 'facebook' && i.firstSeenAt >= since)).toBe(true);
    const ai = await listItems(fetcher, WS, { page: 1, perPage: 100, sort: 'firstSeenAt.desc', topic: 'ai' });
    expect(ai.items.every((i) => i.topics?.includes('ai'))).toBe(true);
  });

  it('orders leads best first with unscored last, and filters by status and holder', async () => {
    const { items } = await listLeads(fetcher, WS, { limit: 200 });
    const scores = items.map((l) => l.score ?? -1);
    expect(scores).toEqual([...scores].sort((a, b) => b - a));
    expect(items.at(-1)?.score).toBeNull();
    const pending = await listLeads(fetcher, WS, { limit: 5, status: 'pending_approval' });
    expect(pending.items).toHaveLength(3);
    const mine = await listLeads(fetcher, WS, { limit: 200, assignee: 'me' });
    expect(mine.items.every((l) => l.assignee === ME)).toBe(true);
    const pool = await listLeads(fetcher, WS, { limit: 200, assignee: 'none' });
    expect(pool.items.every((l) => l.assignee === null)).toBe(true);
  });

  it('fails an unknown lead with NOT_FOUND and another workspace with FORBIDDEN', async () => {
    await expect(getLead(fetcher, WS, LeadId.parse('1e000000-0000-4000-8000-0000000fffff'))).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(listSources(fetcher, '00000000-0000-4000-8000-000000000000')).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('answers nothing in the empty demo and fails with a code in the error demo', async () => {
    expect((await listSources(createFakeFetcher('empty'), WS)).items).toEqual([]);
    expect((await listItems(createFakeFetcher('empty'), WS, { page: 1, perPage: 50, sort: 'firstSeenAt.desc' })).items).toEqual([]);
    await expect(listLeads(createFakeFetcher('error'), WS, { limit: 50 })).rejects.toMatchObject({ code: 'BUSY' });
  });

  it('keeps the loading demo pending until the read is cancelled', async () => {
    const controller = new AbortController();
    const read = listSources(createFakeFetcher('loading'), WS, controller.signal);
    const settled = await Promise.race([read.then(() => 'settled', () => 'settled'), new Promise((r) => setTimeout(() => r('pending'), 20))]);
    expect(settled).toBe('pending');
    controller.abort();
    await expect(read).rejects.toBeDefined();
  });
});
