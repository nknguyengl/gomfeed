import { FILTER_VALUES_MAX, localDay, PER_PAGE_DEFAULT, PER_PAGE_MAX, type Sort } from '@gomfeed/contracts';
import { createLoader, type LoaderInput, type ParserMap } from 'nuqs/server';

import { TIME_ZONE } from '@/i18n/config';
import type { DataTableConfig } from '@/lib/data-table-config';
import type { ColumnFilterItem, DataTableQuery } from '@/lib/data-table-types';

// One table's URL state (page, rows per page, sort, column filters, and the screen's own keys) turned
// into the query its hub list endpoint accepts. The hub refuses anything outside its contract with a
// 400, so whatever the URL holds, only values the endpoint knows are sent. The server prefetch and
// the screen both build their query key from this result, so the two always meet on one key.

/** The part of a parsed table URL the hub query is built from. */
export type ParsedTableQuery = Pick<DataTableQuery, 'page' | 'perPage' | 'sorting' | 'filters'>;

/**
 * The query sent to a hub list: always a page and a page size, a sort unless the endpoint keeps its
 * own order, then the filters that are set.
 */
export type HubPageQuery = Readonly<{ page: number; perPage: number; sort?: string } & Record<string, string | number>>;

/** The values a filter accepts: an allow-list, or a check for open sets such as audit verbs. */
export type HubValueCheck = readonly string[] | ((value: string) => boolean);

/**
 * How one column filter reaches the hub:
 * - `csv`: any of several values, sent comma-separated (`state=failed,unknown`);
 * - `one`: a single value (an id);
 * - `dateRange`: calendar days in the app's time zone, sent as `[from, to)` instants.
 * `param` is the hub's name for it when it differs from the column id.
 */
export type HubFilterSpec =
  | { kind: 'csv'; values: HubValueCheck; param?: string }
  | { kind: 'one'; values: HubValueCheck; param?: string }
  | { kind: 'dateRange'; from: string; to: string };

/**
 * A screen-owned URL key (search text, a preset) sent as one value when it passes `values`;
 * `encode` turns the URL's word into the hub's (`on` into `true`) when the two differ.
 */
export interface HubExtraSpec {
  values: HubValueCheck;
  param?: string;
  encode?: (value: string) => string;
}

/** How a table's URL state maps onto one hub list endpoint. */
export interface HubQueryMap<F extends string = string> {
  sortFields: readonly F[];
  /** Sent when the URL names no known sort; without one the endpoint keeps its usual order. */
  defaultSort?: Sort<F>;
  filters?: Readonly<Record<string, HubFilterSpec>>;
  extras?: Readonly<Record<string, HubExtraSpec>>;
}

/** What a server table reads of its `createDataTableConfig` result. */
export type HubTableConfig = Pick<DataTableConfig, 'urlKeys' | 'stateParsers' | 'filterParsers' | 'filterVariants'> & {
  parse(search: LoaderInput): ParsedTableQuery;
};

/**
 * One server table: the hook's config, the parsers of the screen's own keys (each reading a string
 * or null), and how both map onto the hub endpoint.
 */
export interface HubTable {
  config: HubTableConfig;
  extras: ParserMap;
  map: HubQueryMap;
}

/** The screen-owned keys as the URL parsers read them; empty and absent ones are left out. */
export type HubExtraValues = Readonly<Record<string, string | null | undefined>>;

const CALENDAR_DAY = /^\d{4}-\d{2}-\d{2}$/;

const accepts = (check: HubValueCheck, value: string) => (typeof check === 'function' ? check(value) : check.includes(value));

const valuesOf = (filter: ColumnFilterItem) => (Array.isArray(filter.value) ? filter.value : [filter.value]);

/** The `[start, end)` of a `YYYY-MM-DD` day in the app's time zone, or null for anything else. */
function dayBounds(day: string): { start: Date; end: Date } | null {
  if (!CALENDAR_DAY.test(day)) return null;
  // Noon UTC falls on the same calendar day in the app's zone (UTC+7), and rejects 2026-02-31.
  const noon = new Date(`${day}T12:00:00Z`);
  if (Number.isNaN(noon.getTime()) || noon.toISOString().slice(0, 10) !== day) return null;
  return localDay(TIME_ZONE, noon);
}

/** Values of a several-values filter: known ones only, without repeats, in a stable order. */
function csvValues(filter: ColumnFilterItem, check: HubValueCheck): string | null {
  if (filter.operator !== 'inArray' && filter.operator !== 'eq') return null;
  const values = [...new Set(valuesOf(filter).map((value) => value.trim()))].filter((value) => value !== '' && accepts(check, value));
  return values.length ? values.sort().slice(0, FILTER_VALUES_MAX).join(',') : null;
}

function oneValue(filter: ColumnFilterItem, check: HubValueCheck): string | null {
  const values = valuesOf(filter).filter((value) => value !== '');
  if ((filter.operator !== 'eq' && filter.operator !== 'inArray') || values.length !== 1) return null;
  const value = (values[0] ?? '').trim();
  return accepts(check, value) ? value : null;
}

/** `from`/`to` of a day filter: one day, a range of days, or one open side. */
function dateRange(filter: ColumnFilterItem): { from?: string; to?: string } {
  const [first = '', second = ''] = valuesOf(filter);
  const start = dayBounds(first);
  switch (filter.operator) {
    case 'eq':
      return start ? { from: start.start.toISOString(), to: start.end.toISOString() } : {};
    case 'gte':
      return start ? { from: start.start.toISOString() } : {};
    case 'lte':
      return start ? { to: start.end.toISOString() } : {};
    case 'isBetween': {
      const end = dayBounds(second);
      return { ...(start && { from: start.start.toISOString() }), ...(end && { to: end.end.toISOString() }) };
    }
    default:
      return {};
  }
}

/**
 * The hub query for one table. A page below 1 reads as 1, a page size outside 1–100 as the default,
 * only the first sort counts (an unknown field reads as the default sort, or none), the join
 * operator is dropped, and a filter value or operator the endpoint does not take is left out.
 */
export function toHubPageQuery<F extends string>(parsed: ParsedTableQuery, extra: HubExtraValues, map: HubQueryMap<F>): HubPageQuery {
  const page = Number.isInteger(parsed.page) && parsed.page >= 1 ? parsed.page : 1;
  const perPage = Number.isInteger(parsed.perPage) && parsed.perPage >= 1 && parsed.perPage <= PER_PAGE_MAX ? parsed.perPage : PER_PAGE_DEFAULT;
  const first = parsed.sorting[0];
  const sort =
    first && (map.sortFields as readonly string[]).includes(first.id)
      ? `${first.id}.${first.desc ? 'desc' : 'asc'}`
      : map.defaultSort && `${map.defaultSort.field}.${map.defaultSort.dir}`;

  const query: Record<string, string | number> = { page, perPage };
  if (sort) query.sort = sort;
  for (const filter of parsed.filters) {
    const spec = map.filters?.[filter.id];
    if (!spec) continue;
    if (spec.kind === 'dateRange') {
      const { from, to } = dateRange(filter);
      if (from) query[spec.from] = from;
      if (to) query[spec.to] = to;
      continue;
    }
    const value = spec.kind === 'csv' ? csvValues(filter, spec.values) : oneValue(filter, spec.values);
    if (value !== null) query[spec.param ?? filter.id] = value;
  }
  for (const [key, spec] of Object.entries(map.extras ?? {})) {
    const value = extra[key]?.trim();
    if (value && accepts(spec.values, value)) query[spec.param ?? key] = spec.encode ? spec.encode(value) : value;
  }
  return query as HubPageQuery;
}

const PAGING_KEYS: ReadonlySet<string> = new Set(['page', 'perPage', 'sort']);

/** Whether the query narrows the list: a zero total then means nothing matched, not an empty list. */
export function hasHubFilters(query: HubPageQuery): boolean {
  return Object.keys(query).some((key) => !PAGING_KEYS.has(key));
}

/** A page's search params, awaited. */
export type UrlSearch = Record<string, string | string[] | undefined>;

/** The hub query for a table as a server page reads its URL: the key the screen will read too. */
export function hubQueryFromUrl(search: UrlSearch, table: HubTable): HubPageQuery {
  return toHubPageQuery(table.config.parse(search), createLoader(table.extras)(search) as HubExtraValues, table.map);
}
