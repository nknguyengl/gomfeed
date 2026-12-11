'use client';

import { NextIntlClientProvider } from 'next-intl';
import { useEffect, useSyncExternalStore } from 'react';

import { ErrorState } from '@/components/app/error-state';
import { DEFAULT_LOCALE, FORMATS, LOCALE_COOKIE, resolveLocale, TIME_ZONE } from '@/i18n/config';
import { SENTRY_DSN } from '@/lib/error-reporting';
import { GLOBAL_ERROR_MESSAGES as MESSAGES } from '@/i18n/global-error-messages';

import '@gomfeed/web-kit/styles/theme.css';

const noSubscribe = () => () => {};

function cookieLocale() {
  const entry = document.cookie.split('; ').find((c) => c.startsWith(`${LOCALE_COOKIE}=`));
  return resolveLocale(entry?.slice(LOCALE_COOKIE.length + 1));
}

/**
 * The root layout itself failed, so its providers are gone: this page brings its own document and
 * strings, in the language the cookie asks for once in the browser.
 */
export default function GlobalError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const locale = useSyncExternalStore(noSubscribe, cookieLocale, () => DEFAULT_LOCALE);
  // Reported (scrubbed) when Sentry is on; its SDK stays out of the bundle otherwise.
  useEffect(() => {
    if (SENTRY_DSN) void import('@sentry/nextjs').then((Sentry) => Sentry.captureException(error));
  }, [error]);
  return (
    <html lang={locale}>
      <body>
        <NextIntlClientProvider locale={locale} messages={MESSAGES[locale]} timeZone={TIME_ZONE} formats={FORMATS}>
          <main className="mx-auto flex min-h-svh w-full max-w-lg flex-col justify-center p-6">
            <ErrorState message={MESSAGES[locale].errors.load} onRetry={reset} />
          </main>
        </NextIntlClientProvider>
      </body>
    </html>
  );
}
