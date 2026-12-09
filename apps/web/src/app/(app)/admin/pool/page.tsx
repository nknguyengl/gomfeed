import { dehydrate, HydrationBoundary } from '@tanstack/react-query';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { PageHeader } from '@/components/app/page-header';
import { serverFetcher } from '@/data/hub/server-fetcher';
import { poolFeedsQuery } from '@/data/queries';
import { getQueryClient } from '@/data/server-query-client';
import { requireSystemAdmin } from '@/data/session';
import { PoolScreen } from '@/features/admin/pool/pool-screen';
import { hubQueryFromUrl } from '@/lib/data-table-hub-query';
import { POOL_FEEDS_TABLE } from '@/lib/search-params';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('admin.pool');
  return { title: t('title') };
}

export default async function AdminPoolPage({ searchParams }: PageProps<'/admin/pool'>) {
  await requireSystemAdmin();
  const t = await getTranslations('admin.pool');
  const client = getQueryClient();
  await client.prefetchQuery(poolFeedsQuery(serverFetcher, hubQueryFromUrl(await searchParams, POOL_FEEDS_TABLE)));
  return (
    <>
      <PageHeader title={t('title')} description={t('description')} />
      <HydrationBoundary state={dehydrate(client)}>
        <PoolScreen />
      </HydrationBoundary>
    </>
  );
}
