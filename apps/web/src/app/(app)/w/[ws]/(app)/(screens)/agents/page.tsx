import { dehydrate, HydrationBoundary } from '@tanstack/react-query';
import { PlusIcon } from 'lucide-react';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { LinkButton } from '@/components/app/link-button';
import { PageHeader } from '@/components/app/page-header';
import { serverFetcher } from '@/data/hub/server-fetcher';
import { agentJobsQuery, agentsQuery, agentsTableQuery } from '@/data/queries';
import { getQueryClient } from '@/data/server-query-client';
import { requirePermission } from '@/data/session';
import { AgentJobsTable } from '@/features/agents/agent-jobs-table';
import { AgentsTable } from '@/features/agents/agents-table';
import { hubQueryFromUrl } from '@/lib/data-table-hub-query';
import { AGENT_JOBS_TABLE, AGENTS_TABLE } from '@/lib/search-params';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('agents');
  return { title: t('title') };
}

export default async function AgentsPage({ params, searchParams }: PageProps<'/w/[ws]/agents'>) {
  const { ws } = await params;
  const { workspace } = await requirePermission(ws, 'workspace:read');
  const t = await getTranslations('agents');
  const search = await searchParams;
  const agents = hubQueryFromUrl(search, AGENTS_TABLE);
  const jobs = hubQueryFromUrl(search, AGENT_JOBS_TABLE);
  const client = getQueryClient();
  // A failed read is not cached: the screen reads again in the browser and shows the error there.
  // The jobs table names agents from the whole list.
  await Promise.all([
    client.prefetchQuery(agentsTableQuery(serverFetcher, ws, agents)),
    client.prefetchQuery(agentsQuery(serverFetcher, ws)),
    client.prefetchQuery(agentJobsQuery(serverFetcher, ws, jobs)),
  ]);
  const action = (
    <div className="flex flex-wrap gap-2">
      <LinkButton href="/docs/computer-agent" target="_blank" rel="noopener" variant="outline">
        {t('guide')}
      </LinkButton>
      {workspace.permissions.includes('agent:manage') ? (
        <LinkButton href={`/w/${ws}/agents/enroll`}>
          <PlusIcon data-icon="inline-start" aria-hidden />
          {t('enroll.action')}
        </LinkButton>
      ) : null}
    </div>
  );
  return (
    <>
      <PageHeader title={t('title')} description={t('description')} action={action} />
      <HydrationBoundary state={dehydrate(client)}>
        <div className="flex flex-col gap-6">
          <AgentsTable ws={ws} />
          <section className="flex flex-col gap-3" aria-labelledby="agent-jobs-title">
            <h2 id="agent-jobs-title" className="text-h2 font-semibold tracking-tight">
              {t('jobs.title')}
            </h2>
            <AgentJobsTable ws={ws} />
          </section>
        </div>
      </HydrationBoundary>
    </>
  );
}
