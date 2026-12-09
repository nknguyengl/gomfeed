import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { serverFetcher } from '@/data/hub/server-fetcher';
import { memberLinksQuery } from '@/data/queries';
import { getQueryClient } from '@/data/server-query-client';
import { requirePermission } from '@/data/session';
import { MemberLinks } from '@/features/profile/member-links';
import { SettingsPage } from '@/features/settings/settings-shell';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('profile.links');
  return { title: t('title') };
}

export default async function MemberLinksPage({ params }: PageProps<'/w/[ws]/profile/links'>) {
  const { ws } = await params;
  await requirePermission(ws, 'workspace:read');
  const t = await getTranslations('profile.links');
  const client = getQueryClient();
  await client.prefetchQuery(memberLinksQuery(serverFetcher, ws));
  return (
    <SettingsPage title={t('title')} description={t('description')} client={client}>
      <MemberLinks ws={ws} />
    </SettingsPage>
  );
}
