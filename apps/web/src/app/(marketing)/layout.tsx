import type { Metadata } from 'next';
import { getLocale } from 'next-intl/server';
import type { ReactNode } from 'react';
import { fontVariables } from '@gomfeed/web-kit/fonts';

import { requestOrigin } from '@/data/request-origin';

import '@gomfeed/web-kit/styles/theme.css';

export async function generateMetadata(): Promise<Metadata> {
  return { metadataBase: await requestOrigin(), title: { default: 'Gom Feed', template: '%s · Gom Feed' } };
}

/**
 * The front page's own root: none of the app's providers, so a visitor downloads only the page's
 * scripts. The page keeps its fixed light palette, so no theme script runs either.
 */
export default async function MarketingRootLayout({ children }: { children: ReactNode }) {
  const locale = await getLocale();
  return (
    <html lang={locale} className={fontVariables}>
      <body>{children}</body>
    </html>
  );
}
