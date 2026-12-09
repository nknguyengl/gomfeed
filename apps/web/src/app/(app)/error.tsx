'use client';

import { RouteError } from '@/components/app/route-error';

/**
 * A page outside a workspace that threw while rendering, mostly the hub being down while the home,
 * sign-in or workspace pages ask who is signed in: the root layout and theme stay, with a retry.
 */
export default function RootError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <main className="flex min-h-svh items-center justify-center p-6">
      <RouteError error={error} reset={reset} />
    </main>
  );
}
