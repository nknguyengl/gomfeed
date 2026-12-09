import { dehydrate, HydrationBoundary } from '@tanstack/react-query';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { serverFetcher } from '@/data/hub/server-fetcher';
import { sourcesQuery, systemSummaryQuery } from '@/data/queries';
import { getQueryClient } from '@/data/server-query-client';
import { requirePermission } from '@/data/session';
import { RunScreen } from '@/features/onboarding/run-screen';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('onboarding');
  return { title: t('runTitle') };
}

/** `?sources=a,b`: the ids the wizard made, at most a handful. */
const idsOf = (raw: string | string[] | undefined) =>
  (Array.isArray(raw) ? raw.join(',') : (raw ?? ''))
    .split(',')
    .map((id) => id.trim())
    .filter(Boolean)
    .slice(0, 20);

/** The wizard's last step: the sources the save added read one after another, and the first posts of the system sources, for a member who runs sources. */
export default async function OnboardingRunPage({
  params,
  searchParams,
}: {
  params: Promise<{ ws: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { ws } = await params;
  await requirePermission(ws, 'source:manage');
  const sourceIds = idsOf((await searchParams).sources);
  const client = getQueryClient();
  // The leads are read in the browser, as the reads bring them.
  await Promise.all([client.prefetchQuery(sourcesQuery(serverFetcher, ws)), client.prefetchQuery(systemSummaryQuery(serverFetcher, ws))]);
  return (
    <HydrationBoundary state={dehydrate(client)}>
      <RunScreen key={`${ws}:${sourceIds.join(',')}`} ws={ws} sourceIds={sourceIds} />
    </HydrationBoundary>
  );
}
