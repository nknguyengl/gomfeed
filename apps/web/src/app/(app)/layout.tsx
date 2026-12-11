import type { Metadata } from 'next';
import { getLocale, getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import { fontVariables } from '@gomfeed/web-kit/fonts';

import { Toaster } from '@/components/ui/sonner';
import { AppProviders } from '@/providers/app-providers';

import '@gomfeed/web-kit/styles/theme.css';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('common');
  return {
    title: { default: t('appName'), template: `%s · ${t('appName')}` },
    description: t('appDescription'),
    // The app and its sign-in pages need a session: kept out of search results.
    robots: { index: false, follow: false },
  };
}

/**
 * The root of every page but the front page: the app's providers, theme and toasts. Moving between
 * this root and the front page's loads the page afresh.
 */
export default async function AppRootLayout({ children }: { children: ReactNode }) {
  const locale = await getLocale();
  const t = await getTranslations('shell');
  return (
    // next-themes sets the theme class on <html> before React hydrates.
    <html lang={locale} className={fontVariables} suppressHydrationWarning>
      <body>
        <AppProviders>
          {children}
          <Toaster position="bottom-right" containerAriaLabel={t('notifications')} />
        </AppProviders>
      </body>
    </html>
  );
}
