import * as Sentry from '@sentry/nextjs';

import { SENTRY_DSN, sentryOptions } from '@/lib/error-reporting';

/** Server and edge error reports, off while the build had no DSN. */
export function register() {
  if (SENTRY_DSN) Sentry.init(sentryOptions(SENTRY_DSN));
}

// Errors of server components, route handlers and the proxy; a no-op while reporting is off.
export const onRequestError = Sentry.captureRequestError;
