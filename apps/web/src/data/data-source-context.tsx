'use client';

import { createContext, type ReactNode, use, useSyncExternalStore } from 'react';

import { browserFetcher, type HubFetcher } from './hub/fetcher';

interface HubContextValue {
  fetcher: HubFetcher;
  /** The moment the server rendered the request: the first client render uses it too. */
  now: number;
  /** False keeps `now` fixed (tests measure relative times against a fixed clock). */
  tick: boolean;
}

const HubContext = createContext<HubContextValue | null>(null);

export function HubFetcherProvider({
  fetcher = browserFetcher,
  now,
  tick = true,
  children,
}: {
  fetcher?: HubFetcher;
  now: number;
  tick?: boolean;
  children: ReactNode;
}) {
  return <HubContext value={{ fetcher, now, tick }}>{children}</HubContext>;
}

function useHubContext(): HubContextValue {
  const value = use(HubContext);
  if (!value) throw new Error('A data hook was used outside HubFetcherProvider');
  return value;
}

/** How the screens call the hub; pass it to the query factories in `data/queries.ts`. */
export function useHubFetcher(): HubFetcher {
  return useHubContext().fetcher;
}

const noSubscribe = () => () => {};

const TICK_MS = 30_000;

/** One clock for every subscriber, so relative times on a screen move together. */
const clock = {
  now: Date.now(),
  listeners: new Set<() => void>(),
  timer: undefined as ReturnType<typeof setInterval> | undefined,
};

function subscribe(listener: () => void) {
  clock.listeners.add(listener);
  if (!clock.timer) {
    clock.now = Date.now();
    clock.timer = setInterval(() => {
      clock.now = Date.now();
      for (const notify of clock.listeners) notify();
    }, TICK_MS);
  }
  return () => {
    clock.listeners.delete(listener);
    if (clock.listeners.size === 0 && clock.timer) {
      clearInterval(clock.timer);
      clock.timer = undefined;
    }
  };
}

/**
 * "Now" for relative times. The server render and the hydrating render use the request's clock, so
 * they agree; after that the clock ticks every 30 seconds.
 */
export function useNow(): number {
  const { now, tick } = useHubContext();
  return useSyncExternalStore(
    tick ? subscribe : noSubscribe,
    () => (tick ? clock.now : now),
    () => now,
  );
}
