import { dehydrate, HydrationBoundary } from '@tanstack/react-query';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { PageHeader } from '@/components/app/page-header';
import { serverFetcher } from '@/data/hub/server-fetcher';
import { auditQuery } from '@/data/queries';
import { getQueryClient } from '@/data/server-query-client';
import { requirePermission } from '@/data/session';
import { AuditLog } from '@/features/audit/audit-log';
import { hubQueryFromUrl } from '@/lib/data-table-hub-query';
import { AUDIT_TABLE } from '@/lib/search-params';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('audit');
  return { title: t('title') };
}

export default async function AuditPage({ params, searchParams }: PageProps<'/w/[ws]/audit'>) {
  const { ws } = await params;
  await requirePermission(ws, 'audit:read');
  const t = await getTranslations('audit');
  // Built the way the screen builds it, so the prefetched page sits under the key the screen reads.
  const query = hubQueryFromUrl(await searchParams, AUDIT_TABLE);
  const client = getQueryClient();
  await client.prefetchQuery(auditQuery(serverFetcher, ws, query));
  return (
    <>
      <PageHeader title={t('title')} description={t('description')} />
      <HydrationBoundary state={dehydrate(client)}>
        <AuditLog ws={ws} />
      </HydrationBoundary>
    </>
  );
}
