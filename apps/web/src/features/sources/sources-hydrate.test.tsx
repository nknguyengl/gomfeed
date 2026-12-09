import { dehydrate, HydrationBoundary, QueryClient } from '@tanstack/react-query';
import { screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { TEST_WORKSPACE_ID } from '@/test/workspace';
import type { HubFetcher } from '@/data/hub/fetcher';
import { accountsQuery, sourcesQuery, sourcesTableQuery, systemSummaryQuery } from '@/data/queries';
import { queryClientDefaults } from '@/data/query-client';
import { createFakeFetcher } from '@/test/fake-fetcher';
import { SOURCE_LIST } from '@/test/fixtures/sources';
import { hubQueryFromUrl } from '@/lib/data-table-hub-query';
import { SOURCES_TABLE } from '@/lib/search-params';
import { renderWithApp } from '@/test/render';

import { SourcesScreen } from './sources-screen';

const WS = TEST_WORKSPACE_ID;

describe('Sources hydrated from the server', () => {
  it('paints the prefetched rows without the browser calling the hub', async () => {
    // What the page does on the server: prefetch through the server fetcher, then dehydrate.
    const server = new QueryClient(queryClientDefaults);
    await Promise.all([
      server.prefetchQuery(sourcesTableQuery(createFakeFetcher(), WS, hubQueryFromUrl({}, SOURCES_TABLE))),
      server.prefetchQuery(sourcesQuery(createFakeFetcher(), WS)),
      server.prefetchQuery(accountsQuery(createFakeFetcher(), WS)),
      server.prefetchQuery(systemSummaryQuery(createFakeFetcher(), WS)),
    ]);
    const state = dehydrate(server);

    const browser = vi.fn<HubFetcher>(() => {
      throw new Error('the browser read the hub again');
    });
    renderWithApp(
      <HydrationBoundary state={state}>
        <SourcesScreen ws={WS} />
      </HydrationBoundary>,
      { fetcher: browser },
    );
    const table = screen.getByRole('table', { name: 'Danh sách nguồn' });
    expect(within(table).getAllByRole('row').slice(1)).toHaveLength(SOURCE_LIST.items.length);
    expect(browser).not.toHaveBeenCalled();
  });
});
