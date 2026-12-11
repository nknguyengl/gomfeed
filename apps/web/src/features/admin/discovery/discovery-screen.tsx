'use client';

import { GROUP_CANDIDATE_STATES, type GroupCandidateState, type GroupScoreVerdict, type SystemGroupCandidate, type SystemGroupSearch } from '@gomfeed/contracts';
import { useQuery } from '@tanstack/react-query';
import type { ColumnDef } from '@tanstack/react-table';
import { useFormatter, useTranslations } from 'next-intl';
import { useMemo } from 'react';

import { TableToolbar } from '@/components/app/data-table/table-toolbar';
import { ErrorState } from '@/components/app/error-state';
import { Panel, PanelHead, PanelTitle } from '@/components/app/panel';
import { RelativeTime } from '@/components/app/relative-time';
import { TableSkeleton } from '@/components/app/table-skeleton';
import { DataTableColumnHeader } from '@/components/data-table/data-table-column-header';
import { Badge, type BadgeProps } from '@/components/reui/badge';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useHubFetcher, useNow } from '@/data/data-source-context';
import { groupCandidatesQuery, groupSearchesQuery } from '@/data/queries';
import { useDataTable } from '@/hooks/use-data-table';
import { hasHubFilters } from '@/lib/data-table-hub-query';
import type { DataTableFeatures } from '@/lib/data-table-features';
import { formatCount } from '@/lib/format';
import { GROUP_CANDIDATES_TABLE } from '@/lib/search-params';
import { useHubTableQuery } from '@/lib/use-table-extra-filters';
import { errorDetailsOf } from '@/lib/describe-error';

import { useAdminDescribeError } from '../admin-error';
import { AdminTablePanel } from '../admin-table-panel';
import { useIndustryOptions } from '../industry-options';
import { WebLink } from '../web-link';
import { RequestSearchButton } from './request-search';

const NO_ROWS: SystemGroupCandidate[] = [];

const STATE_BADGE: Record<GroupCandidateState, BadgeProps['variant']> = {
  new: 'info-light',
  probed: 'success-light',
  unreadable: 'destructive-light',
  name_filtered: 'secondary',
  too_few_posts: 'warning-light',
  duplicate: 'secondary',
};

const VERDICT_BADGE: Record<GroupScoreVerdict, BadgeProps['variant']> = {
  admitted: 'success-light',
  kept: 'success-light',
  rejected: 'destructive-light',
  retired: 'destructive-light',
  over_capacity: 'warning-light',
};

const groupUrl = (key: string) => `https://www.facebook.com/groups/${encodeURIComponent(key)}`;

/**
 * The group finder's work, for the back office: the groups it found with their latest score per
 * industry, its web searches of the last days, and a way to ask it to search an industry on its next
 * run or right now. The industry filter of the groups narrows the searches too. Reads are not audited.
 */
export function DiscoveryScreen() {
  const { query: hubQuery } = useHubTableQuery(GROUP_CANDIDATES_TABLE);
  const industryId = typeof hubQuery.industryId === 'string' ? hubQuery.industryId : undefined;
  return (
    <div className="flex flex-col gap-5">
      <CandidatesTable industryId={industryId} />
      <SearchesPanel industryId={industryId} />
    </div>
  );
}

function CandidatesTable({ industryId }: { industryId: string | undefined }) {
  const t = useTranslations('admin.discovery');
  const format = useFormatter();
  const now = useNow();
  const industryOptions = useIndustryOptions();
  const { query: hubQuery } = useHubTableQuery(GROUP_CANDIDATES_TABLE);
  const query = useQuery(groupCandidatesQuery(useHubFetcher(), hubQuery));
  const page = query.data;

  const columns = useMemo<ColumnDef<DataTableFeatures, SystemGroupCandidate>[]>(() => {
    const stateOptions = GROUP_CANDIDATE_STATES.map((state) => ({ value: state, label: t(`state.${state}`) }));
    return [
      {
        id: 'group',
        header: t('candidates.columns.group'),
        size: 300,
        cell: ({ row: { original: c } }) => (
          <span className="flex min-w-0 flex-col gap-0.5">
            <span className="truncate text-sm">{c.title ?? <span className="text-muted-foreground">{t('candidates.untitled')}</span>}</span>
            <WebLink url={groupUrl(c.key)} className="text-muted-foreground font-mono text-xs" />
          </span>
        ),
      },
      {
        // Filters only: the scores column says which industries a group was scored for.
        id: 'industryId',
        accessorFn: () => '',
        header: ({ column }) => <DataTableColumnHeader column={column} />,
        meta: { label: t('candidates.columns.industry'), options: industryOptions, multiple: false },
        enableHiding: false,
      },
      {
        id: 'state',
        accessorKey: 'state',
        header: ({ column }) => <DataTableColumnHeader column={column} />,
        meta: { label: t('candidates.columns.state'), options: stateOptions, multiple: false },
        size: 170,
        cell: ({ row: { original: c } }) => (
          <span className="flex flex-col items-start gap-0.5">
            <Badge variant={STATE_BADGE[c.state]}>{t(`state.${c.state}`)}</Badge>
            <span className="text-muted-foreground text-xs">{t(`foundBy.${c.foundBy}`)}</span>
          </span>
        ),
      },
      {
        id: 'scores',
        header: t('candidates.columns.scores'),
        size: 340,
        cell: ({ row: { original: c } }) =>
          c.scores.length ? (
            <ul className="flex min-w-0 flex-col gap-1.5">
              {c.scores.map((s) => (
                <li key={s.industryId} className="flex min-w-0 flex-col gap-0.5" title={s.reason}>
                  <span className="flex flex-wrap items-center gap-1.5 text-sm">
                    <Badge variant={VERDICT_BADGE[s.verdict]}>{t(`verdict.${s.verdict}`)}</Badge>
                    <span className="truncate">{s.industry}</span>
                  </span>
                  <span className="text-muted-foreground text-xs">
                    {t(`kind.${s.kind}`)} · {t('candidates.score', { buyers: formatCount(format, s.buyerPosts), sample: formatCount(format, s.sampleSize) })} ·{' '}
                    {s.reason}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <span className="text-muted-foreground text-sm">{t('candidates.noScore')}</span>
          ),
      },
      {
        id: 'probes',
        header: t('candidates.columns.probes'),
        size: 150,
        cell: ({ row: { original: c } }) => (
          <span className="flex flex-col gap-0.5">
            <span className="text-sm">{t('candidates.probes', { count: c.probeCount })}</span>
            {c.lastProbedAt ? <RelativeTime at={c.lastProbedAt} now={now} /> : null}
          </span>
        ),
      },
      {
        id: 'createdAt',
        accessorKey: 'createdAt',
        header: ({ column }) => <DataTableColumnHeader column={column} />,
        meta: { label: t('candidates.columns.createdAt') },
        size: 130,
        cell: ({ row: { original: c } }) => <RelativeTime at={c.createdAt} now={now} />,
      },
    ];
  }, [t, format, now, industryOptions]);

  const { table } = useDataTable({
    mode: 'server',
    pageCount: page ? Math.ceil(page.total / page.perPage) : -1,
    rowCount: page?.total,
    data: page?.items ?? NO_ROWS,
    columns,
    config: GROUP_CANDIDATES_TABLE.config,
    getRowId: (c) => c.key,
    initialState: { columnVisibility: { industryId: false } },
  });

  return (
    <AdminTablePanel
      query={query}
      table={table}
      label={t('candidates.label')}
      errorTitle={t('candidates.loadFailed')}
      empty={hasHubFilters(hubQuery) ? t('candidates.noneMatch') : t('candidates.none')}
      toolbar={
        <TableToolbar
          table={table}
          actions={<RequestSearchButton industryId={industryId} />}
        />
      }
    />
  );
}

function SearchesPanel({ industryId }: { industryId: string | undefined }) {
  const t = useTranslations('admin.discovery.searches');
  const describe = useAdminDescribeError();
  const query = useQuery(groupSearchesQuery(useHubFetcher(), industryId));
  const list = query.data;

  return (
    <Panel>
      <PanelHead>
        <PanelTitle className="text-sm">{t('title', { days: list?.days ?? 7 })}</PanelTitle>
      </PanelHead>
      {query.isError && !list ? (
        <ErrorState title={t('loadFailed')} message={describe(query.error)} details={errorDetailsOf(query.error)} onRetry={() => void query.refetch()} />
      ) : !list ? (
        <TableSkeleton rows={3} />
      ) : list.items.length === 0 ? (
        <p className="text-muted-foreground px-4 py-6 text-sm">{t('none', { days: list.days })}</p>
      ) : (
        <SearchesTable searches={list.items} />
      )}
    </Panel>
  );
}

function SearchesTable({ searches }: { searches: readonly SystemGroupSearch[] }) {
  const t = useTranslations('admin.discovery.searches');
  const now = useNow();
  return (
    <Table aria-label={t('label')}>
      <TableHeader>
        <TableRow>
          <TableHead className="w-32">{t('columns.at')}</TableHead>
          <TableHead>{t('columns.industry')}</TableHead>
          <TableHead>{t('columns.query')}</TableHead>
          <TableHead className="w-28">{t('columns.engine')}</TableHead>
          <TableHead className="w-40">{t('columns.result')}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {searches.map((s, i) => (
          <TableRow key={`${s.searchedAt}-${i}`}>
            <TableCell>
              <RelativeTime at={s.searchedAt} now={now} />
            </TableCell>
            <TableCell className="text-sm">{s.industry}</TableCell>
            <TableCell className="text-sm whitespace-normal">{s.query}</TableCell>
            <TableCell className="text-muted-foreground font-mono text-xs">{s.engine}</TableCell>
            <TableCell>
              {s.ok ? (
                <span className="text-sm">{t('results', { count: s.resultCount })}</span>
              ) : (
                <span className="flex flex-wrap items-center gap-1.5">
                  <Badge variant="destructive-light">{t('failed')}</Badge>
                  {s.errorCode ? <code className="text-muted-foreground font-mono text-xs">{s.errorCode}</code> : null}
                </span>
              )}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
