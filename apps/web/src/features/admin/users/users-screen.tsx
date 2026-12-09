'use client';

import type { SystemUser } from '@gomfeed/contracts';
import { useQuery } from '@tanstack/react-query';
import type { ColumnDef } from '@tanstack/react-table';
import { useFormatter, useTranslations } from 'next-intl';
import { useMemo } from 'react';

import { TableToolbar } from '@/components/app/data-table/table-toolbar';
import { SearchInput } from '@/components/app/search-input';
import { DataTableColumnHeader } from '@/components/data-table/data-table-column-header';
import { useHubFetcher } from '@/data/data-source-context';
import { systemUsersQuery } from '@/data/queries';
import { useDataTable } from '@/hooks/use-data-table';
import { hasHubFilters } from '@/lib/data-table-hub-query';
import type { DataTableFeatures } from '@/lib/data-table-features';
import { formatDate } from '@/lib/format';
import { SYSTEM_USERS_TABLE } from '@/lib/search-params';
import { useHubTableQuery } from '@/lib/use-table-extra-filters';

import { AdminTablePanel } from '../admin-table-panel';
import { ReloadButton } from '../reload-button';

const NO_ROWS: SystemUser[] = [];

/**
 * Every account, oldest first. The hub records each read of this list, so it is read in the browser
 * when the screen opens or the filters change, and again only from the reload button.
 */
export function UsersScreen() {
  const t = useTranslations('admin.users');
  const format = useFormatter();
  const { query: hubQuery, extras } = useHubTableQuery(SYSTEM_USERS_TABLE);
  const query = useQuery(systemUsersQuery(useHubFetcher(), hubQuery));
  const page = query.data;

  const columns = useMemo<ColumnDef<DataTableFeatures, SystemUser>[]>(
    () => [
      {
        id: 'email',
        accessorKey: 'email',
        header: ({ column }) => <DataTableColumnHeader column={column} />,
        meta: { label: t('columns.email') },
        size: 280,
        cell: ({ row: { original: u } }) => (
          <span className="flex min-w-0 flex-col">
            <span className="truncate font-medium">{u.email}</span>
            {u.name ? <span className="text-muted-foreground truncate text-xs">{u.name}</span> : null}
          </span>
        ),
      },
      {
        id: 'providers',
        header: t('columns.providers'),
        size: 170,
        cell: ({ row: { original: u } }) => <span className="text-muted-foreground text-xs">{u.providers.join(', ') || '—'}</span>,
      },
      {
        id: 'workspaces',
        header: t('columns.workspaces'),
        size: 120,
        cell: ({ row: { original: u } }) => <span className="tabular-nums">{u.workspaceCount}</span>,
      },
      {
        id: 'createdAt',
        accessorKey: 'createdAt',
        header: ({ column }) => <DataTableColumnHeader column={column} />,
        meta: { label: t('columns.createdAt') },
        size: 140,
        cell: ({ row: { original: u } }) => <span className="whitespace-nowrap tabular-nums">{formatDate(format, u.createdAt)}</span>,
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
    config: SYSTEM_USERS_TABLE.config,
    getRowId: (u) => u.id,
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
          actions={<ReloadButton onReload={() => void query.refetch()} pending={query.isFetching} />}
        />
      }
    />
  );
}
