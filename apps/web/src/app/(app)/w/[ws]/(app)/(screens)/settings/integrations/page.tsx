import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { serverFetcher } from '@/data/hub/server-fetcher';
import { discordIntegrationQuery, telegramIntegrationQuery, zaloIntegrationQuery } from '@/data/queries';
import { getQueryClient } from '@/data/server-query-client';
import { requirePermission } from '@/data/session';
import { IntegrationsSettings } from '@/features/settings/integrations-settings';
import { SettingsPage } from '@/features/settings/settings-shell';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('settings.integrations');
  return { title: t('title') };
}

export default async function IntegrationsPage({ params }: PageProps<'/w/[ws]/settings/integrations'>) {
  const { ws } = await params;
  await requirePermission(ws, 'secret:manage');
  const t = await getTranslations('settings.integrations');
  const client = getQueryClient();
  await Promise.all([
    client.prefetchQuery(telegramIntegrationQuery(serverFetcher, ws)),
    client.prefetchQuery(discordIntegrationQuery(serverFetcher, ws)),
    client.prefetchQuery(zaloIntegrationQuery(serverFetcher, ws)),
  ]);
  return (
    <SettingsPage title={t('title')} description={t('description')} client={client}>
      <IntegrationsSettings ws={ws} />
    </SettingsPage>
  );
}
