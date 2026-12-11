import { i18nProvider } from 'fumadocs-ui/i18n';
import { DocsLayout } from 'fumadocs-ui/layouts/docs';
import { RootProvider } from 'fumadocs-ui/provider/next';
import { setRequestLocale } from 'next-intl/server';
import type { ReactNode } from 'react';
import { docsTranslations } from '@gomfeed/web-kit/docs/translations';
import { fontVariables } from '@gomfeed/web-kit/fonts';

import { docsI18n, docsSource } from '../../lib/docs-source';
import type { SiteLocale } from '../../site-config';
import { docsLayoutOptions } from './layout-options';

import '@gomfeed/web-kit/docs/docs.css';

/** The search index the browser downloads and searches; no server answers queries. */
export const DOCS_SEARCH_INDEX = '/search.json';

/**
 * The guides' own root in one language: Fumadocs' providers and theme (light, dark or the system's),
 * apart from the front page's fixed light palette. Choosing another language moves to its path.
 */
export async function DocsRoot({ locale, children }: { locale: SiteLocale; children: ReactNode }) {
  setRequestLocale(locale);
  return (
    // next-themes sets the theme class on <html> before React hydrates.
    <html lang={locale} className={fontVariables} suppressHydrationWarning>
      <body className="flex min-h-screen flex-col">
        <RootProvider
          search={{ options: { type: 'static', api: DOCS_SEARCH_INDEX } }}
          i18n={i18nProvider(docsTranslations(docsI18n), locale)}
        >
          <DocsLayout tree={docsSource.getPageTree(locale)} {...await docsLayoutOptions(locale)}>
            {children}
          </DocsLayout>
        </RootProvider>
      </body>
    </html>
  );
}
