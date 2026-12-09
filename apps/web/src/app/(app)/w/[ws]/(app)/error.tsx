'use client';

import { RouteError } from '@/components/app/route-error';

/** A workspace screen that threw while rendering: the app shell stays, the screen says so and offers a retry. */
export default function AppScreenError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <RouteError error={error} reset={reset} />;
}
