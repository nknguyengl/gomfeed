'use client';

import { AdminRouteError } from '@/features/admin/admin-route-error';

/** A back-office page that threw while rendering: the frame stays, the page says so. */
export default function AdminError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <AdminRouteError error={error} reset={reset} />;
}
