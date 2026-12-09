import type { ColumnDef } from '@tanstack/react-table';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { UrlUpdateEvent } from 'nuqs/adapters/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { getDataTableSelectColumn } from '@/components/data-table/data-table-select-column';
import { useDataTable } from '@/hooks/use-data-table';
import { createDataTableConfig } from '@/lib/data-table-config';
import type { DataTableFeatures } from '@/lib/data-table-features';
import { stubViewportWidth } from '@/test/match-media';
import { renderWithApp } from '@/test/render';

import enMessages from '../../../../messages/en.json';
import viMessages from '../../../../messages/vi.json';

import { AppDataTable, type AppDataTableProps, type MobileCardContext } from './app-data-table';

interface Person {
  id: string;
  name: string;
}

const PEOPLE: Person[] = [
  { id: 'p1', name: 'Lan' },
  { id: 'p2', name: 'Minh' },
  { id: 'p3', name: 'Hoa' },
];

const CONFIG = createDataTableConfig({ id: 'people', columns: { name: {} } });

const NAME_COLUMN: ColumnDef<DataTableFeatures, Person> = { id: 'name', accessorKey: 'name', header: 'Tên' };
const SELECT_COLUMNS: ColumnDef<DataTableFeatures, Person>[] = [getDataTableSelectColumn<Person>({ rowLabel: (row) => row.name }), NAME_COLUMN];
const PLAIN_COLUMNS: ColumnDef<DataTableFeatures, Person>[] = [NAME_COLUMN];

type HarnessProps = Omit<AppDataTableProps<Person>, 'table' | 'label'> & {
  rows?: Person[];
  pageCount?: number;
  selectable?: boolean;
};

function Harness({ rows = PEOPLE, pageCount = 1, selectable = false, ...props }: HarnessProps) {
  const { table } = useDataTable({
    mode: 'server',
    data: rows,
    columns: selectable ? SELECT_COLUMNS : PLAIN_COLUMNS,
    pageCount,
    rowCount: rows.length,
    config: CONFIG,
    getRowId: (row) => row.id,
  });
  return <AppDataTable table={table} label="Khách" {...props} />;
}

function rowOf(name: string) {
  const row = screen.getByText(name).closest('tr');
  if (!row) throw new Error(`no row for ${name}`);
  return row;
}

describe('AppDataTable', () => {
  it('opens a row on click with the row data', async () => {
    const onRowClick = vi.fn<(row: Person) => void>();
    renderWithApp(<Harness onRowClick={onRowClick} />);

    await userEvent.click(screen.getByText('Minh'));
    expect(onRowClick).toHaveBeenCalledWith(PEOPLE[1]);
  });

  it('opens a row from the keyboard through a button named by the row', async () => {
    const onRowClick = vi.fn<(row: Person) => void>();
    renderWithApp(<Harness onRowClick={onRowClick} />);

    const open = screen.getByRole('button', { name: 'Hoa' });
    expect(rowOf('Hoa').contains(open)).toBe(true);
    open.focus();
    await userEvent.keyboard('{Enter}');
    expect(onRowClick).toHaveBeenLastCalledWith(PEOPLE[2]);
    await userEvent.keyboard(' ');
    expect(onRowClick).toHaveBeenCalledTimes(2);
  });

  it('adds no row button to a table whose rows do not open', () => {
    renderWithApp(<Harness />);
    expect(screen.queryByRole('button', { name: 'Hoa' })).toBeNull();
  });

  it('marks the open row with aria-current, apart from selection', async () => {
    renderWithApp(<Harness selectable selectedRowId="p1" actionBar={<div>Thao tác hàng loạt</div>} onRowClick={() => {}} />);

    const open = rowOf('Lan');
    expect(open.getAttribute('aria-current')).toBe('true');
    expect(open.hasAttribute('data-highlighted')).toBe(true);
    expect(open.getAttribute('data-state')).toBeNull();
    expect(rowOf('Minh').hasAttribute('aria-current')).toBe(false);
    expect(screen.getByRole<HTMLElement>('checkbox', { name: 'Chọn Lan' }).getAttribute('aria-checked')).toBe('false');
    expect(screen.queryByText('Thao tác hàng loạt')).toBeNull();

    // Escape clears checked rows only; the open row stays the screen's to close.
    screen.getByRole('button', { name: 'Lan' }).focus();
    await userEvent.keyboard('{Escape}');
    expect(rowOf('Lan').getAttribute('aria-current')).toBe('true');
  });

  it('checks rows in the select column without opening them, and shows the action bar', async () => {
    const onRowClick = vi.fn<(row: Person) => void>();
    renderWithApp(<Harness selectable pageCount={2} actionBar={<div>Thao tác hàng loạt</div>} onRowClick={onRowClick} />);

    await userEvent.click(screen.getByRole('checkbox', { name: 'Chọn Minh' }));
    expect(onRowClick).not.toHaveBeenCalled();
    expect(rowOf('Minh').getAttribute('data-state')).toBe('selected');
    expect(screen.getByText('Thao tác hàng loạt')).toBeTruthy();
    // The action bar owns the selection count; the footer keeps counting every row.
    expect(screen.queryByText(/Đã chọn/)).toBeNull();

    await userEvent.click(screen.getByRole('checkbox', { name: 'Chọn tất cả' }));
    expect(screen.getAllByRole('row').filter((row) => row.getAttribute('data-state') === 'selected')).toHaveLength(3);

    await userEvent.keyboard('{Escape}');
    expect(screen.queryByText('Thao tác hàng loạt')).toBeNull();
    expect(screen.getByText('3 dòng')).toBeTruthy();
  });

  it('clamps the page to the last one when the total shrinks', async () => {
    const onUrlUpdate = vi.fn<(event: UrlUpdateEvent) => void>();
    const { rerender } = renderWithApp(<Harness pageCount={3} />, { searchParams: '?people.page=3', onUrlUpdate });
    expect(screen.getByText('Trang 3/3')).toBeTruthy();

    rerender(<Harness pageCount={2} />);
    expect(screen.getByText('Trang 2/2')).toBeTruthy();
    await waitFor(() => expect(onUrlUpdate.mock.lastCall?.[0].searchParams.get('people.page')).toBe('2'));
  });

  it('leaves the paging out while every row fits on one page', () => {
    const { rerender } = renderWithApp(<Harness pageCount={1} />);
    expect(screen.queryByRole('button', { name: 'Đến trang sau' })).toBeNull();
    expect(screen.queryByText(/^Trang /)).toBeNull();

    rerender(<Harness pageCount={2} />);
    expect(screen.getByText('Trang 1/2')).toBeTruthy();
  });

  it('keeps the empty state within the visible width of a table scrolled sideways', () => {
    renderWithApp(<Harness rows={[]} empty="Chưa có ai" />);
    const message = screen.getByText('Chưa có ai');
    expect(message.className).toContain('sticky');
    expect(message.className).toContain('w-[100cqw]');
    expect(message.closest('[class*="@container/table"]')).toBeTruthy();
  });

  it('says so when there are no rows, and shows placeholders while loading', () => {
    const { rerender } = renderWithApp(<Harness rows={[]} />);
    expect(screen.getByText('Không có kết quả.')).toBeTruthy();

    rerender(<Harness loading />);
    expect(screen.getByText('Đang tải bảng…')).toBeTruthy();
    expect(screen.queryByText('Lan')).toBeNull();
    expect(screen.getByRole('table', { name: 'Khách' }).getAttribute('aria-busy')).toBe('true');
  });

  it('words the paging in English too', () => {
    renderWithApp(<Harness pageCount={2} />, { locale: 'en' });
    expect(screen.getByText('3 rows')).toBeTruthy();
    expect(screen.getByText('Page 1 of 2')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Go to next page' })).toBeTruthy();
  });
});

const cardOf = (person: Person, { open, highlighted }: MobileCardContext) => (
  <article aria-label={person.name} data-open={highlighted ? 'yes' : undefined}>
    <span>{person.name}</span>
    {open ? (
      <button type="button" onClick={open}>
        Xem {person.name}
      </button>
    ) : null}
  </article>
);

describe('AppDataTable on a narrow screen', () => {
  const realMatchMedia = window.matchMedia;
  afterEach(() => {
    window.matchMedia = realMatchMedia;
  });

  it('keeps the table when the screen gives no card', () => {
    stubViewportWidth(390);
    renderWithApp(<Harness />);
    expect(screen.getByRole('table', { name: 'Khách' })).toBeTruthy();
    expect(screen.getAllByRole('row')).toHaveLength(4);
  });

  it('keeps the table on a wide screen even with a card', () => {
    stubViewportWidth(1280);
    renderWithApp(<Harness renderMobileCard={cardOf} />);
    expect(screen.getByRole('table', { name: 'Khách' })).toBeTruthy();
    expect(screen.queryByRole('list', { name: 'Khách' })).toBeNull();
  });

  it('lists a card per row below the breakpoint, the paging kept', () => {
    stubViewportWidth(900);
    renderWithApp(<Harness pageCount={2} renderMobileCard={cardOf} />);
    expect(screen.queryByRole('table')).toBeNull();
    const list = screen.getByRole('list', { name: 'Khách' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(3);
    expect(within(list).getByRole('article', { name: 'Minh' })).toBeTruthy();
    expect(screen.getByText('Trang 1/2')).toBeTruthy();
  });

  it('opens a card from a tap or its own control, and marks the open one', async () => {
    stubViewportWidth(390);
    const onRowClick = vi.fn<(row: Person) => void>();
    renderWithApp(<Harness selectedRowId="p1" onRowClick={onRowClick} renderMobileCard={cardOf} />);

    const lan = screen.getByRole('article', { name: 'Lan' }).closest('li');
    expect(lan?.getAttribute('aria-current')).toBe('true');
    expect(screen.getByRole('article', { name: 'Lan' }).getAttribute('data-open')).toBe('yes');

    await userEvent.click(screen.getByText('Minh'));
    expect(onRowClick).toHaveBeenLastCalledWith(PEOPLE[1]);
    await userEvent.click(screen.getByRole('button', { name: 'Xem Hoa' }));
    expect(onRowClick).toHaveBeenLastCalledWith(PEOPLE[2]);
    // A control on the card opens once, not again through the card.
    expect(onRowClick).toHaveBeenCalledTimes(2);
  });

  it('says so when there are no cards, and marks the list busy while loading', () => {
    stubViewportWidth(390);
    const { rerender } = renderWithApp(<Harness rows={[]} empty="Chưa có ai" renderMobileCard={cardOf} />);
    expect(screen.getByText('Chưa có ai')).toBeTruthy();

    rerender(<Harness loading renderMobileCard={cardOf} />);
    expect(screen.getByRole('list', { name: 'Khách' }).getAttribute('aria-busy')).toBe('true');
    expect(screen.getByText('Đang tải bảng…')).toBeTruthy();
    expect(screen.queryByText('Lan')).toBeNull();
  });
});

// Every label the DiceUI parts read, so a missing word fails here rather than as a raw key on screen.
const TABLE_KEYS = [
  'empty',
  'loading',
  ...['none', 'page', 'pageOf', 'rows', 'rowsPage', 'rowsPageOf'].map((key) => `status.${key}`),
  ...['rowsPerPage', 'pageOf', 'total', 'first', 'previous', 'next', 'last'].map(
    (key) => `pagination.${key}`,
  ),
  ...['reset', 'resetFilters', 'true', 'false'].map((key) => `toolbar.${key}`),
  ...['sortAsc', 'sortDesc', 'hide'].map((key) => `column.${key}`),
  ...[
    'label', 'clear', 'clearNamed', 'clearAll', 'noResults', 'selected', 'placeholder', 'itemSelected',
    'itemNotSelected', 'from', 'to', 'slider',
  ].map((key) => `filter.${key}`),
  ...['all', 'row', 'rowNamed'].map((key) => `select.${key}`),
  ...[
    'contains', 'notContains', 'is', 'isNot', 'isEmpty', 'isNotEmpty', 'lessThan', 'lessThanOrEqual', 'greaterThan',
    'greaterThanOrEqual', 'between', 'before', 'after', 'onOrBefore', 'onOrAfter', 'hasAnyOf', 'hasNoneOf',
  ].map((key) => `operators.${key}`),
];

function lookup(catalog: unknown, path: string): unknown {
  return path
    .split('.')
    .reduce<unknown>(
      (node, key) => (typeof node === 'object' && node !== null ? (node as Record<string, unknown>)[key] : undefined),
      catalog,
    );
}

describe('table messages', () => {
  it.each([
    ['vi', viMessages],
    ['en', enMessages],
  ])('have every data-table label in %s', (_locale, catalog) => {
    const missing = TABLE_KEYS.filter((key) => {
      const value = lookup(catalog, `table.${key}`);
      return typeof value !== 'string' || value.trim() === '';
    });
    expect(missing).toEqual([]);
  });
});
