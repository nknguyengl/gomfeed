import { dehydrate, HydrationBoundary } from '@tanstack/react-query';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { PageHeader } from '@/components/app/page-header';
import { serverFetcher } from '@/data/hub/server-fetcher';
import { systemWorkspacesQuery } from '@/data/queries';
import { getQueryClient } from '@/data/server-query-client';
import { requireSystemAdmin } from '@/data/session';
import { WorkspacesScreen } from '@/features/admin/workspaces/workspaces-screen';
import { hubQueryFromUrl } from '@/lib/data-table-hub-query';
import { SYSTEM_WORKSPACES_TABLE } from '@/lib/search-params';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('admin.workspaces');
  return { title: t('title') };
}

export default async function AdminWorkspacesPage({ searchParams }: PageProps<'/admin/workspaces'>) {
  await requireSystemAdmin();
  const t = await getTranslations('admin.workspaces');
  const client = getQueryClient();
  await client.prefetchQuery(systemWorkspacesQuery(serverFetcher, hubQueryFromUrl(await searchParams, SYSTEM_WORKSPACES_TABLE)));
  return (
    <>
      <PageHeader title={t('title')} description={t('description')} />
      <HydrationBoundary state={dehydrate(client)}>
        <WorkspacesScreen />
      </HydrationBoundary>
    </>
  );
}
