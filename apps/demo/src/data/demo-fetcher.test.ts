import type { SourceId } from '@gomfeed/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { claimLead, decideLead, editDraft, getLead, getLeadCounts, listLeads } from '@/data/hub/leads';
import { listPostAccounts } from '@/data/hub/post-accounts';
import { createSource, deleteSource, listSourcePage, listSourceRuns, listSources, runSource, updateSource } from '@/data/hub/sources';

import { createDemoFetcher, POST_AFTER_MS, RUN_FOR_MS } from './demo-fetcher';
import { DEMO_WORKSPACE_ID as WS, ME } from './ids';
import { createSampleHub } from './sample-hub';

const network = vi.fn();
const open = () => {
  const events = { onWritten: vi.fn(), onApproved: vi.fn(), onChanged: vi.fn(), onUnsupported: vi.fn() };
  const hub = createSampleHub(Date.now());
  return { fetcher: createDemoFetcher(hub, events), events, hub };
};

beforeEach(() => {
  vi.useFakeTimers();
  network.mockReset();
  vi.stubGlobal('fetch', network);
});
afterEach(() => {
  expect(network).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('reading the sample workspace', () => {
  it('filters leads by status, channel, score and who handles them', async () => {
    const { fetcher, hub } = open();
    const all = [...hub.data.leads.values()].map(({ lead }) => lead);
    const ids = async (query: Parameters<typeof listLeads>[2]) => (await listLeads(fetcher, WS, query)).items.map((lead) => lead.id).sort();
    const expected = (keep: (lead: (typeof all)[number]) => boolean) => all.filter(keep).map((lead) => lead.id).sort();

    const pending = expected((lead) => lead.status === 'pending_approval');
    expect(pending.length).toBeGreaterThan(1);
    expect(await ids({ status: 'pending_approval', limit: 100 })).toEqual(pending);
    expect(await ids({ channel: 'facebook', limit: 100 })).toEqual(expected((lead) => lead.item.channel === 'facebook'));
    expect(await ids({ minScore: 0.85, limit: 100 })).toEqual(expected((lead) => (lead.score ?? 0) >= 0.85));
    const mine = expected((lead) => lead.assignee === ME);
    expect(mine.length).toBeGreaterThan(0);
    expect(await ids({ assignee: 'me', limit: 100 })).toEqual(mine);
  });

  it('pages through every lead once', async () => {
    const { fetcher, hub } = open();
    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await listLeads(fetcher, WS, { limit: 5, ...(cursor && { cursor }) });
      expect(page.items.length).toBeLessThanOrEqual(5);
      seen.push(...page.items.map((lead) => lead.id));
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    expect(new Set(seen).size).toBe(seen.length);
    expect(seen.length).toBe(hub.data.leads.size);
  });

  it('sorts and searches the sources table', async () => {
    const { fetcher, hub } = open();
    const counts = (await listSourcePage(fetcher, WS, { page: 1, perPage: 100, sort: 'itemCount.desc' })).items.map((source) => source.itemCount);
    expect(counts).toEqual([...counts].sort((a, b) => b - a));
    expect(counts.length).toBe(hub.data.sources.items.length);
    const found = await listSourcePage(fetcher, WS, { page: 1, perPage: 100, q: 'homestay' });
    expect(found.items.length).toBeGreaterThan(0);
    expect(found.items.length).toBeLessThan(counts.length);
  });
});

describe('deciding on a lead', () => {
  async function approve() {
    const demo = open();
    const { fetcher } = demo;
    const [first] = (await listLeads(fetcher, WS, { status: 'pending_approval', limit: 1 })).items;
    const claimed = first!.assignee === ME ? first! : await claimLead(fetcher, WS, first!, 'claim');
    const edited = await editDraft(fetcher, WS, claimed.id, { version: claimed.version, text: 'Chào bạn, bên mình làm được.' });
    const account = (await listPostAccounts(fetcher, WS)).items.find((entry) => entry.platform === edited.item.channel)!;
    const approved = await decideLead(fetcher, WS, edited.id, { version: edited.version, action: 'approve', accountId: account.id });
    return { ...demo, approved };
  }

  it('queues an approved reply, says nothing is posted, then shows it as posted', async () => {
    const { fetcher, events, approved } = await approve();
    expect(approved.status).toBe('approved');
    expect(approved.post?.state).toBe('scheduled');
    expect(events.onWritten).toHaveBeenCalled();
    expect(events.onApproved).toHaveBeenCalledOnce();
    expect(events.onChanged).not.toHaveBeenCalled();

    const before = await getLeadCounts(fetcher, WS);
    await vi.advanceTimersByTimeAsync(POST_AFTER_MS);
    const { lead, events: history } = await getLead(fetcher, WS, approved.id);
    expect(lead.status).toBe('posted');
    expect(lead.draft?.text).toBe('Chào bạn, bên mình làm được.');
    expect(lead.post).toMatchObject({ state: 'posted' });
    expect(new URL(lead.post!.commentUrl!).hostname).toMatch(/example\.com$/);
    expect(history.slice(-3).map((event) => event.kind)).toEqual(['approved', 'dispatched', 'posted']);
    expect((await getLeadCounts(fetcher, WS)).posted).toBe(before.posted + 1);
    expect(events.onChanged).toHaveBeenCalledOnce();
  });

  it('refuses a write made on an old version', async () => {
    const { fetcher, approved, events } = await approve();
    await expect(decideLead(fetcher, WS, approved.id, { version: approved.version - 1, action: 'skip' })).rejects.toThrow();
    expect(events.onApproved).toHaveBeenCalledOnce();
  });

  it('skips a lead without posting', async () => {
    const { fetcher, events } = open();
    const [first] = (await listLeads(fetcher, WS, { status: 'drafted', limit: 1 })).items;
    const claimed = await claimLead(fetcher, WS, first!, 'claim');
    expect((await decideLead(fetcher, WS, claimed.id, { version: claimed.version, action: 'skip' })).status).toBe('skipped');
    await vi.advanceTimersByTimeAsync(POST_AFTER_MS);
    expect((await getLead(fetcher, WS, claimed.id)).lead.status).toBe('skipped');
    expect(events.onApproved).not.toHaveBeenCalled();
  });
});

describe('changing the sources', () => {
  const NEW = { channel: 'threads', action: 'search', params: { q: 'cần thuê làm app' }, backend: 'public', everyMinutes: 30, maxItems: 20 } as const;
  const sourceOf = async (fetcher: ReturnType<typeof open>['fetcher'], id: SourceId) => (await listSources(fetcher, WS)).items.find((source) => source.id === id);

  it('adds, turns off and removes a source', async () => {
    const { fetcher } = open();
    const { id } = await createSource(fetcher, WS, NEW);
    expect(await sourceOf(fetcher, id)).toMatchObject({ enabled: true, itemCount: 0, params: NEW.params });
    await expect(createSource(fetcher, WS, NEW)).rejects.toThrow();
    await updateSource(fetcher, WS, id, { enabled: false });
    expect(await sourceOf(fetcher, id)).toMatchObject({ enabled: false, nextRunAt: null, everyMinutes: 30 });
    await deleteSource(fetcher, WS, id);
    expect(await sourceOf(fetcher, id)).toBeUndefined();
  });

  it('runs a source now and ends with nothing new', async () => {
    const { fetcher, events, hub } = open();
    const { id, itemCount } = hub.data.sources.items[0]!;
    const { runId } = await runSource(fetcher, WS, id);
    expect((await sourceOf(fetcher, id))?.lastRun).toMatchObject({ id: runId, finishedAt: null });
    await vi.advanceTimersByTimeAsync(RUN_FOR_MS);
    expect((await sourceOf(fetcher, id))?.lastRun).toMatchObject({ id: runId, new: 0, errorCode: null });
    expect((await listSourceRuns(fetcher, WS, id)).items[0]?.finishedAt).toBeTruthy();
    expect((await sourceOf(fetcher, id))?.itemCount).toBe(itemCount);
    expect(events.onChanged).toHaveBeenCalledOnce();
  });
});

describe('what the demo leaves out', () => {
  it('refuses it with a clear answer and tells the page', async () => {
    const { fetcher, events } = open();
    const calls: [string, RequestInit?][] = [[`/w/${WS}/llm/providers`], [`/w/${WS}/accounts`, { method: 'POST', body: '{}' }], ['/system/users'], ['https://example.com/']];
    for (const [path, init] of calls) {
      const response = await fetcher(path, init);
      expect(response.status).toBe(404);
      expect(JSON.stringify(await response.json())).toContain('The demo does not have');
    }
    expect(events.onUnsupported).toHaveBeenCalledTimes(calls.length);
  });
});
