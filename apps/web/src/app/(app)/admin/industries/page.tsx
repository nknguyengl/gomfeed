import { dehydrate, HydrationBoundary } from '@tanstack/react-query';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { PageHeader } from '@/components/app/page-header';
import { serverFetcher } from '@/data/hub/server-fetcher';
import { systemIndustriesQuery } from '@/data/queries';
import { getQueryClient } from '@/data/server-query-client';
import { requireSystemAdmin } from '@/data/session';
import { IndustriesScreen } from '@/features/admin/industries/industries-screen';
import { hubQueryFromUrl } from '@/lib/data-table-hub-query';
import { SYSTEM_INDUSTRIES_TABLE } from '@/lib/search-params';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('admin.industries');
  return { title: t('title') };
}

export default async function AdminIndustriesPage({ searchParams }: PageProps<'/admin/industries'>) {
  await requireSystemAdmin();
  const t = await getTranslations('admin.industries');
  const client = getQueryClient();
  await client.prefetchQuery(systemIndustriesQuery(serverFetcher, hubQueryFromUrl(await searchParams, SYSTEM_INDUSTRIES_TABLE)));
  return (
    <>
      <PageHeader title={t('title')} description={t('description')} />
      <HydrationBoundary state={dehydrate(client)}>
        <IndustriesScreen />
      </HydrationBoundary>
    </>
  );
}
