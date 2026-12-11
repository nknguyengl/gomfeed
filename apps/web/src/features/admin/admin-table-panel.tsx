'use client';

import type { UseQueryResult } from '@tanstack/react-query';
import type { RowData } from '@tanstack/react-table';
import type { ReactNode } from 'react';

import { AppDataTable, type AppDataTableProps } from '@/components/app/data-table/app-data-table';
import { ErrorState } from '@/components/app/error-state';
import { Panel } from '@/components/app/panel';
import { errorDetailsOf } from '@/lib/describe-error';

import { useAdminDescribeError } from './admin-error';

/**
 * A back-office list: the table, or what went wrong when the first page never came. A failed
 * refetch over rows already shown keeps them.
 */
export function AdminTablePanel<T extends RowData>({
  query,
  table,
  label,
  toolbar,
  empty,
  errorTitle,
  onRowClick,
  actionBar,
  loading = !query.data,
}: {
  query: UseQueryResult<unknown>;
  table: AppDataTableProps<T>['table'];
  onRowClick?: (row: T) => void;
  /** Bulk actions over the checked rows of the page. */
  actionBar?: ReactNode;
  /** Placeholder rows; by default while the first page has not come. */
  loading?: boolean;
  label: string;
  toolbar: ReactNode;
  empty: ReactNode;
  errorTitle: string;
}) {
  const describe = useAdminDescribeError();
  return (
    <Panel>
      {query.isError && !query.data ? (
        <ErrorState title={errorTitle} message={describe(query.error)} details={errorDetailsOf(query.error)} onRetry={() => void query.refetch()} />
      ) : (
        <AppDataTable table={table} label={label} toolbar={toolbar} loading={loading} empty={empty} onRowClick={onRowClick} actionBar={actionBar} />
      )}
    </Panel>
  );
}
