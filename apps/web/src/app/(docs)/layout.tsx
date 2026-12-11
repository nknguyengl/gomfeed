import { i18nProvider } from 'fumadocs-ui/i18n';
import type { Metadata } from 'next';
import { getLocale } from 'next-intl/server';
import type { ReactNode } from 'react';
import { docsTranslations } from '@gomfeed/web-kit/docs/translations';
import { fontVariables } from '@gomfeed/web-kit/fonts';

import { requestOrigin } from '@/data/request-origin';
import { DocsProvider } from '@/features/docs/docs-provider';
import { docsI18n } from '@/lib/docs-i18n';

import '@gomfeed/web-kit/docs/docs.css';

export async function generateMetadata(): Promise<Metadata> {
  return { metadataBase: await requestOrigin(), title: { default: 'Gom Feed', template: '%s · Gom Feed' } };
}

/**
 * The guides' own root: Fumadocs' providers and theme, none of the app's (no session, no queries).
 * The language is the web's `gf_locale` cookie, as on every other page.
 */
export default async function DocsRootLayout({ children }: { children: ReactNode }) {
  const locale = await getLocale();
  return (
    // next-themes sets the theme class on <html> before React hydrates.
    <html lang={locale} className={fontVariables} suppressHydrationWarning>
      <body className="flex min-h-screen flex-col">
        <DocsProvider i18n={i18nProvider(docsTranslations(docsI18n), locale)}>{children}</DocsProvider>
      </body>
    </html>
  );
}
