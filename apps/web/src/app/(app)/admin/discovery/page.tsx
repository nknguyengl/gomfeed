import { dehydrate, HydrationBoundary } from '@tanstack/react-query';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { PageHeader } from '@/components/app/page-header';
import { serverFetcher } from '@/data/hub/server-fetcher';
import { groupCandidatesQuery } from '@/data/queries';
import { getQueryClient } from '@/data/server-query-client';
import { requireSystemAdmin } from '@/data/session';
import { DiscoveryScreen } from '@/features/admin/discovery/discovery-screen';
import { hubQueryFromUrl } from '@/lib/data-table-hub-query';
import { GROUP_CANDIDATES_TABLE } from '@/lib/search-params';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('admin.discovery');
  return { title: t('title') };
}

export default async function AdminDiscoveryPage({ searchParams }: PageProps<'/admin/discovery'>) {
  await requireSystemAdmin();
  const t = await getTranslations('admin.discovery');
  const client = getQueryClient();
  await client.prefetchQuery(groupCandidatesQuery(serverFetcher, hubQueryFromUrl(await searchParams, GROUP_CANDIDATES_TABLE)));
  return (
    <>
      <PageHeader title={t('title')} description={t('description')} />
      <HydrationBoundary state={dehydrate(client)}>
        <DiscoveryScreen />
      </HydrationBoundary>
    </>
  );
}
