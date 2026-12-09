import { dehydrate, HydrationBoundary } from '@tanstack/react-query';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getLocale, getTranslations } from 'next-intl/server';
import { z } from 'zod';

import { PageHeader } from '@/components/app/page-header';
import { isHubError } from '@/data/hub/errors';
import { serverFetcher } from '@/data/hub/server-fetcher';
import { systemIndustryQuery, systemIndustrySourcesQuery } from '@/data/queries';
import { getQueryClient } from '@/data/server-query-client';
import { requireSystemAdmin } from '@/data/session';
import { IndustryDetail } from '@/features/admin/industries/industry-detail';
import { industryName } from '@/features/admin/industry-name';
import { hubQueryFromUrl } from '@/lib/data-table-hub-query';
import { SYSTEM_INDUSTRY_SOURCES_TABLE } from '@/lib/search-params';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('admin.industry');
  return { title: t('title') };
}

/** One industry of the catalog with its sources, read on the server. */
export default async function AdminIndustryPage({ params, searchParams }: PageProps<'/admin/industries/[id]'>) {
  await requireSystemAdmin();
  const raw = (await params).id;
  if (!z.uuid().safeParse(raw).success) notFound();
  const id = raw.toLowerCase();
  const t = await getTranslations('admin.industry');
  const client = getQueryClient();
  const [industry] = await Promise.all([
    client.fetchQuery(systemIndustryQuery(serverFetcher, id)).catch((error: unknown) => {
      if (isHubError(error, 'NOT_FOUND')) notFound();
      return null;
    }),
    client.prefetchQuery(systemIndustrySourcesQuery(serverFetcher, id, hubQueryFromUrl(await searchParams, SYSTEM_INDUSTRY_SOURCES_TABLE))),
  ]);
  return (
    <>
      <PageHeader title={industry ? industryName(industry, await getLocale()) : t('title')} description={t('description')} />
      <HydrationBoundary state={dehydrate(client)}>
        <IndustryDetail id={id} />
      </HydrationBoundary>
    </>
  );
}
