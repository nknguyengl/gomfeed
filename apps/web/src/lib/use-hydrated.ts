import { useSyncExternalStore } from 'react';

const noSubscribe = () => () => {};

/**
 * False while React hydrates the server's HTML, true from the first client render after. What only
 * the browser knows, or what may change in the middle of hydrating, waits for it so both renders match.
 */
export function useHydrated(): boolean {
  return useSyncExternalStore(
    noSubscribe,
    () => true,
    () => false,
  );
}
