import { dehydrate, HydrationBoundary } from '@tanstack/react-query';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { PageHeader } from '@/components/app/page-header';
import { serverFetcher } from '@/data/hub/server-fetcher';
import { itemsQuery, sourcesQuery } from '@/data/queries';
import { getQueryClient } from '@/data/server-query-client';
import { requirePermission } from '@/data/session';
import { ItemsScreen } from '@/features/items/items-screen';
import { hubQueryFromUrl } from '@/lib/data-table-hub-query';
import { ITEMS_TABLE } from '@/lib/search-params';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('items');
  return { title: t('title') };
}

export default async function ItemsPage({ params, searchParams }: PageProps<'/w/[ws]/items'>) {
  const { ws } = await params;
  await requirePermission(ws, 'workspace:read');
  const t = await getTranslations('items');
  // Built the way the screen builds it, so the prefetched page sits under the key the screen reads.
  const query = hubQueryFromUrl(await searchParams, ITEMS_TABLE);
  const client = getQueryClient();
  // The toolbar names the source filter from the sources list, so it comes along.
  await Promise.all([
    client.prefetchQuery(itemsQuery(serverFetcher, ws, query)),
    client.prefetchQuery(sourcesQuery(serverFetcher, ws)),
  ]);
  return (
    <>
      <PageHeader title={t('title')} description={t('description')} />
      <HydrationBoundary state={dehydrate(client)}>
        <ItemsScreen ws={ws} />
      </HydrationBoundary>
    </>
  );
}
