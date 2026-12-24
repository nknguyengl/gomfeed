import { NextIntlClientProvider } from 'next-intl';
import { NuqsAdapter } from 'nuqs/adapters/next/app';
import type { ReactNode } from 'react';

import { TooltipProvider } from '@/components/ui/tooltip';
import { getSessionUserId } from '@/data/session';
import { setLocale } from '@/i18n/actions';

import { AppAdapterProvider } from './app-adapter';
import { DataProvider } from './data-provider';
import { ThemeProvider } from './theme-provider';

/**
 * Every provider the app needs, in one place. A server component: NextIntlClientProvider then
 * hands the request's locale, messages, time zone and formats to client components by itself.
 */
export async function AppProviders({ children }: { children: ReactNode }) {
  const userId = await getSessionUserId();
  return (
    <ThemeProvider>
      <NextIntlClientProvider>
        <NuqsAdapter>
          <DataProvider now={Date.now()} userId={userId}>
            <AppAdapterProvider setLocale={setLocale}>
              <TooltipProvider>{children}</TooltipProvider>
            </AppAdapterProvider>
          </DataProvider>
        </NuqsAdapter>
      </NextIntlClientProvider>
    </ThemeProvider>
  );
}
