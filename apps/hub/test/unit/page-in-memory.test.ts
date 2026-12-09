import { describe, expect, it } from 'vitest';
import { pageInMemory, timeOf, type InMemorySort } from '../../src/platform/paging.ts';
import { foldText, matchesText } from '../../src/platform/text-match.ts';

interface Row {
  id: string;
  name: string;
  seenAt: string | null;
  count: number;
}

const rows: Row[] = [
  { id: 'c', name: 'Nguồn Đất', seenAt: '2026-12-01T00:00:00.000Z', count: 2 },
  { id: 'a', name: 'bán hàng', seenAt: null, count: 10 },
  { id: 'd', name: 'Zalo', seenAt: '2026-12-03T00:00:00.000Z', count: 2 },
  { id: 'b', name: 'an', seenAt: '2026-12-02T00:00:00.000Z', count: 1 },
];
const sorts: InMemorySort<Row, 'name' | 'seenAt' | 'count'> = {
  id: (r) => r.id,
  name: (r) => r.name,
  seenAt: (r) => timeOf(r.seenAt),
  count: (r) => r.count,
};
const ids = (items: Row[]) => items.map((r) => r.id);

describe('paging a list held in memory', () => {
  it('without page answers every row that passes, in the order given, and no paging keys', () => {
    expect(pageInMemory(rows, { perPage: 2 }, sorts, [])).toEqual({ items: rows });
    expect(pageInMemory(rows, { perPage: 2 }, sorts, [(r) => r.count === 2, undefined])).toEqual({ items: [rows[0], rows[2]] });
  });

  it('with page answers one slice and the count after the filters', () => {
    const page = pageInMemory(rows, { page: 2, perPage: 2, sort: { field: 'name', dir: 'asc' } }, sorts, []);
    expect(page).toEqual({ items: [rows[0], rows[2]], total: 4, page: 2, perPage: 2 });
    expect(pageInMemory(rows, { page: 1, perPage: 50 }, sorts, [(r) => r.count > 1])).toMatchObject({ total: 3, page: 1, perPage: 50 });
    expect(pageInMemory(rows, { page: 9, perPage: 2 }, sorts, [])).toEqual({ items: [], total: 4, page: 9, perPage: 2 });
  });

  it('sorts text with Vietnamese collation, ignoring case and marks', () => {
    expect(ids(pageInMemory(rows, { perPage: 50, sort: { field: 'name', dir: 'asc' } }, sorts, []).items)).toEqual(['b', 'a', 'c', 'd']);
    expect(ids(pageInMemory(rows, { perPage: 50, sort: { field: 'name', dir: 'desc' } }, sorts, []).items)).toEqual(['d', 'c', 'a', 'b']);
  });

  it('breaks ties by id in the sort direction', () => {
    expect(ids(pageInMemory(rows, { perPage: 50, sort: { field: 'count', dir: 'asc' } }, sorts, []).items)).toEqual(['b', 'c', 'd', 'a']);
    expect(ids(pageInMemory(rows, { perPage: 50, sort: { field: 'count', dir: 'desc' } }, sorts, []).items)).toEqual(['a', 'd', 'c', 'b']);
  });

  it('puts null values last in either direction', () => {
    expect(ids(pageInMemory(rows, { perPage: 50, sort: { field: 'seenAt', dir: 'asc' } }, sorts, []).items)).toEqual(['c', 'b', 'd', 'a']);
    expect(ids(pageInMemory(rows, { perPage: 50, sort: { field: 'seenAt', dir: 'desc' } }, sorts, []).items)).toEqual(['d', 'b', 'c', 'a']);
  });

  it('does not reorder the rows it was given', () => {
    const before = [...rows];
    pageInMemory(rows, { page: 1, perPage: 2, sort: { field: 'name', dir: 'asc' } }, sorts, []);
    expect(rows).toEqual(before);
  });
});

describe('text filter', () => {
  it('folds case and Vietnamese diacritics, đ included', () => {
    expect(foldText('Nguồn ĐẤT')).toBe('nguon dat');
  });

  it('needs every word somewhere in the fields', () => {
    expect(matchesText(['Nguồn Đất', null], 'nguon')).toBe(true);
    expect(matchesText(['Nguồn Đất', 'facebook'], 'dat face')).toBe(true);
    expect(matchesText(['Nguồn Đất'], 'nguon zalo')).toBe(false);
    expect(matchesText([undefined], '  ')).toBe(true);
  });
});
