'use client';

import type { ReactTable, RowData } from '@tanstack/react-table';
import type { ReactNode } from 'react';

import { DataTableToolbar } from '@/components/data-table/data-table-toolbar';
import type { DataTableFeatures } from '@/lib/data-table-features';

export interface TableToolbarProps<TData extends RowData> {
  table: ReactTable<DataTableFeatures, TData, unknown>;
  /** The screen's own filters (presets), written through `useTableExtraFilters`. */
  children?: ReactNode;
  /** The screen's search box, at the end of the column filters' row. */
  search?: ReactNode;
  /** The screen's buttons (reload, create), after the search box; on a phone they take their own row. */
  actions?: ReactNode;
  /** Whether the screen's own filters or search are set; the reset then shows and clears them too. */
  filtered?: boolean;
  onResetFilters?: () => void;
}

/**
 * A server table's filters on one row: the screen's own controls, the column filters and their reset
 * that the data-table hook keeps in the URL, then the search box at the row's end.
 */
export function TableToolbar<TData extends RowData>({ table, children, search, actions, filtered, onResetFilters }: TableToolbarProps<TData>) {
  return (
    <DataTableToolbar table={table} filters={children} filtered={filtered} onResetFilters={onResetFilters} actions={actions} className="p-0">
      {search}
    </DataTableToolbar>
  );
}
