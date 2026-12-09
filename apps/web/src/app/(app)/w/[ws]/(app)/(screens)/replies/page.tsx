import { dehydrate, HydrationBoundary } from '@tanstack/react-query';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { createLoader } from 'nuqs/server';

import { PageHeader } from '@/components/app/page-header';
import { serverFetcher } from '@/data/hub/server-fetcher';
import { repliesQuery } from '@/data/queries';
import { getQueryClient } from '@/data/server-query-client';
import { requirePermission } from '@/data/session';
import { RepliesScreen } from '@/features/replies/replies-screen';
import { repliesSearchParams } from '@/lib/search-params';

const loadSearch = createLoader(repliesSearchParams);

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('replies');
  return { title: t('title') };
}

export default async function RepliesPage({ params, searchParams }: PageProps<'/w/[ws]/replies'>) {
  const { ws } = await params;
  await requirePermission(ws, 'lead:read');
  const t = await getTranslations('replies');
  const { unseen } = await loadSearch(searchParams);
  const client = getQueryClient();
  await client.prefetchInfiniteQuery(repliesQuery(serverFetcher, ws, unseen));
  return (
    <>
      <PageHeader title={t('title')} description={t('description')} />
      <HydrationBoundary state={dehydrate(client)}>
        <RepliesScreen ws={ws} />
      </HydrationBoundary>
    </>
  );
}
