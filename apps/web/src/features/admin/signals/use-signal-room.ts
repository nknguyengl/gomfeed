'use client';

import type { SignalRecent } from '@gomfeed/contracts';
import { useQuery } from '@tanstack/react-query';
import { useCallback, useEffect, useReducer, useRef, useState } from 'react';

import { useHubFetcher } from '@/data/data-source-context';
import { systemSignalsQuery } from '@/data/queries';
import { type StreamStatus, useEventStream } from '@/lib/use-hub-events';

import { INITIAL_ROOM, parseSignalMessage, roomReducer, type SignalRoom } from './signal-state';

export const SIGNALS_STREAM_URL = '/api/system/signals/events';
/** At most one snapshot read for a signal the room cannot count by itself, per this long. */
export const RELOAD_EVERY_MS = 30_000;
/** A tab hidden longer than this reads the snapshot again when it comes back. */
export const HIDDEN_RELOAD_MS = 60_000;
/**
 * The snapshot is read again this often while the tab shows: a signal that commits after the
 * snapshot was read, under an id below its `lastEventId`, is counted by the next one.
 */
export const SNAPSHOT_EVERY_MS = 5 * 60_000;

export interface SignalRoomView {
  /** What the screen shows: the live room, or the room as it was when paused. */
  room: SignalRoom | null;
  status: StreamStatus;
  paused: boolean;
  togglePause: () => void;
  error: unknown;
  retry: () => void;
  /** Hears each streamed signal as it arrives while not paused (for the stage's particles). */
  subscribe: (listener: SignalListener) => () => void;
}

export type SignalListener = (event: SignalRecent) => void;

/**
 * The signal room: one snapshot read, then every streamed signal added on top of it. The snapshot
 * is read again whenever signals may have been missed: the stream opened or reopened, the hub sent
 * `resync`, a signal named something only the hub can count, or the tab was hidden a while; and
 * every few minutes in any case.
 */
export function useSignalRoom(): SignalRoomView {
  const fetcher = useHubFetcher();
  const query = useQuery(systemSignalsQuery(fetcher));
  const [state, dispatch] = useReducer(roomReducer, INITIAL_ROOM);
  const { data, refetch } = query;

  useEffect(() => {
    if (data) dispatch({ type: 'snapshot', snapshot: data });
  }, [data]);

  const reread = useCallback(() => void refetch(), [refetch]);

  const listeners = useRef(new Set<SignalListener>());
  const subscribe = useCallback((listener: SignalListener) => {
    listeners.current.add(listener);
    return () => void listeners.current.delete(listener);
  }, []);
  const pausedRef = useRef(false);

  const status = useEventStream(SIGNALS_STREAM_URL, parseSignalMessage, {
    onEvent: (message) => {
      if (message.kind === 'resync') return reread();
      dispatch({ type: 'signal', event: message });
      if (!pausedRef.current) for (const listener of listeners.current) listener(message);
    },
    // A snapshot read before the stream opened may miss what was sent in between.
    onFirstOpen: reread,
    onReconnect: reread,
  });

  const lastReload = useRef(0);
  const reload = state.room?.reload ?? false;
  useEffect(() => {
    if (!reload) return;
    const wait = Math.max(0, lastReload.current + RELOAD_EVERY_MS - Date.now());
    const timer = setTimeout(() => {
      lastReload.current = Date.now();
      reread();
    }, wait);
    return () => clearTimeout(timer);
  }, [reload, reread]);

  useEffect(() => {
    let hiddenAt: number | null = null;
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        hiddenAt = Date.now();
        return;
      }
      if (hiddenAt !== null && Date.now() - hiddenAt > HIDDEN_RELOAD_MS) reread();
      hiddenAt = null;
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, [reread]);

  useEffect(() => {
    const timer = setInterval(() => {
      if (document.visibilityState !== 'hidden') reread();
    }, SNAPSHOT_EVERY_MS);
    return () => clearInterval(timer);
  }, [reread]);

  // Paused, the screen keeps the room it had; the live room keeps counting underneath.
  const [frozen, setFrozen] = useState<SignalRoom | null>(null);
  const live = state.room;
  const togglePause = useCallback(() => setFrozen((was) => (was ? null : live)), [live]);
  useEffect(() => {
    pausedRef.current = frozen !== null;
  }, [frozen]);

  return {
    room: frozen ?? live,
    status,
    paused: frozen !== null,
    togglePause,
    error: live ? null : query.error,
    retry: reread,
    subscribe,
  };
}
