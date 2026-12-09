import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { serverFetcher } from '@/data/hub/server-fetcher';
import { invitationsTableQuery, membersTableQuery } from '@/data/queries';
import { getQueryClient } from '@/data/server-query-client';
import { requirePermission } from '@/data/session';
import { MembersPanel } from '@/features/settings/members-panel';
import { SettingsPage } from '@/features/settings/settings-shell';
import { hubQueryFromUrl } from '@/lib/data-table-hub-query';
import { INVITATIONS_TABLE, MEMBERS_TABLE } from '@/lib/search-params';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('settings.members');
  return { title: t('title') };
}

export default async function MembersPage({ params, searchParams }: PageProps<'/w/[ws]/settings/members'>) {
  const { ws } = await params;
  const { workspace } = await requirePermission(ws, 'workspace:read');
  const t = await getTranslations('settings.members');
  const search = await searchParams;
  const client = getQueryClient();
  // Invitations are only listed to a member who may invite.
  await Promise.all([
    client.prefetchQuery(membersTableQuery(serverFetcher, ws, hubQueryFromUrl(search, MEMBERS_TABLE))),
    workspace.permissions.includes('invitation:create')
      ? client.prefetchQuery(invitationsTableQuery(serverFetcher, ws, hubQueryFromUrl(search, INVITATIONS_TABLE)))
      : null,
  ]);
  return (
    <SettingsPage title={t('title')} description={t('description')} client={client}>
      <MembersPanel ws={ws} />
    </SettingsPage>
  );
}
