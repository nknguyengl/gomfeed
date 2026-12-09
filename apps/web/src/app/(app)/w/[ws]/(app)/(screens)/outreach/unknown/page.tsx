import { dehydrate, HydrationBoundary } from '@tanstack/react-query';
import { ArrowLeftIcon } from 'lucide-react';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { LinkButton } from '@/components/app/link-button';
import { PageHeader } from '@/components/app/page-header';
import { serverFetcher } from '@/data/hub/server-fetcher';
import { membersQuery, unknownPostsQuery } from '@/data/queries';
import { getQueryClient } from '@/data/server-query-client';
import { requirePermission } from '@/data/session';
import { UnknownPosts } from '@/features/outreach/unknown-posts';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('outreach.unknown');
  return { title: t('title') };
}

export default async function UnknownPostsPage({ params }: PageProps<'/w/[ws]/outreach/unknown'>) {
  const { ws } = await params;
  await requirePermission(ws, 'lead:read');
  const t = await getTranslations('outreach.unknown');
  const client = getQueryClient();
  await Promise.all([client.prefetchQuery(unknownPostsQuery(serverFetcher, ws)), client.prefetchQuery(membersQuery(serverFetcher, ws))]);
  const action = (
    <LinkButton href={`/w/${ws}/outreach`} variant="outline">
      <ArrowLeftIcon data-icon="inline-start" aria-hidden />
      {t('back')}
    </LinkButton>
  );
  return (
    <>
      <PageHeader title={t('title')} description={t('description')} action={action} />
      <HydrationBoundary state={dehydrate(client)}>
        <UnknownPosts ws={ws} />
      </HydrationBoundary>
    </>
  );
}
