import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { serverFetcher } from '@/data/hub/server-fetcher';
import { apiKeysQuery } from '@/data/queries';
import { getQueryClient } from '@/data/server-query-client';
import { requirePermission } from '@/data/session';
import { ApiKeysSettings } from '@/features/settings/api-keys-settings';
import { SettingsPage } from '@/features/settings/settings-shell';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('settings.apiKeys');
  return { title: t('title') };
}

export default async function ApiKeysPage({ params }: PageProps<'/w/[ws]/settings/api-keys'>) {
  const { ws } = await params;
  await requirePermission(ws, 'workspace:read');
  const t = await getTranslations('settings.apiKeys');
  const client = getQueryClient();
  await client.prefetchQuery(apiKeysQuery(serverFetcher, ws));
  return (
    <SettingsPage title={t('title')} description={t('description')} client={client}>
      <ApiKeysSettings ws={ws} />
    </SettingsPage>
  );
}
