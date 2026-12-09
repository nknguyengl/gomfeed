import { dehydrate, HydrationBoundary } from '@tanstack/react-query';
import { InboxIcon, PlusIcon } from 'lucide-react';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { LinkButton } from '@/components/app/link-button';
import { PageHeader } from '@/components/app/page-header';
import { serverFetcher } from '@/data/hub/server-fetcher';
import {
  accountsQuery,
  agentsQuery,
  itemMatchCountQuery,
  leadCountsQuery,
  leadSettingsQuery,
  pendingLeadsQuery,
  radarLeadsQuery,
  sourcesQuery,
  systemSummaryQuery,
} from '@/data/queries';
import { getQueryClient } from '@/data/server-query-client';
import { requirePermission } from '@/data/session';
import { DashboardScreen } from '@/features/dashboard/dashboard-screen';
import { ListeningChip } from '@/features/dashboard/radar/listening-chip';
import { RadarClock } from '@/features/dashboard/radar/radar-clock';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('dashboard');
  return { title: t('title') };
}

export default async function DashboardPage({ params }: PageProps<'/w/[ws]'>) {
  const { ws } = await params;
  const { workspace } = await requirePermission(ws, 'workspace:read');
  const t = await getTranslations();
  const client = getQueryClient();
  const canReadLeads = workspace.permissions.includes('lead:read');
  // The lists the dashboard reads; a failed read is not cached, and the browser reads it again.
  await Promise.all([
    client.prefetchQuery(sourcesQuery(serverFetcher, ws)),
    client.prefetchQuery(systemSummaryQuery(serverFetcher, ws)),
    client.prefetchQuery(agentsQuery(serverFetcher, ws)),
    client.prefetchQuery(accountsQuery(serverFetcher, ws)),
    client.prefetchQuery(leadCountsQuery(serverFetcher, ws)),
    client.prefetchQuery(pendingLeadsQuery(serverFetcher, ws)),
    canReadLeads ? client.prefetchQuery(radarLeadsQuery(serverFetcher, ws)) : undefined,
    // The match count is read only once the workspace has an industry to match.
    client.fetchQuery(leadSettingsQuery(serverFetcher, ws)).then(
      (settings) => (settings.industryId ? client.prefetchQuery(itemMatchCountQuery(serverFetcher, ws)) : undefined),
      () => undefined,
    ),
  ]);
  // The header reads the cache too (whether the radar listens), so it sits inside the boundary.
  return (
    <HydrationBoundary state={dehydrate(client)}>
      <PageHeader
        title={t('dashboard.title')}
        badge={<ListeningChip ws={ws} />}
        description={<RadarClock />}
        action={
          <>
            {workspace.permissions.includes('source:manage') ? (
              <LinkButton variant="outline" href={`/w/${ws}/sources?new=true`}>
                <PlusIcon data-icon="inline-start" aria-hidden />
                {t('common.addSource')}
              </LinkButton>
            ) : null}
            {canReadLeads ? (
              <LinkButton href={`/w/${ws}/leads?status=pending_approval`}>
                <InboxIcon data-icon="inline-start" aria-hidden />
                {t('dashboard.radar.openQueue')}
              </LinkButton>
            ) : null}
          </>
        }
      />
      <DashboardScreen ws={ws} />
    </HydrationBoundary>
  );
}
