'use client';

import { createContext, type ReactNode, use, useMemo } from 'react';

import type { AppLocale } from '@/i18n/config';
import { authClient, authError, reachAuth } from '@/lib/auth-client';
import { hardNavigate } from '@/lib/hard-navigate';

/**
 * What the screens ask of the place they run in, beyond reading the hub through its fetcher. The app
 * answers with its server action, its session and full page loads; the static demo on gomfeed.com,
 * which has no server and no session, answers in the page.
 */
export interface AppAdapter {
  /** Keeps the interface language chosen; the caller then renders the route again. */
  setLocale: (locale: AppLocale) => Promise<void>;
  /** Ends the session at the hub; rejects when it is still open. */
  endSession: () => Promise<void>;
  /** Leaves for `href`, an app path, with a full page load. */
  leave: (href: string) => void;
}

const HUB_ADAPTER: Omit<AppAdapter, 'setLocale'> = {
  endSession: async () => {
    const { error } = await reachAuth(() => authClient.signOut());
    if (error) throw authError(error, 'Sign-out failed');
  },
  leave: (href) => hardNavigate(href),
};

const AppAdapterContext = createContext<Partial<AppAdapter>>({});

/**
 * `setLocale` always comes from outside: the app's is a server action, which a static export cannot
 * even import. The others fall back to the hub's session and the browser's navigation.
 */
export function AppAdapterProvider({ children, setLocale, endSession, leave }: Pick<AppAdapter, 'setLocale'> & Partial<AppAdapter> & { children: ReactNode }) {
  const value = useMemo(() => ({ setLocale, endSession, leave }), [setLocale, endSession, leave]);
  return <AppAdapterContext value={value}>{children}</AppAdapterContext>;
}

const noLocale: AppAdapter['setLocale'] = () => Promise.reject(new Error('Choosing a language needs an AppAdapterProvider'));

export function useAppAdapter(): AppAdapter {
  const { setLocale = noLocale, endSession = HUB_ADAPTER.endSession, leave = HUB_ADAPTER.leave } = use(AppAdapterContext);
  return { setLocale, endSession, leave };
}
