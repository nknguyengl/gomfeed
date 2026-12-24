import { render, type RenderOptions } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { NuqsTestingAdapter, type OnUrlUpdateFunction } from 'nuqs/adapters/testing';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactElement, ReactNode } from 'react';

import { TooltipProvider } from '@/components/ui/tooltip';
import { HubFetcherProvider } from '@/data/data-source-context';
import type { Me } from '@gomfeed/contracts';
import type { HubFetcher } from '@/data/hub/fetcher';
import { queryClientDefaults } from '@/data/query-client';
import { setLocale } from '@/i18n/actions';
import { type AppLocale, FORMATS, TIME_ZONE } from '@/i18n/config';
import type { WorkspaceProfile } from '@/lib/workspace-profile';
import { AppAdapterProvider } from '@/providers/app-adapter';
import { WorkspaceProvider } from '@/providers/workspace-provider';
import en from '../../messages/en.json';
import vi from '../../messages/vi.json';
import { createFakeFetcher } from './fake-fetcher';
import { FIXTURE_NOW } from './fixtures/workspace';
import { TEST_ME, TEST_WORKSPACE } from './workspace';

const MESSAGES = { vi, en } as const;

export type RenderWithAppOptions = Omit<RenderOptions, 'wrapper'> & {
  locale?: AppLocale;
  /** The URL query the component starts from, e.g. `?stage=pending`. */
  searchParams?: string;
  onUrlUpdate?: OnUrlUpdateFunction;
  /** How hub calls are answered; the fixtures by default. */
  fetcher?: HubFetcher;
  /** The clock relative times are measured against; the fixture clock by default. */
  now?: number;
  /** The workspace on screen, as the workspace layout provides it. */
  workspace?: WorkspaceProfile;
  /** What `/api/me` answered, already in the cache as the layout seeds it. */
  me?: Me;
};

/** Renders inside the same intl and URL-state providers as the app, Vietnamese by default. */
export function renderWithApp(
  ui: ReactElement,
  {
    locale = 'vi',
    searchParams,
    onUrlUpdate,
    fetcher = createFakeFetcher(),
    now = FIXTURE_NOW,
    workspace = TEST_WORKSPACE,
    me = TEST_ME,
    ...options
  }: RenderWithAppOptions = {},
) {
  // A fresh cache per render with the app's stale time (hydrated data is not read again), but
  // without retries, so each test sees its own fetcher answer once.
  const client = new QueryClient({
    defaultOptions: { queries: { ...queryClientDefaults.defaultOptions?.queries, retry: false, gcTime: Infinity } },
  });
  client.setQueryData(['me'], me);
  function Wrapper({ children }: { children: ReactNode }) {
    return (
      <NextIntlClientProvider locale={locale} messages={MESSAGES[locale]} timeZone={TIME_ZONE} formats={FORMATS}>
        <NuqsTestingAdapter searchParams={searchParams} onUrlUpdate={onUrlUpdate} hasMemory>
          <QueryClientProvider client={client}>
            <HubFetcherProvider fetcher={fetcher} now={now} tick={false}>
              <WorkspaceProvider workspace={workspace}>
                <AppAdapterProvider setLocale={setLocale}>
                  <TooltipProvider>{children}</TooltipProvider>
                </AppAdapterProvider>
              </WorkspaceProvider>
            </HubFetcherProvider>
          </QueryClientProvider>
        </NuqsTestingAdapter>
      </NextIntlClientProvider>
    );
  }
  // The cache comes back too, so a test can prove what was (not) kept in it.
  return { ...render(ui, { wrapper: Wrapper, ...options }), queryClient: client };
}
