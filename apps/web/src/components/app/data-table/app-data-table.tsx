'use client';

import {
  type Cell,
  type ColumnPinningPosition,
  FlexRender,
  type Header,
  type ReactTable,
  type Row,
  type RowData,
  Subscribe,
  type TableState,
} from '@tanstack/react-table';
import { useTranslations } from 'next-intl';
import { type KeyboardEvent, type MouseEvent, type ReactNode, memo, useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';

import { PanelFoot, PanelToolbar } from '@/components/app/panel';
import { DataTablePagination } from '@/components/data-table/data-table-pagination';
import { useDirection } from '@/components/ui/direction';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useIsMobile } from '@/hooks/use-mobile';
import type { DataTableFeatures } from '@/lib/data-table-features';
import {
  type ResultStatus,
  getAriaSort,
  getColumnPinningStyle,
  getColumnSizingStyle,
  getResultStatus,
  getVisibleSelectedRows,
} from '@/lib/data-table-utils';
import { cn } from '@/lib/utils';

/** The screen-reader status line waits for typing and paging to settle before it speaks. */
const RESULT_STATUS_DELAY_MS = 500;

/** Placeholder rows while the first page loads. */
const SKELETON_ROWS = 5;

/** A click on one of these inside a row acts on that control, not on the row. */
const INTERACTIVE_TARGET = 'a, button, input, select, textarea, label, [role="checkbox"], [role="menuitem"], [role="switch"]';

/**
 * The DS open row: a brand tint and a thin rail at the start edge. The tint is 7%, not the DS 14% of
 * dark mode, so muted text on it keeps 4.5:1 on a dark card.
 */
const HIGHLIGHTED_ROW = 'data-highlighted:bg-brand/7 data-highlighted:shadow-rail';

type AnyTable<TData extends RowData> = ReactTable<DataTableFeatures, TData, unknown>;

/** What a card below the `md` breakpoint gets beside its row. */
export interface MobileCardContext {
  /** Opens the row as a click on its table row would; set only when the table has `onRowClick`. */
  open?: () => void;
  /** Whether this is the row whose details are open. */
  highlighted: boolean;
}

export interface AppDataTableProps<TData extends RowData> {
  /** The table `useDataTable` returns, in server or client mode. */
  table: AnyTable<TData>;
  /** The table's accessible name. */
  label: string;
  /** Opens a row, from a click anywhere on it or Enter while it has focus. */
  onRowClick?: (row: TData) => void;
  /**
   * The row whose details are open beside the table. It is marked with `aria-current`, apart from the
   * checkbox selection, so it neither shows the action bar nor clears on Escape.
   */
  selectedRowId?: string | null;
  /** Filters above the table, set in the panel's toolbar strip. */
  toolbar?: ReactNode;
  /** Bulk actions, shown while at least one row on the page is checked. */
  actionBar?: ReactNode;
  /** Shows placeholder rows instead of the rows, e.g. while the first page loads. */
  loading?: boolean;
  /** What an empty table says; "No results." by default. */
  empty?: ReactNode;
  /**
   * Below the `md` breakpoint, each row as a card in a list instead of a table row, with the same
   * paging, loading and empty states. A card that opens its row puts a real button or link on its
   * name that calls `open`; the rest of the card widens the hit area. Rows cannot be checked as
   * cards, so a table with bulk actions keeps the table.
   */
  renderMobileCard?: (row: TData, context: MobileCardContext) => ReactNode;
  className?: string;
}

/**
 * A DiceUI data table set straight inside a `Panel`: an optional toolbar strip, the table, and the
 * count and paging in the panel foot. Adapted from DiceUI's `data-table.tsx` for row opening.
 */
export function AppDataTable<TData extends RowData>({
  table,
  label,
  onRowClick,
  selectedRowId = null,
  toolbar,
  actionBar,
  loading = false,
  empty,
  renderMobileCard,
  className,
}: AppDataTableProps<TData>) {
  const dir = useDirection();
  const isMobile = useIsMobile();
  const asCards = renderMobileCard !== undefined && isMobile;

  // Rows are memoised, so they get one stable opener that always calls the latest `onRowClick`.
  const onRowClickRef = useRef(onRowClick);
  useLayoutEffect(() => {
    onRowClickRef.current = onRowClick;
  });
  const openRow = useCallback((row: TData) => onRowClickRef.current?.(row), []);

  function onTableKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== 'Escape' || event.defaultPrevented) return;
    // Escape clears the checked rows on this page; the open row is the screen's to close.
    const selectedRowIds = getVisibleSelectedRows(table).map((row) => row.id);
    if (selectedRowIds.length === 0) return;
    event.preventDefault();
    table.setRowSelection((prev) => {
      const next = { ...prev };
      for (const rowId of selectedRowIds) delete next[rowId];
      return next;
    });
  }

  return (
    <div data-slot="data-table" dir={dir} className={cn('flex min-w-0 flex-col', className)}>
      {toolbar ? <PanelToolbar>{toolbar}</PanelToolbar> : null}
      {asCards ? (
        <DataTableCards
          table={table}
          label={label}
          loading={loading}
          clickable={onRowClick !== undefined}
          openRow={openRow}
          selectedRowId={selectedRowId}
          empty={empty}
          renderCard={renderMobileCard}
        />
      ) : (
        // A size container, so the empty state can span what the panel shows rather than the scrolled table.
        <div className="@container/table isolate min-w-0" onKeyDown={onTableKeyDown}>
          <DataTableLayout table={table} label={label} loading={loading}>
            <DataTableHeader table={table} />
            {loading ? (
              <DataTableLoadingBody table={table} />
            ) : (
              <DataTableBody table={table} clickable={onRowClick !== undefined} openRow={openRow} selectedRowId={selectedRowId} empty={empty} />
            )}
          </DataTableLayout>
        </div>
      )}
      {loading ? null : <DataTableResultStatus table={table} />}
      {loading ? null : <DataTableFoot table={table} />}
      {actionBar ? <DataTableActionBar table={table} actionBar={actionBar} /> : null}
    </div>
  );
}

function DataTableLayout<TData extends RowData>({
  table,
  label,
  loading,
  children,
}: {
  table: AnyTable<TData>;
  label: string;
  loading: boolean;
  children: ReactNode;
}) {
  return (
    <table.Subscribe selector={selectLayoutState}>
      {() => (
        <Table aria-label={label} aria-busy={loading || undefined} className="table-fixed" style={getColumnSizingStyle(table)}>
          {children}
        </Table>
      )}
    </table.Subscribe>
  );
}

function DataTableHeader<TData extends RowData>({ table }: { table: AnyTable<TData> }) {
  return (
    <table.Subscribe selector={selectHeaderState}>
      {() => (
        <TableHeader className="[&_tr]:border-subtle">
          {table.getHeaderGroups().map((headerGroup) => (
            <TableRow key={headerGroup.id} className="group/row hover:bg-transparent">
              {headerGroup.headers.map((header) => (
                <DataTableHeadCell key={header.id} header={header} pinned={header.column.getIsPinned()} />
              ))}
            </TableRow>
          ))}
        </TableHeader>
      )}
    </table.Subscribe>
  );
}

function DataTableHeadCell<TData extends RowData>({ header, pinned }: { header: Header<DataTableFeatures, TData>; pinned: ColumnPinningPosition }) {
  return (
    <Subscribe source={header.column.table.atoms.sorting} selector={(sorting) => getAriaSort(sorting, header.column.id)}>
      {(ariaSort) => (
        <TableHead
          aria-sort={ariaSort}
          colSpan={header.colSpan}
          className={cn('text-secondary-foreground/80 bg-muted/40 px-3 text-start font-normal first:ps-4 last:pe-4', getPinnedClassName(pinned))}
          style={getColumnPinningStyle(header.column, pinned)}
        >
          {header.isPlaceholder ? null : <FlexRender header={header} />}
        </TableHead>
      )}
    </Subscribe>
  );
}

/** Pinned cells scroll over the others, so they paint the card behind them. */
function getPinnedClassName(pinned: ColumnPinningPosition) {
  return cn('overflow-hidden', pinned && 'bg-card group-hover/row:bg-muted');
}

const CELL_CLASS_NAME = 'px-3 py-2.5 first:ps-4 last:pe-4';

/** A card in the narrow list: padded like the panel's toolbar, split from the next by a faint rule. */
const CARD_CLASS_NAME = 'border-subtle border-b px-4 py-3 last:border-b-0';

function DataTableBody<TData extends RowData>({
  table,
  clickable,
  openRow,
  selectedRowId,
  empty,
}: {
  table: AnyTable<TData>;
  clickable: boolean;
  openRow: (row: TData) => void;
  selectedRowId: string | null;
  empty: ReactNode;
}) {
  const t = useTranslations('table');
  const rows = table.getRowModel().rows;

  if (!rows.length) {
    return (
      <Subscribe source={table.atoms.columnVisibility}>
        {() => (
          <TableBody>
            <TableRow className="hover:bg-transparent">
              <TableCell colSpan={table.getVisibleLeafColumns().length || 1} className="p-0">
                {/* Pinned to the visible width: a wide table scrolled sideways keeps it in view and centred. */}
                <div className="text-muted-foreground sticky start-0 flex min-h-24 w-[100cqw] items-center justify-center p-4 text-center whitespace-normal">
                  {empty ?? t('empty')}
                </div>
              </TableCell>
            </TableRow>
          </TableBody>
        )}
      </Subscribe>
    );
  }

  return (
    <TableBody>
      {rows.map((row) => (
        <DataTableRow
          key={row.id}
          row={row}
          columns={table.options.columns}
          clickable={clickable}
          openRow={openRow}
          highlighted={row.id === selectedRowId}
        />
      ))}
    </TableBody>
  );
}

function DataTableLoadingBody<TData extends RowData>({ table }: { table: AnyTable<TData> }) {
  const t = useTranslations('table');
  const columnCount = table.getVisibleLeafColumns().length || 1;
  return (
    <TableBody>
      {Array.from({ length: SKELETON_ROWS }, (_, rowIndex) => (
        <TableRow key={rowIndex} className="hover:bg-transparent">
          {Array.from({ length: columnCount }, (_, cellIndex) => (
            <TableCell key={cellIndex} className={CELL_CLASS_NAME}>
              {rowIndex === 0 && cellIndex === 0 ? (
                <span role="status" className="sr-only">
                  {t('loading')}
                </span>
              ) : null}
              <Skeleton className="h-4 w-full" />
            </TableCell>
          ))}
        </TableRow>
      ))}
    </TableBody>
  );
}

/** The rows as a list of cards, for a screen too narrow for the table's columns. */
function DataTableCards<TData extends RowData>({
  table,
  label,
  loading,
  clickable,
  openRow,
  selectedRowId,
  empty,
  renderCard,
}: {
  table: AnyTable<TData>;
  label: string;
  loading: boolean;
  clickable: boolean;
  openRow: (row: TData) => void;
  selectedRowId: string | null;
  empty: ReactNode;
  renderCard: (row: TData, context: MobileCardContext) => ReactNode;
}) {
  const t = useTranslations('table');

  if (loading) {
    return (
      <ul aria-label={label} aria-busy="true">
        {Array.from({ length: SKELETON_ROWS }, (_, index) => (
          <li key={index} className={cn(CARD_CLASS_NAME, 'flex flex-col gap-2')}>
            {index === 0 ? (
              <span role="status" className="sr-only">
                {t('loading')}
              </span>
            ) : null}
            <Skeleton className="h-4 w-2/3" />
            <Skeleton className="h-4 w-1/3" />
          </li>
        ))}
      </ul>
    );
  }

  const rows = table.getRowModel().rows;
  if (!rows.length) {
    return <div className="text-muted-foreground flex min-h-24 items-center justify-center p-4 text-center">{empty ?? t('empty')}</div>;
  }

  return (
    <ul aria-label={label}>
      {rows.map((row) => {
        const highlighted = row.id === selectedRowId;
        const open = clickable ? () => openRow(row.original) : undefined;
        return (
          <li
            key={row.id}
            data-highlighted={highlighted || undefined}
            aria-current={highlighted ? 'true' : undefined}
            // The card's own button or link opens it from the keyboard; a click elsewhere on it is the same.
            onClick={open ? (event) => (isOnControl(event) ? undefined : open()) : undefined}
            className={cn(CARD_CLASS_NAME, HIGHLIGHTED_ROW, open && 'hover:bg-muted/40 cursor-pointer transition-colors')}
          >
            {renderCard(row.original, { open, highlighted })}
          </li>
        );
      })}
    </ul>
  );
}

/** Whether a click landed on a control inside the row or card, which acts on its own. */
function isOnControl(event: MouseEvent<HTMLElement>): boolean {
  const target = event.target instanceof Element ? event.target.closest(INTERACTIVE_TARGET) : null;
  return target !== null && event.currentTarget.contains(target);
}

function DataTableResultStatus<TData extends RowData>({ table }: { table: AnyTable<TData> }) {
  return (
    <table.Subscribe selector={(state) => getResultStatus(table, state.pagination.pageIndex)}>
      {(status) => <DataTableResultStatusText status={status} />}
    </table.Subscribe>
  );
}

function DataTableResultStatusText({ status }: { status: ResultStatus }) {
  const t = useTranslations('table.status');
  const text = formatResultStatus(t, status);
  const [settledText, setSettledText] = useState(text);

  useEffect(() => {
    const timer = setTimeout(() => setSettledText(text), RESULT_STATUS_DELAY_MS);
    return () => clearTimeout(timer);
  }, [text]);

  return (
    <div role="status" className="sr-only">
      {settledText}
    </div>
  );
}

type StatusTranslator = ReturnType<typeof useTranslations<'table.status'>>;

function formatResultStatus(t: StatusTranslator, status: ResultStatus) {
  if (status.kind === 'none') return t('none');
  const { count, page, pages } = status;
  if (count === null) return pages === null ? t('page', { page: page ?? 1 }) : t('pageOf', { page: page ?? 1, pages });
  if (page === null) return t('rows', { count });
  return pages === null ? t('rowsPage', { count, page }) : t('rowsPageOf', { count, page, pages });
}

/** Paging in the panel foot, left out while every row fits on one page. */
function DataTableFoot<TData extends RowData>({ table }: { table: AnyTable<TData> }) {
  return (
    <table.Subscribe selector={() => table.getPageCount()}>
      {(pageCount) =>
        // A negative count is an unknown total: there may be more pages.
        pageCount > 1 || pageCount < 0 ? (
          <PanelFoot>
            <DataTablePagination table={table} />
          </PanelFoot>
        ) : null
      }
    </table.Subscribe>
  );
}

function DataTableActionBar<TData extends RowData>({ table, actionBar }: { table: AnyTable<TData>; actionBar: ReactNode }) {
  return (
    <table.Subscribe selector={() => getVisibleSelectedRows(table).length > 0}>
      {(hasVisibleSelectedRows) => (hasVisibleSelectedRows ? actionBar : null)}
    </table.Subscribe>
  );
}

interface DataTableRowProps<TData extends RowData> {
  row: Row<DataTableFeatures, TData>;
  /**
   * Not read: a row object outlives a change of column definitions, so this is what makes a memoised
   * row draw again when its cells close over new state (a pending action, an error on the row).
   */
  columns: readonly unknown[];
  clickable: boolean;
  openRow: (row: TData) => void;
  highlighted: boolean;
}

const DataTableRow = memo(DataTableRowImpl) as typeof DataTableRowImpl;

function DataTableRowImpl<TData extends RowData>({ row, clickable, openRow, highlighted }: DataTableRowProps<TData>) {
  function onClick(event: MouseEvent<HTMLTableRowElement>) {
    if (isOnControl(event)) return;
    openRow(row.original);
  }

  return (
    <Subscribe
      source={row.table.store}
      selector={(state) => ({
        columnOrder: state.columnOrder,
        columnPinning: state.columnPinning,
        columnVisibility: state.columnVisibility,
        isSelected: state.rowSelection[row.id] === true,
      })}
    >
      {({ isSelected }) => {
        const cells = row.getVisibleCells();
        const rowHeaderId = (cells.find((cell) => cell.column.accessorFn) ?? cells[0])?.id;

        return (
          <TableRow
            data-state={isSelected ? 'selected' : undefined}
            data-highlighted={highlighted || undefined}
            aria-current={highlighted ? 'true' : undefined}
            onClick={clickable ? onClick : undefined}
            className={cn(
              'group/row border-subtle hover:bg-muted/40 data-[state=selected]:bg-muted/50',
              HIGHLIGHTED_ROW,
              // The row's open button is visually hidden, so the row shows its focus.
              clickable && 'has-[[data-slot=row-open]:focus-visible]:focus-mark cursor-pointer',
            )}
          >
            {cells.map((cell) => (
              <DataTableCell
                key={cell.id}
                cell={cell}
                pinned={cell.column.getIsPinned()}
                isRowHeader={cell.id === rowHeaderId}
                openRow={clickable && cell.id === rowHeaderId ? openRow : undefined}
              />
            ))}
          </TableRow>
        );
      }}
    </Subscribe>
  );
}

interface DataTableCellProps<TData extends RowData> {
  cell: Cell<DataTableFeatures, TData>;
  pinned: ColumnPinningPosition;
  isRowHeader: boolean;
  /** Set on the row header of a row that opens: it then holds the row's open button, named by the cell. */
  openRow?: (row: TData) => void;
}

const DataTableCell = memo(DataTableCellImpl) as typeof DataTableCellImpl;

function DataTableCellImpl<TData extends RowData>({ cell, pinned, isRowHeader, openRow }: DataTableCellProps<TData>) {
  const labelId = useId();
  if (isRowHeader) {
    return (
      <th
        data-slot="table-cell"
        scope="row"
        className={cn('text-start align-middle font-normal whitespace-nowrap', CELL_CLASS_NAME, getPinnedClassName(pinned))}
        style={getColumnPinningStyle(cell.column, pinned)}
      >
        {openRow ? (
          <>
            {/* Keyboard and screen readers open the row here, by its name; a click anywhere on the row does the same. */}
            <button type="button" data-slot="row-open" aria-labelledby={labelId} className="sr-only" onClick={() => openRow(cell.row.original)} />
            <span id={labelId} className="contents">
              <FlexRender cell={cell} />
            </span>
          </>
        ) : (
          <FlexRender cell={cell} />
        )}
      </th>
    );
  }

  return (
    <TableCell className={cn(CELL_CLASS_NAME, getPinnedClassName(pinned))} style={getColumnPinningStyle(cell.column, pinned)}>
      <FlexRender cell={cell} />
    </TableCell>
  );
}

function selectLayoutState(state: TableState<DataTableFeatures>) {
  return {
    columnOrder: state.columnOrder,
    columnPinning: state.columnPinning,
    columnSizing: state.columnSizing,
    columnVisibility: state.columnVisibility,
  };
}

function selectHeaderState(state: TableState<DataTableFeatures>) {
  return {
    columnOrder: state.columnOrder,
    columnPinning: state.columnPinning,
    columnVisibility: state.columnVisibility,
  };
}
