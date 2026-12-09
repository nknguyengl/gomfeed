'use client';

import { RouteError } from '@/components/app/route-error';

/** A setup page or the app shell itself that threw while rendering: says so and offers a retry. */
export default function WorkspaceScreenError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <RouteError error={error} reset={reset} />;
}
