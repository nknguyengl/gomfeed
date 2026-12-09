'use client';

import { MutationCache, QueryCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { type ReactNode, useEffect, useRef, useState } from 'react';

import { HubFetcherProvider } from '@/data/data-source-context';
import { isHubError } from '@/data/hub/errors';
import { queryClientDefaults } from '@/data/query-client';
import { currentPath, hardNavigate, loginHref } from '@/lib/hard-navigate';

export interface HubErrorActions {
  /** Leaves for the login page with a full load, coming back to `next`. */
  toLogin: (next: string) => void;
  /** Reads `/api/me` again and renders the page again on the server. */
  refreshMe: () => void;
}

/**
 * What a failed query or mutation means for the whole app. The session ended while the tab was
 * open: sign in again and come back here. FORBIDDEN: the role may have changed (the hub sends no
 * event for that), so read `me` and the page again; the screen shows its own error meanwhile.
 */
export function onHubError(error: unknown, actions: HubErrorActions): void {
  if (isHubError(error, 'NEED_LOGIN')) actions.toLogin(currentPath());
  else if (isHubError(error, 'FORBIDDEN')) actions.refreshMe();
}

function TabData({ now, children }: { now: number; children: ReactNode }) {
  const router = useRouter();
  // The cache outlives renders, so its handlers reach the router through a ref.
  const routerRef = useRef(router);
  useEffect(() => {
    routerRef.current = router;
  }, [router]);
  const [client] = useState(() => {
    const actions: HubErrorActions = {
      toLogin: (next) => hardNavigate(loginHref(next)),
      refreshMe: () => {
        void client.invalidateQueries({ queryKey: ['me'] });
        routerRef.current.refresh();
      },
    };
    const client: QueryClient = new QueryClient({
      ...queryClientDefaults,
      queryCache: new QueryCache({ onError: (error) => onHubError(error, actions) }),
      mutationCache: new MutationCache({ onError: (error) => onHubError(error, actions) }),
    });
    return client;
  });
  return (
    <QueryClientProvider client={client}>
      <HubFetcherProvider now={now}>{children}</HubFetcherProvider>
    </QueryClientProvider>
  );
}

/**
 * Where the screens' data comes from: the hub through `/api`, cached by one query client for the
 * tab. Pages prefetch on the server and hand their cache over in a `HydrationBoundary`, so the
 * first paint already has the rows. `now` is the request's clock, for relative times that hydrate.
 * Another user signing in on this tab gets a cache of their own (`userId` keys it).
 */
export function DataProvider({ now, userId, children }: { now: number; userId: string | null; children: ReactNode }) {
  return (
    <TabData key={userId ?? 'anonymous'} now={now}>
      {children}
    </TabData>
  );
}
