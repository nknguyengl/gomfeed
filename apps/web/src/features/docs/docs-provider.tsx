'use client';

import type { I18nProviderProps } from 'fumadocs-ui/contexts/i18n';
import { RootProvider } from 'fumadocs-ui/provider/next';
import { useRouter } from 'next/navigation';
import type { ReactNode } from 'react';

import { setLocale } from '@/i18n/actions';

/** Search is not under `/api`, which the web hands to the hub. */
export const DOCS_SEARCH_API = '/docs-search';

/**
 * Fumadocs' providers for the guides. Choosing a language stores it in the web's own cookie and
 * re-renders the same address, instead of Fumadocs' default of moving to a `/<locale>` path.
 */
export function DocsProvider({ i18n, children }: { i18n: Omit<I18nProviderProps, 'children' | 'onLocaleChange'>; children: ReactNode }) {
  const router = useRouter();
  return (
    <RootProvider
      search={{ options: { api: DOCS_SEARCH_API } }}
      i18n={{
        ...i18n,
        onLocaleChange: async (locale) => {
          await setLocale(locale);
          router.refresh();
        },
      }}
    >
      {children}
    </RootProvider>
  );
}
