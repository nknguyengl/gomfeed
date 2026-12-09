import { z } from 'zod';

/** Rows per page a table asks for when it names none, and the most it may ask for. */
export const PER_PAGE_DEFAULT = 50;
export const PER_PAGE_MAX = 100;

/** Values one comma-separated filter may carry (`state=posted,failed`). */
export const FILTER_VALUES_MAX = 20;

export const SortDir = z.enum(['asc', 'desc']);
export type SortDir = z.infer<typeof SortDir>;

export interface Sort<F extends string> {
  field: F;
  dir: SortDir;
}

/** 1-based page number. */
export const PageNumber = z.coerce.number().int().min(1);
export const PerPage = z.coerce.number().int().min(1).max(PER_PAGE_MAX);

/**
 * `sort=<field>.<asc|desc>`, one level, parsed to `{ field, dir }`; `field` must be one of
 * `fields` (an allow-list per endpoint), anything else is refused.
 */
export function sortOf<const F extends readonly [string, ...string[]]>(fields: F) {
  return z
    .string()
    .max(64)
    .regex(/^[A-Za-z]+\.(asc|desc)$/, 'expected <field>.<asc|desc>')
    .transform((raw) => {
      const dot = raw.lastIndexOf('.');
      return { field: raw.slice(0, dot), dir: raw.slice(dot + 1) };
    })
    .pipe(z.strictObject({ field: z.enum(fields), dir: SortDir }));
}

/** `sortOf(fields)`, `fallback` when the query names no sort. */
export function sortParam<const F extends readonly [string, ...string[]]>(fields: F, fallback: Sort<F[number]>) {
  return sortOf(fields).default(fallback);
}

/**
 * The paging part of a list query: `page` (from 1, default 1), `perPage` (1 to 100, default 50)
 * and `sort` over the endpoint's allow-list. Extend it with the endpoint's filters.
 */
export function pageQuery<const F extends readonly [string, ...string[]]>(fields: F, defaultSort: Sort<F[number]>) {
  return z.strictObject({
    page: PageNumber.default(1),
    perPage: PerPage.default(PER_PAGE_DEFAULT),
    sort: sortParam(fields, defaultSort),
  });
}

/**
 * A filter taking several values as one comma-separated string (`channel=facebook,reddit`),
 * parsed to a de-duplicated array of `value`; empty, unknown or more than 20 values are refused.
 */
export function csvOf<T extends z.ZodType<string, string>>(value: T) {
  return z
    .string()
    .max(1000)
    .transform((raw) => [...new Set(raw.split(',').map((part) => part.trim()))])
    .pipe(z.array(value).min(1).max(FILTER_VALUES_MAX));
}

/**
 * Query of a list small enough to answer whole (sources, accounts, agents, LLM providers,
 * budgets). Without `page` the endpoint answers its list contract unchanged, every row that
 * passes the filters and no paging keys, so a reader that predates paging keeps parsing it. With
 * `page` it answers the list's `…Page` contract: the same fields plus `total`, `page` and
 * `perPage`. Without `sort` the rows keep the endpoint's usual order. `perPage` counts only with
 * `page`. Extend it with the endpoint's filters.
 */
export function listQuery<const F extends readonly [string, ...string[]]>(fields: F) {
  return z.strictObject({
    page: PageNumber.optional(),
    perPage: PerPage.default(PER_PAGE_DEFAULT),
    sort: sortOf(fields).optional(),
  });
}

/** Yes/no filter, `true` or `false` exactly. */
export const BooleanParam = z.enum(['true', 'false']).transform((value) => value === 'true');

/** Text filter of a list (`q`). */
export const SearchText = z.string().trim().max(200);

/** What every page answers next to its rows: the count after filters and the page it shows. */
export const PAGE_META = {
  /** Rows matching the filters across all pages. */
  total: z.number().int().min(0),
  page: z.number().int().min(1),
  perPage: z.number().int().min(1).max(PER_PAGE_MAX),
} as const;

/** `{ items, total, page, perPage }`; a page past the last answers `items: []` with the real `total`. */
export function pageOf<T extends z.ZodType>(item: T) {
  return z.strictObject({ items: z.array(item), ...PAGE_META });
}

/** A list contract answered one page at a time: its fields (rows and the ones beside them) plus `total`, `page`, `perPage`. */
export function withPage<S extends z.ZodRawShape>(list: z.ZodObject<S, z.core.$strict>) {
  return list.extend(PAGE_META);
}
