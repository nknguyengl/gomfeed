import { dehydrate, HydrationBoundary } from '@tanstack/react-query';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { PageHeader } from '@/components/app/page-header';
import { serverFetcher } from '@/data/hub/server-fetcher';
import { accountsQuery, sourcesQuery, sourcesTableQuery, systemSummaryQuery } from '@/data/queries';
import { getQueryClient } from '@/data/server-query-client';
import { requirePermission } from '@/data/session';
import { AddSourceButton } from '@/features/sources/add-source-button';
import { SourcesScreen } from '@/features/sources/sources-screen';
import { hubQueryFromUrl } from '@/lib/data-table-hub-query';
import { SOURCES_TABLE } from '@/lib/search-params';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('sources');
  return { title: t('title') };
}

export default async function SourcesPage({ params, searchParams }: PageProps<'/w/[ws]/sources'>) {
  const { ws } = await params;
  await requirePermission(ws, 'workspace:read');
  const t = await getTranslations('sources');
  const search = await searchParams;
  const client = getQueryClient();
  // A failed read is not cached: the screen reads again in the browser and shows the error there.
  // The whole list still counts the own sources against the plan.
  await Promise.all([
    client.prefetchQuery(sourcesTableQuery(serverFetcher, ws, hubQueryFromUrl(search, SOURCES_TABLE))),
    client.prefetchQuery(sourcesQuery(serverFetcher, ws)),
    client.prefetchQuery(accountsQuery(serverFetcher, ws)),
    client.prefetchQuery(systemSummaryQuery(serverFetcher, ws)),
  ]);
  return (
    <>
      <PageHeader title={t('title')} description={t('description')} action={<AddSourceButton />} />
      <HydrationBoundary state={dehydrate(client)}>
        <SourcesScreen ws={ws} />
      </HydrationBoundary>
    </>
  );
}
