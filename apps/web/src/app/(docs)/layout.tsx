import { i18nProvider } from 'fumadocs-ui/i18n';
import type { Metadata } from 'next';
import { getLocale } from 'next-intl/server';
import type { ReactNode } from 'react';

import { requestOrigin } from '@/data/request-origin';
import { docsTranslations } from '@/features/docs/docs-translations';
import { DocsProvider } from '@/features/docs/docs-provider';
import { fontVariables } from '@/styles/fonts';

import '@/features/docs/docs.css';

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
        <DocsProvider i18n={i18nProvider(docsTranslations, locale)}>{children}</DocsProvider>
      </body>
    </html>
  );
}
