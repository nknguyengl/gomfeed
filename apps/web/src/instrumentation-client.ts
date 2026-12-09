import { SENTRY_DSN, sentryOptions } from '@/lib/error-reporting';

// Browser error reports. The SDK is fetched only when the build had a DSN, and after the page's own
// scripts, so a build without one ships none of it and no page waits on it.
if (SENTRY_DSN) {
  const dsn = SENTRY_DSN;
  void import('@sentry/nextjs').then((Sentry) => Sentry.init(sentryOptions(dsn)));
}
