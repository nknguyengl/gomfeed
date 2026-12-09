import { dehydrate, HydrationBoundary } from '@tanstack/react-query';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { PageHeader } from '@/components/app/page-header';
import { serverFetcher } from '@/data/hub/server-fetcher';
import { accountsQuery, accountsTableQuery, agentsQuery, membersQuery } from '@/data/queries';
import { getQueryClient } from '@/data/server-query-client';
import { requirePermission } from '@/data/session';
import { AccountsHeaderAction, AccountsScreen } from '@/features/accounts/accounts-screen';
import { hubQueryFromUrl } from '@/lib/data-table-hub-query';
import { ACCOUNTS_TABLE } from '@/lib/search-params';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('accounts');
  return { title: t('title') };
}

export default async function AccountsPage({ params, searchParams }: PageProps<'/w/[ws]/accounts'>) {
  const { ws } = await params;
  const { workspace } = await requirePermission(ws, 'workspace:read');
  const t = await getTranslations('accounts');
  const search = await searchParams;
  const client = getQueryClient();
  // The whole list feeds the shell's account alerts and the sheet; the agents are only read for the assignment picker of a member who may change it.
  await Promise.all([
    client.prefetchQuery(accountsQuery(serverFetcher, ws)),
    client.prefetchQuery(accountsTableQuery(serverFetcher, ws, hubQueryFromUrl(search, ACCOUNTS_TABLE))),
    client.prefetchQuery(membersQuery(serverFetcher, ws)),
    workspace.permissions.includes('socialAccount:manage') ? client.prefetchQuery(agentsQuery(serverFetcher, ws)) : null,
  ]);
  return (
    <HydrationBoundary state={dehydrate(client)}>
      <PageHeader title={t('title')} description={t('description')} action={<AccountsHeaderAction />} />
      <AccountsScreen ws={ws} />
    </HydrationBoundary>
  );
}
