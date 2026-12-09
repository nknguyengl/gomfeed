'use client';

import { INDUSTRY_STATUSES, type SystemIndustryListItem } from '@gomfeed/contracts';
import { useQuery } from '@tanstack/react-query';
import type { ColumnDef } from '@tanstack/react-table';
import Link from 'next/link';
import { useFormatter, useTranslations } from 'next-intl';
import { useMemo } from 'react';

import { TableToolbar } from '@/components/app/data-table/table-toolbar';
import { SearchInput } from '@/components/app/search-input';
import { DataTableColumnHeader } from '@/components/data-table/data-table-column-header';
import { Badge } from '@/components/reui/badge';
import { useHubFetcher } from '@/data/data-source-context';
import { systemIndustriesQuery } from '@/data/queries';
import { useDataTable } from '@/hooks/use-data-table';
import { hasHubFilters } from '@/lib/data-table-hub-query';
import type { DataTableFeatures } from '@/lib/data-table-features';
import { formatCount, formatDate } from '@/lib/format';
import { SYSTEM_INDUSTRIES_TABLE } from '@/lib/search-params';
import { useHubTableQuery } from '@/lib/use-table-extra-filters';

import { AdminTablePanel } from '../admin-table-panel';
import { isThin, MIN_GROUPS, MIN_SOURCE_KINDS, sourceKinds, sourceTotal } from './industry-coverage';
import { IndustryStatusBadge } from './industry-status-badge';

const NO_ROWS: SystemIndustryListItem[] = [];

/**
 * The industry catalog with the workspaces' proposals, newest first, filtered by status from the URL,
 * with how well the hub reads each: a priority industry below the thresholds is marked thin.
 */
export function IndustriesScreen() {
  const t = useTranslations('admin.industries');
  const format = useFormatter();
  const { query: hubQuery, extras } = useHubTableQuery(SYSTEM_INDUSTRIES_TABLE);
  const query = useQuery(systemIndustriesQuery(useHubFetcher(), hubQuery));
  const page = query.data;

  const columns = useMemo<ColumnDef<DataTableFeatures, SystemIndustryListItem>[]>(
    () => [
      {
        id: 'nameVi',
        accessorKey: 'nameVi',
        header: ({ column }) => <DataTableColumnHeader column={column} />,
        meta: { label: t('columns.name') },
        size: 280,
        cell: ({ row: { original: i } }) => (
          <span className="flex min-w-0 flex-col">
            <Link href={`/admin/industries/${i.id}`} className="truncate font-medium underline-offset-4 hover:underline">
              {i.nameVi}
            </Link>
            <span className="text-muted-foreground truncate text-xs">{i.nameEn}</span>
            {i.priority ? (
              <span className="mt-1 flex flex-wrap gap-1">
                <Badge variant="info-light">{t('priority')}</Badge>
                {i.status === 'approved' && isThin(i.coverage) ? (
                  <Badge variant="warning-light" title={t('thinHint', { kinds: MIN_SOURCE_KINDS, groups: MIN_GROUPS })}>
                    {t('thin')}
                  </Badge>
                ) : null}
              </span>
            ) : null}
          </span>
        ),
      },
      {
        id: 'status',
        accessorKey: 'status',
        header: ({ column }) => <DataTableColumnHeader column={column} />,
        meta: { label: t('columns.status'), options: INDUSTRY_STATUSES.map((value) => ({ value, label: t(`status.${value}`) })), multiple: false },
        size: 140,
        cell: ({ row: { original: i } }) => <IndustryStatusBadge status={i.status} />,
      },
      {
        id: 'sources',
        header: t('columns.sources'),
        size: 130,
        cell: ({ row: { original: i } }) => (
          <span className="flex flex-col tabular-nums">
            {formatCount(format, sourceTotal(i.coverage))}
            <span className="text-muted-foreground text-xs">{t('kinds', { count: sourceKinds(i.coverage) })}</span>
          </span>
        ),
      },
      {
        id: 'groups',
        header: t('columns.groups'),
        size: 100,
        cell: ({ row: { original: i } }) => <span className="tabular-nums">{formatCount(format, i.coverage.groups)}</span>,
      },
      {
        id: 'posts7d',
        header: t('columns.posts7d'),
        size: 110,
        cell: ({ row: { original: i } }) => <span className="tabular-nums">{formatCount(format, i.coverage.posts7d)}</span>,
      },
      {
        id: 'buyers7d',
        header: t('columns.buyers7d'),
        size: 140,
        cell: ({ row: { original: { coverage: c } } }) =>
          c.labelled7d > 0 ? (
            <span className="flex flex-col tabular-nums">
              {format.number(c.buyers7d / c.labelled7d, { style: 'percent', maximumFractionDigits: 1 })}
              <span className="text-muted-foreground text-xs">{t('buyersOf', { buyers: formatCount(format, c.buyers7d), labelled: formatCount(format, c.labelled7d) })}</span>
            </span>
          ) : (
            <span className="text-muted-foreground">—</span>
          ),
      },
      {
        id: 'lastSearchedAt',
        header: t('columns.lastSearchedAt'),
        size: 140,
        cell: ({ row: { original: i } }) =>
          i.coverage.lastSearchedAt ? (
            <span className="whitespace-nowrap tabular-nums">{formatDate(format, i.coverage.lastSearchedAt)}</span>
          ) : (
            <span className="text-muted-foreground">—</span>
          ),
      },
      {
        id: 'origin',
        header: t('columns.origin'),
        size: 200,
        cell: ({ row: { original: i } }) =>
          i.createdByWorkspaceId ? (
            <Link href={`/admin/workspaces/${i.createdByWorkspaceId}`} className="text-sm underline-offset-4 hover:underline">
              {t('origin.workspace')}
            </Link>
          ) : (
            <span className="text-muted-foreground text-sm">{t('origin.operator')}</span>
          ),
      },
      {
        id: 'createdAt',
        accessorKey: 'createdAt',
        header: ({ column }) => <DataTableColumnHeader column={column} />,
        meta: { label: t('columns.createdAt') },
        size: 140,
        cell: ({ row: { original: i } }) => <span className="whitespace-nowrap tabular-nums">{formatDate(format, i.createdAt)}</span>,
      },
      {
        id: 'reviewedAt',
        header: t('columns.reviewedAt'),
        size: 180,
        cell: ({ row: { original: i } }) =>
          i.reviewedAt ? (
            <span className="whitespace-nowrap tabular-nums">
              {formatDate(format, i.reviewedAt)}
              {i.reviewedBy ? <span className="text-muted-foreground text-xs"> · {i.reviewedBy}</span> : null}
            </span>
          ) : (
            <span className="text-muted-foreground">—</span>
          ),
      },
    ],
    [t, format],
  );

  const { table } = useDataTable({
    mode: 'server',
    pageCount: page ? Math.ceil(page.total / page.perPage) : -1,
    rowCount: page?.total,
    data: page?.items ?? NO_ROWS,
    columns,
    config: SYSTEM_INDUSTRIES_TABLE.config,
    getRowId: (i) => i.id,
  });

  return (
    <AdminTablePanel
      query={query}
      table={table}
      label={t('label')}
      errorTitle={t('loadFailed')}
      empty={hasHubFilters(hubQuery) ? t('noneMatch') : t('empty')}
      toolbar={
        <TableToolbar
          table={table}
          filtered={Boolean(extras.values.q)}
          onResetFilters={() => extras.set({ q: '' })}
          search={
            <SearchInput
              label={t('search')}
              value={extras.values.q ?? ''}
              onValueChange={(next) => extras.set({ q: next }, { debounce: true })}
              className="w-full sm:w-72"
            />
          }
        />
      }
    />
  );
}
