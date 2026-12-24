import { HubEvent } from '@gomfeed/contracts';
import { dehydrate, hydrate, QueryClient, QueryObserver } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { HubFetcher } from '@/data/hub/fetcher';
import type { LeadsSearch } from '@/data/query-adapters';
import type { HubPageQuery } from '@/lib/data-table-hub-query';
import {
  accountsQuery,
  agentsQuery,
  itemsQuery,
  leadDetailQuery,
  leadsQuery,
  repliesUnseenQuery,
  sourceRunsQuery,
  sourcesQuery,
  wsKey,
} from '@/data/queries';
import { LEAD_DETAILS } from '@/test/fixtures/leads';
import { TEST_ME, TEST_MEMBER_ID, TEST_WORKSPACE_ID as WS } from '@/test/workspace';

import {
  applyHubEvent,
  catchUpWorkspace,
  checkWorkspaceAccess,
  HYDRATED_AFTER_EVENT_MS,
  LEAD_EVENTS_WINDOW_MS,
  parseHubEvent,
  resyncWorkspace,
  useEventStream,
  watchHydration,
} from './use-hub-events';

const OTHER_WS = '0193a000-0000-7000-8000-000000000002';
const USER = '0193a000-0000-7000-8000-0000000000d1';
const OTHER_USER = '0193a000-0000-7000-8000-0000000000d2';
const fetcher: HubFetcher = () => Promise.reject(new Error('not read in these tests'));
const noop = { onRemoved: () => undefined };
const ALL_ITEMS: HubPageQuery = { page: 1, perPage: 50, sort: 'firstSeenAt.desc' };
const AI_ITEMS: HubPageQuery = { ...ALL_ITEMS, page: 2, topic: 'ai' };
const ALL_LEADS: LeadsSearch = { status: null, assignee: null, minScore: null, channel: null, since: 'all' };
const SEARCHED_LEADS: LeadsSearch = { ...ALL_LEADS, assignee: 'me' };

function answer(status: number, body: unknown): HubFetcher {
  return vi.fn(() => Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })));
}

function clientWithCachedMe() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  // A cached, still-fresh `me` must not answer the check: it asks the hub again.
  qc.setQueryData(['me'], TEST_ME);
  return qc;
}

describe('checkWorkspaceAccess', () => {
  it('is ok while the workspace is still among the memberships', async () => {
    const read = answer(200, TEST_ME);
    await expect(checkWorkspaceAccess(clientWithCachedMe(), read, WS)).resolves.toBe('ok');
    expect(read).toHaveBeenCalledOnce();
  });

  it('reports a removal when the workspace is gone from a fresh me', async () => {
    const me = { ...TEST_ME, workspaces: TEST_ME.workspaces.map((w) => ({ ...w, id: OTHER_WS })) };
    await expect(checkWorkspaceAccess(clientWithCachedMe(), answer(200, me), WS)).resolves.toBe('removed');
  });

  it('reports a sign-out when the session is gone', async () => {
    const read = answer(401, { error: { code: 'NEED_LOGIN', message: 'Sign in first' } });
    await expect(checkWorkspaceAccess(clientWithCachedMe(), read, WS)).resolves.toBe('signed-out');
  });

  it('stays ok while the hub is unreachable, so the stream just keeps retrying', async () => {
    const read: HubFetcher = () => Promise.reject(new TypeError('Failed to fetch'));
    await expect(checkWorkspaceAccess(clientWithCachedMe(), read, WS)).resolves.toBe('ok');
  });
});

describe('applyHubEvent', () => {
  const AGENT = '0193a000-0000-7000-8000-0000000000b1';
  const JOB = '0193a000-0000-7000-8000-0000000000f1';
  const page = { pages: [{ items: [], nextCursor: null }], pageParams: [null] };
  const itemPage = { items: [], total: 0, page: 1, perPage: 50 };

  function seeded() {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
    qc.setQueryData(agentsQuery(fetcher, WS).queryKey, { items: [], minVersion: '0.1.0' });
    qc.setQueryData(wsKey(WS, 'agent-jobs'), { items: [] });
    qc.setQueryData(wsKey(WS, 'members'), { members: [], total: 0 });
    qc.setQueryData(accountsQuery(fetcher, WS).queryKey, { items: [] });
    return qc;
  }
  const invalidated = (qc: QueryClient, key: readonly unknown[]) => qc.getQueryState(key)?.isInvalidated;
  const apply = (qc: QueryClient, event: unknown, callbacks = noop) => applyHubEvent(qc, WS, USER, HubEvent.parse(event), callbacks);

  it('marks the agents, the job queue and the accounts stale on agent.status', () => {
    const qc = seeded();
    apply(qc, { type: 'agent.status', workspaceId: WS, agentId: AGENT, status: 'online' });
    expect(invalidated(qc, agentsQuery(fetcher, WS).queryKey)).toBe(true);
    expect(invalidated(qc, wsKey(WS, 'agent-jobs'))).toBe(true);
    expect(invalidated(qc, accountsQuery(fetcher, WS).queryKey)).toBe(true);
    expect(invalidated(qc, wsKey(WS, 'members'))).toBe(false);
  });

  it('marks the accounts stale on agent.job at once and the job pages once the window ends, but not the agents', () => {
    const qc = seeded();
    vi.useFakeTimers();
    try {
      apply(qc, { type: 'agent.job', workspaceId: WS, agentId: AGENT, jobId: JOB });
      expect(invalidated(qc, accountsQuery(fetcher, WS).queryKey)).toBe(true);
      expect(invalidated(qc, wsKey(WS, 'agent-jobs'))).toBe(false);
      vi.advanceTimersByTime(LEAD_EVENTS_WINDOW_MS);
    } finally {
      vi.useRealTimers();
    }
    expect(invalidated(qc, wsKey(WS, 'agent-jobs'))).toBe(true);
    expect(invalidated(qc, agentsQuery(fetcher, WS).queryKey)).toBe(false);
  });

  it('refetches the job pages once for a burst of agent.job events, apart from the lead window', () => {
    const qc = seeded();
    const invalidate = vi.spyOn(qc, 'invalidateQueries');
    vi.useFakeTimers();
    try {
      apply(qc, { type: 'lead.changed', workspaceId: WS, leadId: '0193a000-0000-7000-8000-000000000e01' });
      for (let i = 0; i < 20; i++) {
        apply(qc, { type: 'agent.job', workspaceId: WS, agentId: AGENT, jobId: `0193a000-0000-7000-8000-${String(i).padStart(12, '0')}` });
      }
      const jobRefreshes = () => invalidate.mock.calls.filter(([filters]) => JSON.stringify(filters?.queryKey) === JSON.stringify(['ws', WS, 'agent-jobs'])).length;
      expect(jobRefreshes()).toBe(0);
      vi.advanceTimersByTime(LEAD_EVENTS_WINDOW_MS);
      expect(jobRefreshes()).toBe(1);
      expect(invalidate).toHaveBeenCalledWith({ queryKey: ['ws', WS, 'leads'] }, { cancelRefetch: false });
    } finally {
      vi.useRealTimers();
    }
  });

  it('marks the sources and their run histories stale on source.run', () => {
    const qc = seeded();
    const SOURCE = '0193a000-0000-7000-8000-000000000a01';
    qc.setQueryData(sourcesQuery(fetcher, WS).queryKey, { items: [], collecting: true });
    qc.setQueryData(sourceRunsQuery(fetcher, WS, SOURCE).queryKey, { items: [] });
    apply(qc, { type: 'source.run', workspaceId: WS, sourceId: SOURCE, runId: '0193a000-0000-7000-8000-000000000b01' });
    expect(invalidated(qc, sourcesQuery(fetcher, WS).queryKey)).toBe(true);
    expect(invalidated(qc, sourceRunsQuery(fetcher, WS, SOURCE).queryKey)).toBe(true);
    expect(invalidated(qc, agentsQuery(fetcher, WS).queryKey)).toBe(false);
  });

  it('marks every item list stale on items.changed, and nothing else', () => {
    const qc = seeded();
    qc.setQueryData(itemsQuery(fetcher, WS, ALL_ITEMS).queryKey, itemPage);
    qc.setQueryData(itemsQuery(fetcher, WS, AI_ITEMS).queryKey, itemPage);
    qc.setQueryData(wsKey(WS, 'items', 'versions', 'x'), { items: [] });
    apply(qc, { type: 'items.changed', workspaceId: WS });
    expect(invalidated(qc, itemsQuery(fetcher, WS, ALL_ITEMS).queryKey)).toBe(true);
    expect(invalidated(qc, itemsQuery(fetcher, WS, AI_ITEMS).queryKey)).toBe(true);
    expect(invalidated(qc, wsKey(WS, 'items', 'versions', 'x'))).toBe(false);
  });

  it('marks every lead list and the open lead stale on lead.changed, once the window ends', () => {
    const qc = seeded();
    const LEAD = '0193a000-0000-7000-8000-000000000e01';
    qc.setQueryData(leadsQuery(fetcher, WS, ALL_LEADS).queryKey, page);
    qc.setQueryData(leadsQuery(fetcher, WS, SEARCHED_LEADS).queryKey, page);
    qc.setQueryData(leadDetailQuery(fetcher, WS, LEAD).queryKey, LEAD_DETAILS.values().next().value);
    qc.setQueryData(wsKey(WS, 'lead-settings'), {});
    vi.useFakeTimers();
    try {
      apply(qc, { type: 'lead.changed', workspaceId: WS, leadId: LEAD });
      expect(invalidated(qc, leadsQuery(fetcher, WS, ALL_LEADS).queryKey)).toBe(false);
      vi.advanceTimersByTime(LEAD_EVENTS_WINDOW_MS);
    } finally {
      vi.useRealTimers();
    }
    expect(invalidated(qc, leadsQuery(fetcher, WS, ALL_LEADS).queryKey)).toBe(true);
    expect(invalidated(qc, leadsQuery(fetcher, WS, SEARCHED_LEADS).queryKey)).toBe(true);
    expect(invalidated(qc, leadDetailQuery(fetcher, WS, LEAD).queryKey)).toBe(true);
    expect(invalidated(qc, wsKey(WS, 'lead-settings'))).toBe(false);
  });

  it('refetches the lead lists once for a burst of lead.changed events, leaving a refetch in flight alone', () => {
    const qc = seeded();
    const invalidate = vi.spyOn(qc, 'invalidateQueries');
    vi.useFakeTimers();
    try {
      for (let i = 0; i < 20; i++) {
        apply(qc, { type: 'lead.changed', workspaceId: WS, leadId: `0193a000-0000-7000-8000-${String(i).padStart(12, '0')}` });
      }
      expect(invalidate).not.toHaveBeenCalled();
      vi.advanceTimersByTime(LEAD_EVENTS_WINDOW_MS);
      expect(invalidate).toHaveBeenCalledTimes(1);
      expect(invalidate).toHaveBeenCalledWith({ queryKey: ['ws', WS, 'leads'] }, { cancelRefetch: false });
      // The next event after the window starts a new one.
      apply(qc, { type: 'lead.changed', workspaceId: WS, leadId: '0193a000-0000-7000-8000-000000000e01' });
      vi.advanceTimersByTime(LEAD_EVENTS_WINDOW_MS);
      expect(invalidate).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('marks the outreach queries stale on outreach.changed, but not the accounts', () => {
    const qc = seeded();
    qc.setQueryData(wsKey(WS, 'outreach', 'budgets'), { items: [] });
    apply(qc, { type: 'outreach.changed', workspaceId: WS });
    expect(invalidated(qc, wsKey(WS, 'outreach', 'budgets'))).toBe(true);
    expect(invalidated(qc, accountsQuery(fetcher, WS).queryKey)).toBe(false);
  });

  it('hands an account alert to the shell and refreshes the accounts and the outreach queries', () => {
    const qc = seeded();
    qc.setQueryData(wsKey(WS, 'outreach', 'budgets'), { items: [] });
    const onAccountAlert = vi.fn();
    const event = HubEvent.parse({ type: 'account.alert', workspaceId: WS, accountId: '0193a000-0000-7000-8000-0000000000c1', alert: 'locked' });
    applyHubEvent(qc, WS, USER, event, { ...noop, onAccountAlert });
    expect(onAccountAlert).toHaveBeenCalledWith(event);
    expect(invalidated(qc, accountsQuery(fetcher, WS).queryKey)).toBe(true);
    expect(invalidated(qc, wsKey(WS, 'outreach', 'budgets'))).toBe(true);
  });

  it('reads the agents again when an alert says one started to rest, not for a locked account', () => {
    const accountId = '0193a000-0000-7000-8000-0000000000c1';
    const locked = seeded();
    apply(locked, { type: 'account.alert', workspaceId: WS, accountId, alert: 'locked' });
    expect(invalidated(locked, agentsQuery(fetcher, WS).queryKey)).toBe(false);
    const resting = seeded();
    apply(resting, { type: 'account.alert', workspaceId: WS, accountId, alert: 'agent_resting' });
    expect(invalidated(resting, agentsQuery(fetcher, WS).queryKey)).toBe(true);
  });

  it('marks the reply lists and the unseen count stale on reply.new, and nothing else', () => {
    const qc = seeded();
    qc.setQueryData(wsKey(WS, 'replies', 'list', false), page);
    qc.setQueryData(repliesUnseenQuery(fetcher, WS).queryKey, { count: 3 });
    apply(qc, { type: 'reply.new', workspaceId: WS, replyId: '0193a000-0000-7000-8000-000000000f21', leadId: '0193a000-0000-7000-8000-000000000e01' });
    expect(invalidated(qc, wsKey(WS, 'replies', 'list', false))).toBe(true);
    expect(invalidated(qc, repliesUnseenQuery(fetcher, WS).queryKey)).toBe(true);
    expect(invalidated(qc, agentsQuery(fetcher, WS).queryKey)).toBe(false);
  });

  it('tells the shell when this user is the member removed, and not for someone else', () => {
    const qc = seeded();
    const onRemoved = vi.fn();
    apply(qc, { type: 'member.removed', workspaceId: WS, memberId: TEST_MEMBER_ID, userId: OTHER_USER }, { onRemoved });
    expect(onRemoved).not.toHaveBeenCalled();
    expect(invalidated(qc, wsKey(WS, 'members'))).toBe(true);
    apply(qc, { type: 'member.removed', workspaceId: WS, memberId: TEST_MEMBER_ID, userId: USER }, { onRemoved });
    expect(onRemoved).toHaveBeenCalledOnce();
  });

  it('tells the shell when the workspace is deleted, and drops it from the workspace list', () => {
    const qc = seeded();
    qc.setQueryData(['me'], TEST_ME);
    const onDeleted = vi.fn();
    const onRemoved = vi.fn();
    applyHubEvent(qc, WS, USER, HubEvent.parse({ type: 'workspace.deleted', workspaceId: OTHER_WS }), { onRemoved, onDeleted });
    expect(onDeleted).not.toHaveBeenCalled();
    applyHubEvent(qc, WS, USER, HubEvent.parse({ type: 'workspace.deleted', workspaceId: WS }), { onRemoved, onDeleted });
    expect(onDeleted).toHaveBeenCalledOnce();
    expect(onRemoved).not.toHaveBeenCalled();
    expect(invalidated(qc, ['me'])).toBe(true);
  });

  it('ignores an event of another workspace', () => {
    const qc = seeded();
    apply(qc, { type: 'agent.status', workspaceId: OTHER_WS, agentId: AGENT, status: 'offline' });
    expect(invalidated(qc, agentsQuery(fetcher, WS).queryKey)).toBe(false);
  });
});

/** A sources query whose reads the test answers by hand, watched so that it reads when invalidated. */
function watchedSources(qc: QueryClient) {
  const reads: { resolve: (version: number) => void }[] = [];
  const observer = new QueryObserver(qc, {
    queryKey: wsKey(WS, 'sources'),
    queryFn: () => new Promise<number>((resolve) => reads.push({ resolve })),
    staleTime: Infinity,
  });
  const stop = observer.subscribe(() => undefined);
  return { reads, stop, data: () => qc.getQueryData<number>(wsKey(WS, 'sources')) };
}

const sourceRun = { type: 'source.run', workspaceId: WS, sourceId: '0193a000-0000-7000-8000-000000000a01', runId: '0193a000-0000-7000-8000-000000000b01' };

describe('an event during a read', () => {
  it('reads once more after the read in flight ends, however many events came meanwhile', async () => {
    const qc = new QueryClient();
    const sources = watchedSources(qc);
    sources.reads[0]!.resolve(1);
    await vi.waitFor(() => expect(sources.data()).toBe(1));

    applyHubEvent(qc, WS, USER, HubEvent.parse(sourceRun), noop);
    expect(sources.reads).toHaveLength(2);
    // The hub moves on while that read is out; two more events join it.
    applyHubEvent(qc, WS, USER, HubEvent.parse(sourceRun), noop);
    applyHubEvent(qc, WS, USER, HubEvent.parse(sourceRun), noop);
    expect(sources.reads).toHaveLength(2);
    sources.reads[1]!.resolve(2);
    await vi.waitFor(() => expect(sources.reads).toHaveLength(3));
    sources.reads[2]!.resolve(3);
    await vi.waitFor(() => expect(sources.data()).toBe(3));
    expect(sources.reads).toHaveLength(3);
    sources.stop();
  });
});

describe('catching up', () => {
  it('reads again every query of the workspace that has data, whatever clock set its time', () => {
    const qc = new QueryClient();
    // A server ahead of the browser: its read looks newer than the open.
    qc.setQueryData(wsKey(WS, 'sources'), [], { updatedAt: Date.now() + 60_000 });
    qc.setQueryData(wsKey(WS, 'leads', 'nav-count'), [], { updatedAt: 1_000 });
    qc.setQueryData(wsKey(OTHER_WS, 'sources'), [], { updatedAt: 1_000 });
    const invalidate = vi.spyOn(qc, 'invalidateQueries');
    catchUpWorkspace(qc, WS);
    expect(qc.getQueryState(wsKey(WS, 'sources'))?.isInvalidated).toBe(true);
    expect(qc.getQueryState(wsKey(WS, 'leads', 'nav-count'))?.isInvalidated).toBe(true);
    expect(qc.getQueryState(wsKey(OTHER_WS, 'sources'))?.isInvalidated).toBe(false);
    expect(invalidate.mock.calls[0]?.[1]).toEqual({ cancelRefetch: false });
  });

  it('reads a query whose first read is in flight at the open again once it ends', async () => {
    const qc = new QueryClient();
    const sources = watchedSources(qc);
    catchUpWorkspace(qc, WS);
    sources.reads[0]!.resolve(1);
    await vi.waitFor(() => expect(sources.reads).toHaveLength(2));
    sources.stop();
  });

  it('reads the whole workspace and who the user is again after a resync', () => {
    const qc = new QueryClient();
    qc.setQueryData(['me'], TEST_ME);
    qc.setQueryData(wsKey(WS, 'sources'), []);
    resyncWorkspace(qc, WS);
    expect(qc.getQueryState(['me'])?.isInvalidated).toBe(true);
    expect(qc.getQueryState(wsKey(WS, 'sources'))?.isInvalidated).toBe(true);
  });
});

describe('hydrated after an event', () => {
  function serverState(version: number) {
    const server = new QueryClient();
    server.setQueryData(wsKey(WS, 'sources'), version);
    return dehydrate(server);
  }

  afterEach(() => vi.useRealTimers());

  it('reads again data the server read before an event that has just come', async () => {
    const qc = new QueryClient();
    const stop = watchHydration(qc);
    applyHubEvent(qc, WS, USER, HubEvent.parse(sourceRun), noop);
    hydrate(qc, serverState(1));
    await vi.waitFor(() => expect(qc.getQueryState(wsKey(WS, 'sources'))?.isInvalidated).toBe(true));
    stop();
  });

  it('leaves data hydrated long after the last event alone', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const qc = new QueryClient();
    const stop = watchHydration(qc);
    applyHubEvent(qc, WS, USER, HubEvent.parse(sourceRun), noop);
    vi.setSystemTime(Date.now() + HYDRATED_AFTER_EVENT_MS + 1);
    hydrate(qc, serverState(1));
    await Promise.resolve();
    expect(qc.getQueryState(wsKey(WS, 'sources'))?.isInvalidated).toBe(false);
    stop();
  });
});

/** Just enough of EventSource for the hook: the test drives open, error and close by hand. */
class FakeEventSource {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 2;
  static all: FakeEventSource[] = [];
  readyState = FakeEventSource.CONNECTING;
  onopen: (() => void) | null = null;
  onmessage: ((m: MessageEvent<string>) => void) | null = null;
  onerror: (() => void) | null = null;
  readonly url: string;
  constructor(url: string) {
    this.url = url;
    FakeEventSource.all.push(this);
  }
  open() {
    this.readyState = FakeEventSource.OPEN;
    this.onopen?.();
  }
  /** A dropped connection the browser retries itself, or a refusal it gives up on. */
  fail(closed: boolean) {
    this.readyState = closed ? FakeEventSource.CLOSED : FakeEventSource.CONNECTING;
    this.onerror?.();
  }
  send(data: unknown) {
    this.onmessage?.({ data: JSON.stringify(data) } as MessageEvent<string>);
  }
  close() {
    this.readyState = FakeEventSource.CLOSED;
  }
}

describe('useEventStream', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    FakeEventSource.all = [];
  });

  function mount() {
    vi.stubGlobal('EventSource', FakeEventSource);
    const handlers = { onEvent: vi.fn(), onFirstOpen: vi.fn(), onReconnect: vi.fn(), onClosed: vi.fn() };
    const hook = renderHook(() => useEventStream('/api/w/x/events', parseHubEvent, handlers));
    return { hook, handlers, source: () => FakeEventSource.all.at(-1)! };
  }

  it('is connecting until it opens, then live, catching up once and not resyncing', () => {
    const { hook, handlers, source } = mount();
    expect(hook.result.current).toBe('connecting');
    act(() => source().open());
    expect(hook.result.current).toBe('live');
    expect(handlers.onFirstOpen).toHaveBeenCalledOnce();
    expect(handlers.onReconnect).not.toHaveBeenCalled();
  });

  it('stays connecting when it fails before ever opening: there was nothing to miss', () => {
    const { hook, handlers, source } = mount();
    act(() => source().fail(false));
    expect(hook.result.current).toBe('connecting');
    act(() => source().open());
    expect(handlers.onReconnect).not.toHaveBeenCalled();
  });

  it('is reconnecting after a drop and resyncs once it is open again', () => {
    const { hook, handlers, source } = mount();
    act(() => source().open());
    act(() => source().fail(false));
    expect(hook.result.current).toBe('reconnecting');
    act(() => source().open());
    expect(hook.result.current).toBe('live');
    expect(handlers.onReconnect).toHaveBeenCalledOnce();
    expect(handlers.onFirstOpen).toHaveBeenCalledOnce();
  });

  it('opens a new stream with backoff after the hub refuses one, counting the refusals', () => {
    vi.useFakeTimers();
    const { handlers, source } = mount();
    act(() => source().open());
    act(() => source().fail(true));
    expect(handlers.onClosed).toHaveBeenLastCalledWith(1);
    expect(FakeEventSource.all).toHaveLength(1);
    act(() => vi.advanceTimersByTime(1_000));
    expect(FakeEventSource.all).toHaveLength(2);
    act(() => source().fail(true));
    expect(handlers.onClosed).toHaveBeenLastCalledWith(2);
    act(() => vi.advanceTimersByTime(1_999));
    expect(FakeEventSource.all).toHaveLength(2);
    act(() => vi.advanceTimersByTime(1));
    expect(FakeEventSource.all).toHaveLength(3);
  });

  it('hands on the events it knows and skips the rest', () => {
    const { handlers, source } = mount();
    act(() => source().open());
    act(() => source().send({ type: 'items.changed', workspaceId: WS }));
    act(() => source().send({ type: 'from.a.newer.hub', workspaceId: WS }));
    act(() => source().onmessage?.({ data: 'not json' } as MessageEvent<string>));
    expect(handlers.onEvent).toHaveBeenCalledExactlyOnceWith({ type: 'items.changed', workspaceId: WS });
  });

  it('closes the stream when unmounted', () => {
    const { hook, source } = mount();
    const first = source();
    hook.unmount();
    expect(first.readyState).toBe(FakeEventSource.CLOSED);
  });
});
