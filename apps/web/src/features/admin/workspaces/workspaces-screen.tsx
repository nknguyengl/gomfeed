'use client';

import type { SystemWorkspace } from '@gomfeed/contracts';
import { useQuery } from '@tanstack/react-query';
import type { ColumnDef } from '@tanstack/react-table';
import Link from 'next/link';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import { useMemo } from 'react';

import { TableToolbar } from '@/components/app/data-table/table-toolbar';
import { SearchInput } from '@/components/app/search-input';
import { DataTableColumnHeader } from '@/components/data-table/data-table-column-header';
import { Badge } from '@/components/reui/badge';
import { useHubFetcher } from '@/data/data-source-context';
import { systemWorkspacesQuery } from '@/data/queries';
import { useDataTable } from '@/hooks/use-data-table';
import { hasHubFilters } from '@/lib/data-table-hub-query';
import type { DataTableFeatures } from '@/lib/data-table-features';
import { formatDate } from '@/lib/format';
import { SYSTEM_WORKSPACES_TABLE } from '@/lib/search-params';
import { useHubTableQuery } from '@/lib/use-table-extra-filters';

import { AdminTablePanel } from '../admin-table-panel';
import { industryName } from '../industry-name';
import { useIndustryOptions } from '../industry-options';

const NO_ROWS: SystemWorkspace[] = [];

/** Every workspace: industry and state, newest first, filtered and searched from the URL. */
export function WorkspacesScreen() {
  const t = useTranslations('admin.workspaces');
  const format = useFormatter();
  const locale = useLocale();
  const industryOptions = useIndustryOptions();
  const { query: hubQuery, extras } = useHubTableQuery(SYSTEM_WORKSPACES_TABLE);
  const query = useQuery(systemWorkspacesQuery(useHubFetcher(), hubQuery));
  const page = query.data;

  const columns = useMemo<ColumnDef<DataTableFeatures, SystemWorkspace>[]>(
    () => [
      {
        id: 'name',
        accessorKey: 'name',
        header: ({ column }) => <DataTableColumnHeader column={column} />,
        meta: { label: t('columns.name') },
        size: 260,
        cell: ({ row: { original: w } }) => (
          <span className="flex min-w-0 flex-col">
            <Link href={`/admin/workspaces/${w.id}`} className="truncate font-medium underline-offset-4 hover:underline">
              {w.name}
            </Link>
            <span className="text-muted-foreground truncate font-mono text-xs">{w.slug}</span>
          </span>
        ),
      },
      {
        id: 'state',
        accessorFn: (w) => (w.deletedAt ? 'deleted' : 'active'),
        header: ({ column }) => <DataTableColumnHeader column={column} />,
        meta: {
          label: t('columns.state'),
          options: [
            { value: 'active', label: t('state.active') },
            { value: 'deleted', label: t('state.deleted') },
          ],
          multiple: false,
        },
        size: 190,
        cell: ({ row: { original: w } }) =>
          w.deletedAt ? (
            <span className="flex flex-col gap-0.5">
              <Badge variant="destructive-light">{t('state.deleted')}</Badge>
              {w.purgeAfter ? <span className="text-muted-foreground text-xs">{t('purgeAfter', { date: formatDate(format, w.purgeAfter) })}</span> : null}
            </span>
          ) : (
            <Badge variant="success-light">{t('state.active')}</Badge>
          ),
      },
      {
        id: 'industryId',
        accessorFn: (w) => w.industry?.id ?? '',
        header: ({ column }) => <DataTableColumnHeader column={column} />,
        meta: { label: t('columns.industry'), options: industryOptions, multiple: false },
        size: 200,
        cell: ({ row: { original: w } }) =>
          w.industry ? <span className="block truncate">{industryName(w.industry, locale)}</span> : <span className="text-muted-foreground">—</span>,
      },
      {
        id: 'members',
        header: t('columns.members'),
        size: 100,
        cell: ({ row: { original: w } }) => <span className="tabular-nums">{w.memberCount}</span>,
      },
      {
        id: 'createdAt',
        accessorKey: 'createdAt',
        header: ({ column }) => <DataTableColumnHeader column={column} />,
        meta: { label: t('columns.createdAt') },
        size: 140,
        cell: ({ row: { original: w } }) => <span className="whitespace-nowrap tabular-nums">{formatDate(format, w.createdAt)}</span>,
      },
    ],
    [t, format, locale, industryOptions],
  );

  const { table } = useDataTable({
    mode: 'server',
    pageCount: page ? Math.ceil(page.total / page.perPage) : -1,
    rowCount: page?.total,
    data: page?.items ?? NO_ROWS,
    columns,
    config: SYSTEM_WORKSPACES_TABLE.config,
    getRowId: (w) => w.id,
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
