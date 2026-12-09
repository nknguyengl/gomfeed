import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { serverFetcher } from '@/data/hub/server-fetcher';
import { leadSettingsQuery, membersQuery, sourcesQuery } from '@/data/queries';
import { getQueryClient } from '@/data/server-query-client';
import { requirePermission } from '@/data/session';
import { LeadSettingsForm } from '@/features/settings/lead-settings-form';
import { SettingsPage } from '@/features/settings/settings-shell';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('settings.topics');
  return { title: t('title') };
}

export default async function LeadSettingsPage({ params }: PageProps<'/w/[ws]/settings/topics'>) {
  const { ws } = await params;
  // A member who reads leads sees the settings; the form turns read only without `lead:configure`.
  await requirePermission(ws, 'lead:read');
  const t = await getTranslations('settings.topics');
  const client = getQueryClient();
  await Promise.all([
    client.prefetchQuery(leadSettingsQuery(serverFetcher, ws)),
    client.prefetchQuery(sourcesQuery(serverFetcher, ws)),
    client.prefetchQuery(membersQuery(serverFetcher, ws)),
  ]);
  return (
    <SettingsPage title={t('title')} description={t('description')} client={client}>
      <LeadSettingsForm ws={ws} />
    </SettingsPage>
  );
}
