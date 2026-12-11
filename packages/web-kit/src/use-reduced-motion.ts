'use client';

import { useSyncExternalStore } from 'react';

const REDUCED = '(prefers-reduced-motion: reduce)';

function onReducedChange(notify: () => void) {
  const list = window.matchMedia(REDUCED);
  list.addEventListener('change', notify);
  return () => list.removeEventListener('change', notify);
}

function reducedNow() {
  return typeof window.matchMedia !== 'function' || window.matchMedia(REDUCED).matches;
}

/** True when the visitor asked for less motion; true on the server, so nothing moves before hydration. */
export function useReducedMotion(): boolean {
  return useSyncExternalStore(onReducedChange, reducedNow, () => true);
}
