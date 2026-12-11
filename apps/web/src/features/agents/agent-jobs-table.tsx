'use client';

import { type AgentJobSummary, JOB_KINDS, JOB_STATES, type JobKind } from '@gomfeed/contracts';
import { useQuery } from '@tanstack/react-query';
import type { ColumnDef } from '@tanstack/react-table';
import { useTranslations } from 'next-intl';
import { useMemo } from 'react';

import { AppDataTable } from '@/components/app/data-table/app-data-table';
import { TableToolbar } from '@/components/app/data-table/table-toolbar';
import { ErrorCell } from '@/components/app/error-cell';
import { ErrorState } from '@/components/app/error-state';
import { Panel } from '@/components/app/panel';
import { RelativeTime } from '@/components/app/relative-time';
import { DataTableColumnHeader } from '@/components/data-table/data-table-column-header';
import { useHubFetcher, useNow } from '@/data/data-source-context';
import { agentJobsQuery, agentsQuery } from '@/data/queries';
import { useDataTable } from '@/hooks/use-data-table';
import { JOB_KIND_KEYS } from '@/lib/agent-display';
import type { DataTableFeatures } from '@/lib/data-table-features';
import { errorDetailsOf } from '@/lib/describe-error';
import { AGENT_JOBS_TABLE } from '@/lib/search-params';
import { useHubTableQuery } from '@/lib/use-table-extra-filters';

import { JobStateBadge } from './agent-badges';

const NO_JOBS: AgentJobSummary[] = [];

/**
 * The workspace's agent jobs, newest first, a page at a time. Its paging, sort and filters sit under
 * the `jobs.` prefix of the URL, so they never move the agents table on the same page.
 */
export function AgentJobsTable({ ws }: { ws: string }) {
  const t = useTranslations();
  const now = useNow();
  const fetcher = useHubFetcher();
  const { query: hubQuery } = useHubTableQuery(AGENT_JOBS_TABLE);
  const query = useQuery(agentJobsQuery(fetcher, ws, hubQuery));
  const agents = useQuery(agentsQuery(fetcher, ws)).data;
  const page = query.data;

  const columns = useMemo<ColumnDef<DataTableFeatures, AgentJobSummary>[]>(() => {
    const hostOf = new Map((agents?.items ?? []).map((agent) => [agent.id as string, agent.hostname]));
    const header: ColumnDef<DataTableFeatures, AgentJobSummary>['header'] = ({ column }) => <DataTableColumnHeader column={column} />;
    const kindOptions = (Object.keys(JOB_KINDS) as JobKind[]).map((value) => ({ value, label: t(`agents.jobs.kinds.${JOB_KIND_KEYS[value]}`) }));
    return [
      {
        id: 'id',
        accessorKey: 'id',
        header,
        meta: { label: t('agents.jobs.job') },
        size: 100,
        cell: ({ row }) => (
          <code className="font-mono text-xs" title={row.original.id}>
            {row.original.id.slice(0, 8)}
          </code>
        ),
      },
      {
        id: 'kind',
        accessorKey: 'kind',
        header,
        meta: { label: t('agents.jobs.kind'), options: kindOptions },
        size: 140,
        cell: ({ row }) => <span className="whitespace-nowrap">{t(`agents.jobs.kinds.${JOB_KIND_KEYS[row.original.kind]}`)}</span>,
      },
      {
        id: 'state',
        accessorKey: 'state',
        header,
        meta: { label: t('agents.jobs.state'), options: JOB_STATES.map((value) => ({ value, label: t(`agents.jobState.${value}`) })) },
        size: 120,
        cell: ({ row }) => <JobStateBadge state={row.original.state} />,
      },
      {
        id: 'agentId',
        accessorKey: 'agentId',
        header,
        meta: {
          label: t('agents.jobs.agent'),
          options: (agents?.items ?? []).map((agent) => ({ value: agent.id as string, label: agent.hostname })),
          multiple: false,
        },
        size: 150,
        cell: ({ row }) => <span className="block truncate">{hostOf.get(row.original.agentId) ?? row.original.agentId.slice(0, 8)}</span>,
      },
      {
        id: 'profile',
        accessorKey: 'profile',
        header,
        meta: { label: t('agents.jobs.profile') },
        size: 120,
        cell: ({ row }) => <span className="block truncate">{row.original.profile}</span>,
      },
      {
        id: 'attempt',
        accessorKey: 'attempt',
        header,
        meta: { label: t('agents.jobs.attempt') },
        size: 80,
        cell: ({ row }) => <span className="tabular-nums">{row.original.attempt}</span>,
      },
      {
        id: 'rowCount',
        accessorKey: 'rowCount',
        header,
        meta: { label: t('agents.jobs.rows') },
        size: 80,
        cell: ({ row }) => <span className="tabular-nums">{row.original.rowCount ?? '—'}</span>,
      },
      {
        id: 'error',
        accessorKey: 'error',
        header,
        meta: { label: t('agents.jobs.error') },
        size: 240,
        cell: ({ row }) => {
          const error = row.original.error;
          if (!error) return <span className="text-muted-foreground">—</span>;
          return <ErrorCell code={error.code} />;
        },
      },
      {
        id: 'createdAt',
        accessorKey: 'createdAt',
        header,
        meta: { label: t('agents.jobs.created') },
        size: 110,
        cell: ({ row }) => <RelativeTime at={row.original.createdAt} now={now} />,
      },
      {
        id: 'finishedAt',
        accessorKey: 'finishedAt',
        header,
        meta: { label: t('agents.jobs.finished') },
        size: 110,
        cell: ({ row }) => <RelativeTime at={row.original.finishedAt} now={now} />,
      },
    ];
  }, [t, now, agents]);

  const pageCount = page ? Math.ceil(page.total / page.perPage) : -1;
  const { table } = useDataTable({
    mode: 'server',
    pageCount,
    rowCount: page?.total,
    data: page?.items ?? NO_JOBS,
    columns,
    config: AGENT_JOBS_TABLE.config,
    getRowId: (job) => job.id,
  });
  const filtered = Boolean(hubQuery.state || hubQuery.kind || hubQuery.agentId);

  return (
    <Panel>
      {query.isError && !page ? (
        <ErrorState message={t('errors.load')} details={errorDetailsOf(query.error)} onRetry={() => void query.refetch()} />
      ) : (
        <AppDataTable
          table={table}
          label={t('agents.jobs.label')}
          toolbar={<TableToolbar table={table} />}
          loading={!page}
          empty={filtered ? t('agents.jobs.noneMatch') : t('agents.jobs.none')}
        />
      )}
    </Panel>
  );
}
