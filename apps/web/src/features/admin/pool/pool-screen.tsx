'use client';

import type { PoolFeed } from '@gomfeed/contracts';
import { useQuery } from '@tanstack/react-query';
import type { ColumnDef } from '@tanstack/react-table';
import { useFormatter, useTranslations } from 'next-intl';
import { useMemo } from 'react';

import { TableToolbar } from '@/components/app/data-table/table-toolbar';
import { RelativeTime } from '@/components/app/relative-time';
import { DataTableColumnHeader } from '@/components/data-table/data-table-column-header';
import { Badge } from '@/components/reui/badge';
import { useHubFetcher, useNow } from '@/data/data-source-context';
import { poolFeedsQuery } from '@/data/queries';
import { useDataTable } from '@/hooks/use-data-table';
import { hasHubFilters } from '@/lib/data-table-hub-query';
import type { DataTableFeatures } from '@/lib/data-table-features';
import { formatCount } from '@/lib/format';
import { POOL_FEEDS_TABLE } from '@/lib/search-params';
import { useHubTableQuery } from '@/lib/use-table-extra-filters';

import { AdminTablePanel } from '../admin-table-panel';
import { useIndustryOptions } from '../industry-options';
import { SourceParamsText } from '../source-params';

const NO_ROWS: PoolFeed[] = [];

/** The shared pool's feeds and how their reads go, next to run first; read only. */
export function PoolScreen() {
  const t = useTranslations('admin.pool');
  const format = useFormatter();
  const now = useNow();
  const industryOptions = useIndustryOptions();
  const { query: hubQuery } = useHubTableQuery(POOL_FEEDS_TABLE);
  const query = useQuery(poolFeedsQuery(useHubFetcher(), hubQuery));
  const page = query.data;

  const columns = useMemo<ColumnDef<DataTableFeatures, PoolFeed>[]>(() => {
    const names = new Map(industryOptions.map((option) => [option.value, option.label]));
    return [
      {
        id: 'feed',
        header: t('columns.feed'),
        size: 340,
        cell: ({ row: { original: f } }) => (
          <span className="flex min-w-0 flex-col gap-1">
            <span className="text-sm whitespace-nowrap">
              {f.channel}
              <span className="text-muted-foreground"> · {f.action}</span>
            </span>
            <SourceParamsText params={f.params} />
          </span>
        ),
      },
      {
        id: 'industryId',
        accessorFn: (f) => f.industryIds[0] ?? '',
        header: ({ column }) => <DataTableColumnHeader column={column} />,
        meta: { label: t('columns.industries'), options: industryOptions, multiple: false },
        size: 220,
        cell: ({ row: { original: f } }) =>
          f.industryIds.length ? (
            <span className="flex flex-wrap gap-1">
              {f.industryIds.map((industryId) => (
                <Badge key={industryId} variant="secondary">
                  {names.get(industryId) ?? industryId.slice(0, 8)}
                </Badge>
              ))}
            </span>
          ) : (
            <span className="text-muted-foreground text-sm">{t('unread')}</span>
          ),
      },
      {
        id: 'postCount',
        accessorKey: 'postCount',
        header: ({ column }) => <DataTableColumnHeader column={column} />,
        meta: { label: t('columns.posts') },
        size: 110,
        cell: ({ row: { original: f } }) => <span className="tabular-nums">{formatCount(format, f.postCount)}</span>,
      },
      {
        id: 'nextRunAt',
        accessorKey: 'nextRunAt',
        header: ({ column }) => <DataTableColumnHeader column={column} />,
        meta: { label: t('columns.nextRun') },
        size: 140,
        cell: ({ row: { original: f } }) => <RelativeTime at={f.nextRunAt} now={now} />,
      },
      {
        id: 'lastRun',
        header: t('columns.lastRun'),
        size: 180,
        cell: ({ row: { original: f } }) =>
          f.lastRunAt ? (
            <span className="whitespace-nowrap">
              <RelativeTime at={f.lastRunAt} now={now} />
              {f.lastFetched !== null ? <span className="text-muted-foreground text-xs"> · {t('fetched', { count: f.lastFetched })}</span> : null}
            </span>
          ) : (
            <span className="text-muted-foreground">—</span>
          ),
      },
      {
        id: 'health',
        header: t('columns.health'),
        size: 200,
        cell: ({ row: { original: f } }) =>
          f.failCount > 0 ? (
            <span className="flex flex-col gap-0.5">
              <Badge variant="destructive-light">{t('failing', { count: f.failCount })}</Badge>
              {f.lastErrorCode ? <code className="text-muted-foreground font-mono text-xs">{f.lastErrorCode}</code> : null}
            </span>
          ) : f.emptyCount > 0 ? (
            <Badge variant="warning-light">{t('empty', { count: f.emptyCount })}</Badge>
          ) : (
            <Badge variant="success-light">{t('healthy')}</Badge>
          ),
      },
    ];
  }, [t, format, now, industryOptions]);

  const { table } = useDataTable({
    mode: 'server',
    pageCount: page ? Math.ceil(page.total / page.perPage) : -1,
    rowCount: page?.total,
    data: page?.items ?? NO_ROWS,
    columns,
    config: POOL_FEEDS_TABLE.config,
    getRowId: (f) => f.id,
  });

  return (
    <AdminTablePanel
      query={query}
      table={table}
      label={t('label')}
      errorTitle={t('loadFailed')}
      empty={hasHubFilters(hubQuery) ? t('noneMatch') : t('none')}
      toolbar={<TableToolbar table={table} />}
    />
  );
}
