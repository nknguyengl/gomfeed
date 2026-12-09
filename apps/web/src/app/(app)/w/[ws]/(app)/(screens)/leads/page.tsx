import { dehydrate, HydrationBoundary } from '@tanstack/react-query';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { createLoader } from 'nuqs/server';

import { PageHeader } from '@/components/app/page-header';
import { serverFetcher } from '@/data/hub/server-fetcher';
import { leadDetailQuery, leadsQuery, membersQuery, postAccountsQuery } from '@/data/queries';
import { getQueryClient } from '@/data/server-query-client';
import { requirePermission } from '@/data/session';
import { LeadsScreen } from '@/features/leads/leads-screen';
import { leadsSearchParams } from '@/lib/search-params';

const loadSearch = createLoader(leadsSearchParams);

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('leads');
  return { title: t('title') };
}

export default async function LeadsPage({ params, searchParams }: PageProps<'/w/[ws]/leads'>) {
  const { ws } = await params;
  const { workspace } = await requirePermission(ws, 'lead:read');
  const t = await getTranslations('leads');
  // The same parsers as the screen, so each prefetched read sits under the key the screen reads.
  const { status, assignee, minScore, channel, since, lead } = await loadSearch(searchParams);
  const client = getQueryClient();
  await Promise.all([
    client.prefetchInfiniteQuery(leadsQuery(serverFetcher, ws, { status, assignee, minScore, channel, since })),
    client.prefetchQuery(membersQuery(serverFetcher, ws)),
    ...(lead ? [client.prefetchQuery(leadDetailQuery(serverFetcher, ws, lead))] : []),
    // The accounts a reply can be posted from are read only by a member who may approve one.
    ...(lead && workspace.permissions.includes('draft:approve') ? [client.prefetchQuery(postAccountsQuery(serverFetcher, ws))] : []),
  ]);
  return (
    <>
      <PageHeader title={t('title')} description={t('description')} />
      <HydrationBoundary state={dehydrate(client)}>
        <LeadsScreen ws={ws} />
      </HydrationBoundary>
    </>
  );
}
