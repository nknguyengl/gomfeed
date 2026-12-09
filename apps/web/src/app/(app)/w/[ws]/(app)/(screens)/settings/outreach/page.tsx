import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { serverFetcher } from '@/data/hub/server-fetcher';
import { accountsQuery, membersQuery, outreachSettingsQuery } from '@/data/queries';
import { getQueryClient } from '@/data/server-query-client';
import { requirePermission } from '@/data/session';
import { OutreachSettingsForm } from '@/features/settings/outreach-settings-form';
import { SettingsPage } from '@/features/settings/settings-shell';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('settings.outreach');
  return { title: t('title') };
}

export default async function OutreachSettingsPage({ params }: PageProps<'/w/[ws]/settings/outreach'>) {
  const { ws } = await params;
  // A member who reads leads sees the settings; the form turns read only without `lead:configure`.
  await requirePermission(ws, 'lead:read');
  const t = await getTranslations('settings.outreach');
  const client = getQueryClient();
  await Promise.all([
    client.prefetchQuery(outreachSettingsQuery(serverFetcher, ws)),
    client.prefetchQuery(accountsQuery(serverFetcher, ws)),
    client.prefetchQuery(membersQuery(serverFetcher, ws)),
  ]);
  return (
    <SettingsPage title={t('title')} description={t('description')} client={client}>
      <OutreachSettingsForm ws={ws} />
    </SettingsPage>
  );
}
