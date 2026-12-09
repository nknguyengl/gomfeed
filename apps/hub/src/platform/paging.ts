import type { Sort } from '@gomfeed/contracts';
import { asc, desc, sql, type AnyColumn, type SQL } from 'drizzle-orm';
import type { Tx } from './db/with-tenant.ts';

/** Longest a statement of a list request may run before Postgres cancels it (and the request fails). */
export const LIST_STATEMENT_TIMEOUT_MS = 5000;

/** The paging part of a parsed list query (`pageQuery` of the contracts). */
export interface PageRequest<F extends string> {
  page: number;
  perPage: number;
  sort: Sort<F>;
}

/** Allow-list of a list's sort fields to the column or expression each one orders by. */
export type SortColumns<F extends string> = Record<F, AnyColumn | SQL>;

export interface PageSlice {
  orderBy: SQL[];
  limit: number;
  offset: number;
}

/**
 * Count of all rows matching the query, read next to each row of the page in the same statement.
 * Select it as `total` in the rows query of `readPage`.
 */
export const totalOver = (): SQL<number> => sql<number>`(count(*) over ())::int`;

/** The sort column in its direction, then `id` in the same direction, so equal values keep one order across pages. */
export function orderOf<F extends string>(sort: Sort<F>, columns: SortColumns<F>, id: AnyColumn): SQL[] {
  const dir = sort.dir === 'asc' ? asc : desc;
  return [dir(columns[sort.field]), dir(id)];
}

export function sliceOf<F extends string>(query: PageRequest<F>, columns: SortColumns<F>, id: AnyColumn): PageSlice {
  return { orderBy: orderOf(query.sort, columns, id), limit: query.perPage, offset: (query.page - 1) * query.perPage };
}

/** `\`, `%` and `_` taken literally by LIKE / ILIKE (backslash is Postgres' default escape character). */
export const escapeLike = (text: string): string => text.replace(/[\\%_]/g, '\\$&');

/** `column` contains `text`, case-insensitive; wildcards in `text` match only themselves. */
export function containsInsensitive(column: AnyColumn | SQL, text: string): SQL {
  return sql`${column} ilike ${`%${escapeLike(text)}%`}`;
}

/** Bounds every later statement of the transaction (`set_config(..., true)` dies with it). */
export async function boundListStatements(tx: Tx): Promise<void> {
  await tx.execute(sql`select set_config('statement_timeout', ${`${LIST_STATEMENT_TIMEOUT_MS}ms`}, true)`);
}

export interface PageSpec<F extends string, Row extends { total: number }> {
  /** The list's filters; handed unchanged to both `rows` and `count`. */
  where: SQL | undefined;
  sort: SortColumns<F>;
  /** Unique column breaking ties of the sort column. */
  id: AnyColumn;
  /** The page's rows, each with `total: totalOver()`, filtered by `where` and ordered, limited and offset by `page`. */
  rows: (where: SQL | undefined, page: PageSlice) => Promise<Row[]>;
  /** How many rows match `where`: asked only for a page past the last, which carries no `total`. */
  count: (where: SQL | undefined) => Promise<number>;
}

/**
 * One page of a list and the count of all its rows, in one statement when the page has rows. Runs
 * in the caller's (tenant) transaction under `LIST_STATEMENT_TIMEOUT_MS`.
 */
export async function readPage<F extends string, Row extends { total: number }>(
  tx: Tx,
  query: PageRequest<F>,
  spec: PageSpec<F, Row>,
): Promise<{ rows: Row[]; total: number }> {
  await boundListStatements(tx);
  const rows = await spec.rows(spec.where, sliceOf(query, spec.sort, spec.id));
  const first = rows[0];
  if (first) return { rows, total: first.total };
  return { rows, total: query.page > 1 ? await spec.count(spec.where) : 0 };
}

/** The paging part of a parsed bounded-list query (`listQuery` or `pageQuery` of the contracts). */
export interface ListRequest<F extends string> {
  page?: number | undefined;
  perPage: number;
  sort?: Sort<F> | undefined;
}

/** What a row sorts by: numbers (timestamps as epoch ms) or text; null sorts last in either direction. */
export type SortValue = string | number | null;

/** Per allowed sort field, the row's value; `id` breaks ties, in the sort's direction. */
export type InMemorySort<T, F extends string> = Record<F | 'id', (row: T) => SortValue>;

/** A row filter; `undefined` (a filter the query left out) keeps every row. */
export type RowFilter<T> = ((row: T) => boolean) | undefined;

export interface InMemoryPage<T> {
  items: T[];
  total: number;
  page: number;
  perPage: number;
}

const collator = new Intl.Collator('vi', { sensitivity: 'base', numeric: true });

function compareValues(a: SortValue, b: SortValue): number {
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  return collator.compare(String(a), String(b));
}

/** Epoch ms of an ISO timestamp, null kept, for an `InMemorySort` value. */
export const timeOf = (iso: string | null): number | null => (iso === null ? null : Date.parse(iso));

/**
 * Filters, sorts and slices a list assembled in memory (rows built from several queries). With
 * `page`: one page plus `total`, the count after the filters. Without: every row that passes the
 * filters and no paging keys. Without `sort` the rows keep the order they came in.
 */
export function pageInMemory<T, F extends string>(
  rows: readonly T[],
  query: ListRequest<F> & { page: number },
  sortMap: InMemorySort<T, F>,
  predicates: readonly RowFilter<T>[],
): InMemoryPage<T>;
export function pageInMemory<T, F extends string>(
  rows: readonly T[],
  query: ListRequest<F>,
  sortMap: InMemorySort<T, F>,
  predicates: readonly RowFilter<T>[],
): { items: T[] } | InMemoryPage<T>;
export function pageInMemory<T, F extends string>(
  rows: readonly T[],
  query: ListRequest<F>,
  sortMap: InMemorySort<T, F>,
  predicates: readonly RowFilter<T>[],
): { items: T[] } | InMemoryPage<T> {
  const filters = predicates.filter((p): p is (row: T) => boolean => p !== undefined);
  const kept = rows.filter((row) => filters.every((keep) => keep(row)));
  const { sort } = query;
  if (sort) {
    const value = sortMap[sort.field];
    const sign = sort.dir === 'asc' ? 1 : -1;
    kept.sort((left, right) => {
      const a = value(left);
      const b = value(right);
      if (a === null || b === null) {
        if (a !== b) return a === null ? 1 : -1;
      } else {
        const byField = compareValues(a, b);
        if (byField !== 0) return sign * byField;
      }
      return sign * compareValues(sortMap.id(left), sortMap.id(right));
    });
  }
  if (query.page === undefined) return { items: kept };
  const start = (query.page - 1) * query.perPage;
  return { items: kept.slice(start, start + query.perPage), total: kept.length, page: query.page, perPage: query.perPage };
}
