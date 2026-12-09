import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { serverFetcher } from '@/data/hub/server-fetcher';
import { settingsQuery } from '@/data/queries';
import { getQueryClient } from '@/data/server-query-client';
import { requirePermission } from '@/data/session';
import { DeleteWorkspaceCard } from '@/features/settings/delete-workspace-card';
import { SettingsPage } from '@/features/settings/settings-shell';
import { WorkspaceSettingsForm } from '@/features/settings/workspace-settings-form';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('settings.workspace');
  return { title: t('title') };
}

export default async function WorkspaceSettingsPage({ params }: PageProps<'/w/[ws]/settings/workspace'>) {
  const { ws } = await params;
  // Every member reads it; the form turns read only without `organization:update`, and only the
  // owner (`organization:delete`) sees the delete card.
  await requirePermission(ws, 'workspace:read');
  const t = await getTranslations('settings.workspace');
  const client = getQueryClient();
  await client.prefetchQuery(settingsQuery(serverFetcher, ws));
  return (
    <SettingsPage title={t('title')} description={t('description')} client={client}>
      <WorkspaceSettingsForm ws={ws} />
      <DeleteWorkspaceCard ws={ws} />
    </SettingsPage>
  );
}
