import { dehydrate, HydrationBoundary } from '@tanstack/react-query';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { serverFetcher } from '@/data/hub/server-fetcher';
import { leadSettingsQuery } from '@/data/queries';
import { getQueryClient } from '@/data/server-query-client';
import { requirePermission } from '@/data/session';
import { OnboardingScreen } from '@/features/onboarding/onboarding-screen';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('onboarding');
  return { title: t('title') };
}

/** The setup wizard: what the workspace sells, then its first sources; for a member who configures leads. */
export default async function OnboardingPage({ params }: { params: Promise<{ ws: string }> }) {
  const { ws } = await params;
  await requirePermission(ws, 'lead:configure');
  const client = getQueryClient();
  await client.prefetchQuery(leadSettingsQuery(serverFetcher, ws));
  return (
    <HydrationBoundary state={dehydrate(client)}>
      <OnboardingScreen ws={ws} />
    </HydrationBoundary>
  );
}
