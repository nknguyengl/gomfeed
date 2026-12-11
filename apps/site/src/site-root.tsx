import type { Metadata } from 'next';
import { NextIntlClientProvider } from 'next-intl';
import { setRequestLocale } from 'next-intl/server';
import type { ReactNode } from 'react';
import { fontVariables } from '@gomfeed/web-kit/fonts';

import { SITE_URL, type SiteLocale } from './site-config';

import '@gomfeed/web-kit/styles/theme.css';

export const SITE_METADATA: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: { default: 'Gom Feed', template: '%s · Gom Feed' },
};

/**
 * The root of every page in one language. Its pages keep their fixed light palette, so no theme
 * script runs. Client parts get their words as props, so no catalog is sent to the browser.
 */
export function SiteRoot({ locale, children }: { locale: SiteLocale; children: ReactNode }) {
  setRequestLocale(locale);
  return (
    <html lang={locale} className={fontVariables}>
      <body>
        <NextIntlClientProvider locale={locale} messages={null}>
          {children}
        </NextIntlClientProvider>
      </body>
    </html>
  );
}
