'use client';

// One EventSource per tab, opened by the workspace layout on `/api/w/:ws/events` and reopened
// when `:ws` changes. Events are hints that invalidate TanStack Query caches; the API stays the
// source of truth. After a reconnect, or on `resync`, every query of the workspace is invalidated
// because events sent while disconnected are lost.
import { type AccountAlertEvent, HubEvent } from '@gomfeed/contracts';
import { partialMatchKey, type Query, type QueryClient, type QueryKey, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';

import { useHubFetcher } from '@/data/data-source-context';
import { isHubError } from '@/data/hub/errors';
import type { HubFetcher } from '@/data/hub/fetcher';
import { itemListsKey, leadsKey, meQuery, repliesKey, sourcesKey, systemSummaryKey, wsKey } from '@/data/queries';

export type StreamStatus = 'connecting' | 'live' | 'reconnecting';

const RETRY_MIN_MS = 1_000;
const RETRY_MAX_MS = 30_000;
/** Consecutive failed reopens after which the tab asks the hub whether it still belongs there. */
export const CHECK_ACCESS_AFTER_CLOSED = 2;

interface StreamHandlers<E> {
  onEvent: (event: E) => void;
  /** The stream opened for the first time: events sent before then never arrive. */
  onFirstOpen?: () => void;
  /** The stream is open again after a drop: events may have been missed. */
  onReconnect: () => void;
  /** The hub refused to reopen the stream `count` times in a row (backoff keeps the pace). */
  onClosed?: (count: number) => void;
}

/** Reads one message of a stream: the event, or null for one this tab does not know. */
export type StreamParser<E> = (payload: unknown) => E | null;

/** The workspace stream's messages. Unknown event types come from a newer hub: ignored, not fatal. */
export const parseHubEvent: StreamParser<HubEvent> = (payload) => {
  const parsed = HubEvent.safeParse(payload);
  return parsed.success ? parsed.data : null;
};

/**
 * EventSource retries by itself after a dropped connection, but gives up for good on a non-200
 * answer (hub restarting returns 503, an expired session 401). Then a new one is opened with
 * exponential backoff until the hook unmounts. Messages that are not JSON, or that `parse` turns
 * down, are skipped and the stream stays open.
 */
export function useEventStream<E>(url: string | null, parse: StreamParser<E>, handlers: StreamHandlers<E>): StreamStatus {
  const parser = useRef(parse);
  useEffect(() => {
    parser.current = parse;
  });
  const latest = useRef(handlers);
  useEffect(() => {
    latest.current = handlers;
  });
  const [status, setStatus] = useState<StreamStatus>('connecting');

  useEffect(() => {
    if (!url) return;
    let source: EventSource | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let delay = RETRY_MIN_MS;
    let opened = false;
    let dropped = false;
    let stopped = false;
    let closedInARow = 0;

    const open = () => {
      // Same origin: the session cookie goes along; nothing secret in the URL.
      const es = new EventSource(url);
      source = es;
      es.onopen = () => {
        delay = RETRY_MIN_MS;
        closedInARow = 0;
        setStatus('live');
        if (!opened) latest.current.onFirstOpen?.();
        else if (dropped) latest.current.onReconnect();
        opened = true;
        dropped = false;
      };
      es.onmessage = (m: MessageEvent<string>) => {
        let payload: unknown;
        try {
          payload = JSON.parse(m.data);
        } catch {
          return;
        }
        const event = parser.current(payload);
        if (event !== null) latest.current.onEvent(event);
      };
      es.onerror = () => {
        // A stream that never opened is still connecting: there was nothing to miss yet.
        dropped = opened;
        setStatus(opened ? 'reconnecting' : 'connecting');
        if (es.readyState !== EventSource.CLOSED || stopped) return;
        closedInARow += 1;
        latest.current.onClosed?.(closedInARow);
        retryTimer = setTimeout(() => {
          if (!stopped) open();
        }, delay);
        delay = Math.min(delay * 2, RETRY_MAX_MS);
      };
    };
    open();

    return () => {
      stopped = true;
      clearTimeout(retryTimer);
      source?.close();
      setStatus('connecting');
    };
  }, [url]);

  return status;
}

export type AccessCheck = 'ok' | 'signed-out' | 'removed';

/**
 * Whether the session still exists and still belongs to `ws`, asked with a fresh `/api/me`. A
 * network failure (hub down) is 'ok': the stream keeps retrying and the check runs again later.
 */
export async function checkWorkspaceAccess(qc: QueryClient, fetcher: HubFetcher, ws: string): Promise<AccessCheck> {
  try {
    const me = await qc.fetchQuery({ ...meQuery(fetcher), staleTime: 0 });
    return me.workspaces.some((w) => w.id === ws) ? 'ok' : 'removed';
  } catch (error) {
    return isHubError(error, 'NEED_LOGIN') ? 'signed-out' : 'ok';
  }
}

export interface HubEventCallbacks {
  /** The user no longer belongs to the workspace (removed, possibly while the tab was offline). */
  onRemoved: () => void;
  /** The session is gone (expired or signed out in another tab). */
  onSignedOut: () => void;
  /** The owner deleted the workspace: nobody can use it any more. */
  onDeleted: () => void;
  /** An account needs an admin: locked after a checkpoint, or its agent offline while writes wait. */
  onAccountAlert?: (event: AccountAlertEvent) => void;
}

/** Hydrated data that arrives this soon after an event of its key may have been read before it. */
export const HYDRATED_AFTER_EVENT_MS = 10_000;

interface EventMarks {
  /** Queries already set to be read again once their read in flight ends. */
  waiting: WeakSet<Query>;
  /** When each key last had an event, by the browser's clock. */
  lastEvent: Map<string, { queryKey: QueryKey; at: number }>;
}
const marks = new WeakMap<QueryClient, EventMarks>();

function marksOf(qc: QueryClient): EventMarks {
  let m = marks.get(qc);
  if (!m) marks.set(qc, (m = { waiting: new WeakSet(), lastEvent: new Map() }));
  return m;
}

const readAgain = (qc: QueryClient, query: Query) =>
  void qc.invalidateQueries({ queryKey: query.queryKey, exact: true }, { cancelRefetch: false });

/**
 * A read in flight answers with what the hub had when it started, and finishing it marks the data
 * fresh: such a query is read once more after it ends, however many events came meanwhile.
 */
function readAgainAfterFetch(qc: QueryClient, queryKey: QueryKey): void {
  const cache = qc.getQueryCache();
  const { waiting } = marksOf(qc);
  for (const query of cache.findAll({ queryKey, fetchStatus: 'fetching' })) {
    if (waiting.has(query)) continue;
    waiting.add(query);
    const stop = cache.subscribe((event) => {
      if (event.query !== query || (event.type !== 'removed' && query.state.fetchStatus === 'fetching')) return;
      stop();
      waiting.delete(query);
      if (event.type !== 'removed') queueMicrotask(() => readAgain(qc, query));
    });
  }
}

// A burst of events must not cancel the refetch the first one started, or a busy stream would
// keep a list from ever arriving: a refetch in flight is left to finish, then read once more.
function invalidate(qc: QueryClient, queryKey: QueryKey): void {
  marksOf(qc).lastEvent.set(JSON.stringify(queryKey), { queryKey, at: Date.now() });
  readAgainAfterFetch(qc, queryKey);
  void qc.invalidateQueries({ queryKey }, { cancelRefetch: false });
}

/**
 * A page the browser moves to was read by the server, and an event sent meanwhile found nothing to
 * mark in this cache, or a mark the hydrated data then cleared. Data hydrated shortly after an event
 * of its key is read again. Returns the unsubscribe.
 */
export function watchHydration(qc: QueryClient): () => void {
  return qc.getQueryCache().subscribe((event) => {
    const hydrated =
      (event.type === 'added' && event.query.state.data !== undefined && event.query.state.fetchStatus === 'idle') ||
      (event.type === 'updated' && event.action.type === 'setState');
    if (!hydrated) return;
    const since = Date.now() - HYDRATED_AFTER_EVENT_MS;
    const query = event.query;
    for (const mark of marksOf(qc).lastEvent.values()) {
      if (mark.at >= since && partialMatchKey(query.queryKey, mark.queryKey)) {
        queueMicrotask(() => readAgain(qc, query));
        return;
      }
    }
  });
}

/**
 * What one hub event means for the caches of `ws`. Agent events refresh the agent list, the job
 * queue and the accounts (a revocation unassigns accounts; a finished job changes their health).
 * Collect events refresh the sources and the item lists; lead events refresh the lead lists, at
 * most once per LEAD_EVENTS_WINDOW_MS (one pipeline pass sends one event per lead); job events
 * refresh the job pages the same way. Outreach events
 * refresh the posting history, budgets and unknown writes; an account alert also the accounts. A
 * new reply refreshes the reply lists and the unseen count of the nav.
 */
export function applyHubEvent(
  qc: QueryClient,
  ws: string,
  userId: string,
  event: HubEvent,
  { onRemoved, onDeleted, onAccountAlert }: Pick<HubEventCallbacks, 'onRemoved' | 'onAccountAlert'> & Partial<Pick<HubEventCallbacks, 'onDeleted'>>,
): void {
  if (event.workspaceId !== ws) return;
  switch (event.type) {
    case 'member.removed':
      invalidate(qc, wsKey(ws, 'members'));
      if (event.userId === userId) {
        invalidate(qc, ['me']);
        onRemoved();
      }
      break;
    case 'agent.status':
      invalidate(qc, wsKey(ws, 'agents'));
      invalidate(qc, wsKey(ws, 'agent-jobs'));
      invalidate(qc, wsKey(ws, 'accounts'));
      break;
    case 'agent.job':
      // Every job page counts the whole job history, so a burst of job events refetches them once.
      invalidateSoon(qc, ws, 'agent-jobs', wsKey(ws, 'agent-jobs'));
      invalidate(qc, wsKey(ws, 'accounts'));
      break;
    case 'source.run':
      // The prefix covers the list (last run, counts, next run), the nav count and every run history.
      invalidate(qc, sourcesKey(ws));
      break;
    case 'items.changed':
      invalidate(qc, itemListsKey(ws));
      invalidate(qc, systemSummaryKey(ws));
      break;
    case 'lead.changed':
      invalidateSoon(qc, ws, 'leads', leadsKey(ws));
      break;
    case 'outreach.changed':
      invalidate(qc, wsKey(ws, 'outreach'));
      break;
    case 'account.alert':
      invalidate(qc, wsKey(ws, 'accounts'));
      invalidate(qc, wsKey(ws, 'outreach'));
      if (event.alert === 'agent_resting') invalidate(qc, wsKey(ws, 'agents'));
      onAccountAlert?.(event);
      break;
    case 'reply.new':
      invalidate(qc, repliesKey(ws));
      break;
    case 'workspace.deleted':
      // The workspace leaves the switcher; its stream ends after this event.
      invalidate(qc, ['me']);
      onDeleted?.();
      break;
    case 'resync':
      resyncWorkspace(qc, ws);
      break;
  }
}

/** A burst of lead.changed or agent.job events within this window refetches their lists once. */
export const LEAD_EVENTS_WINDOW_MS = 400;
const pendingRefresh = new WeakMap<QueryClient, Set<string>>();

function invalidateSoon(qc: QueryClient, ws: string, name: string, key: readonly unknown[]): void {
  let pending = pendingRefresh.get(qc);
  if (!pending) pendingRefresh.set(qc, (pending = new Set()));
  const slot = `${ws}:${name}`;
  if (pending.has(slot)) return;
  pending.add(slot);
  // Not reset by later events: a steady stream still refreshes every window.
  setTimeout(() => {
    pending.delete(slot);
    invalidate(qc, key);
  }, LEAD_EVENTS_WINDOW_MS);
}

export function resyncWorkspace(qc: QueryClient, ws: string): void {
  invalidate(qc, wsKey(ws));
  // Roles, names and memberships may have changed while events were missed.
  invalidate(qc, ['me']);
}

/**
 * The server read the page's data before the stream opened, so an event sent in between never
 * arrives. The server's clock is not the browser's, so nothing is compared: every query of `ws`
 * is read again once, the ones in flight after they end.
 */
export function catchUpWorkspace(qc: QueryClient, ws: string): void {
  readAgainAfterFetch(qc, wsKey(ws));
  void qc.invalidateQueries({ queryKey: wsKey(ws), predicate: (query) => query.state.data !== undefined }, { cancelRefetch: false });
}

/**
 * Hub events of workspace `ws` for this tab. A stream the hub keeps refusing triggers an access
 * check, so a tab removed from `ws` or signed out does not sit on "Reconnecting" forever.
 */
export function useHubEvents(ws: string, userId: string, { onRemoved, onSignedOut, onDeleted, onAccountAlert }: HubEventCallbacks): StreamStatus {
  const qc = useQueryClient();
  const fetcher = useHubFetcher();
  // The access check outlives a workspace switch: its answer is for a tab still on `ws`.
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    const stop = watchHydration(qc);
    return () => {
      mounted.current = false;
      stop();
    };
  }, [qc]);
  return useEventStream(`/api/w/${encodeURIComponent(ws)}/events`, parseHubEvent, {
    onEvent: (event) => applyHubEvent(qc, ws, userId, event, { onRemoved, onDeleted, onAccountAlert }),
    onFirstOpen: () => catchUpWorkspace(qc, ws),
    onReconnect: () => resyncWorkspace(qc, ws),
    onClosed: (count) => {
      if (count < CHECK_ACCESS_AFTER_CLOSED) return;
      void checkWorkspaceAccess(qc, fetcher, ws).then((result) => {
        if (!mounted.current) return;
        if (result === 'removed') onRemoved();
        else if (result === 'signed-out') onSignedOut();
      });
    },
  });
}
