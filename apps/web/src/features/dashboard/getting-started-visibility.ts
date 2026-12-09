'use client';

import { useCallback, useSyncExternalStore } from 'react';

import { GETTING_STARTED_COOKIE_MAX_AGE, gettingStartedCookie } from './getting-started-cookie';

// Whether a member hid the getting-started card in a workspace, kept in a cookie per user and
// workspace: the server reads it to draw the page, and it does not follow them to another browser.

const CHANGED = 'gomfeed:getting-started';

function readHidden(name: string): boolean {
  return document.cookie.split('; ').includes(`${name}=1`);
}

function writeHidden(name: string, hidden: boolean): void {
  document.cookie = `${name}=${hidden ? '1' : ''}; path=/; max-age=${hidden ? GETTING_STARTED_COOKIE_MAX_AGE : 0}; samesite=lax`;
  window.dispatchEvent(new Event(CHANGED));
}

function subscribe(onChange: () => void): () => void {
  // The custom event carries this tab's changes; a cookie set in another tab is read when this one is focused again.
  window.addEventListener(CHANGED, onChange);
  window.addEventListener('focus', onChange);
  return () => {
    window.removeEventListener(CHANGED, onChange);
    window.removeEventListener('focus', onChange);
  };
}

/**
 * The hidden flag of the getting-started card for this user and workspace, and a setter every reader
 * in the page follows. `initial` is the value the server read from the same cookie, so hydration
 * draws what the server drew.
 */
export function useGettingStartedHidden(userId: string, ws: string, initial: boolean): [boolean, (hidden: boolean) => void] {
  const name = gettingStartedCookie(userId, ws);
  const hidden = useSyncExternalStore(
    subscribe,
    () => readHidden(name),
    () => initial,
  );
  const setHidden = useCallback((next: boolean) => writeHidden(name, next), [name]);
  return [hidden, setHidden];
}
