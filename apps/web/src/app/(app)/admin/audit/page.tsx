import { dehydrate, HydrationBoundary } from '@tanstack/react-query';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { PageHeader } from '@/components/app/page-header';
import { serverFetcher } from '@/data/hub/server-fetcher';
import { systemAuditQuery } from '@/data/queries';
import { getQueryClient } from '@/data/server-query-client';
import { requireSystemAdmin } from '@/data/session';
import { auditWindowTooLong, withAuditWindow } from '@/features/admin/audit/audit-window';
import { AdminAuditScreen } from '@/features/admin/audit/admin-audit-screen';
import { hubQueryFromUrl } from '@/lib/data-table-hub-query';
import { SYSTEM_AUDIT_TABLE } from '@/lib/search-params';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('admin.audit');
  return { title: t('title') };
}

export default async function AdminAuditPage({ searchParams }: PageProps<'/admin/audit'>) {
  await requireSystemAdmin();
  const t = await getTranslations('admin.audit');
  const now = Date.now();
  // The window the screen adds too, from a local midnight, so both build the same key.
  const query = withAuditWindow(hubQueryFromUrl(await searchParams, SYSTEM_AUDIT_TABLE), now);
  const client = getQueryClient();
  if (!auditWindowTooLong(query, now)) await client.prefetchQuery(systemAuditQuery(serverFetcher, query));
  return (
    <>
      <PageHeader title={t('title')} description={t('description')} />
      <HydrationBoundary state={dehydrate(client)}>
        <AdminAuditScreen />
      </HydrationBoundary>
    </>
  );
}
