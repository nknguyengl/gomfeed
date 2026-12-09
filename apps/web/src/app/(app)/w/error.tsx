'use client';

import { RouteError } from '@/components/app/route-error';

/**
 * The workspace layout itself threw (the hub is down, the member list failed): there is no shell
 * to keep, so the error takes the page.
 */
export default function WorkspaceError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <main className="mx-auto flex min-h-svh w-full max-w-lg flex-col justify-center p-6">
      <RouteError error={error} reset={reset} />
    </main>
  );
}
