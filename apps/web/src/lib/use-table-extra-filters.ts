'use client';

import { parseAsInteger, type ParserMap, useQueryStates, type Values } from 'nuqs';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { type HubExtraValues, type HubTable, type HubTableConfig, type ParsedTableQuery, toHubPageQuery } from '@/lib/data-table-hub-query';
import { getColumnFilters } from '@/lib/data-table-parsers';

// A server table's URL state has two owners. The data-table hook owns the page, page size, sort and
// the column filters; the screen owns the keys that are not columns (search text, presets, a source
// chip). `useDataTableQuery` reads the hook's half with the hook's own parsers, so the screen can build
// its hub query before the hook has the page count it needs. `useTableExtraFilters` is the one way a
// screen writes its half: every write also clears the table's page, so a new filter starts on page 1.

/** How long typing waits before the URL, and so the hub query, takes the text. */
export const SEARCH_DEBOUNCE_MS = 300;

/** The page, page size, sort and column filters of a table as its URL holds them right now. */
export function useDataTableQuery(config: HubTableConfig): ParsedTableQuery {
  const options = { urlKeys: config.urlKeys };
  const [{ page, perPage, sort }] = useQueryStates(config.stateParsers, options);
  const [filterValues] = useQueryStates(config.filterParsers, options);
  return useMemo(
    () => ({ page, perPage, sorting: sort, filters: getColumnFilters(Object.keys(config.filterVariants), filterValues) }),
    [page, perPage, sort, filterValues, config.filterVariants],
  );
}

export interface ExtraFilterWrite {
  /** Hold the write until typing pauses; the returned values show the text at once meanwhile. */
  debounce?: boolean;
}

/** One table's page key, under the screen's own name so it cannot clash with a parser of the screen. */
const PAGE = '__tablePage';

/**
 * The screen-owned filters of the table whose page lives at `pageKey` (`page`, or `jobs.page` for a
 * table with an id). `values` is what the controls show, a pending debounced write included;
 * `applied` is what the URL holds, the one to build the hub query from.
 */
export function useTableExtraFilters<P extends ParserMap>(parsers: P, pageKey: string) {
  const all = useMemo(() => ({ ...parsers, [PAGE]: parseAsInteger }), [parsers]);
  const [url, setUrl] = useQueryStates(all, { urlKeys: { [PAGE]: pageKey } as Partial<Record<keyof typeof all, string>> });
  const [draft, setDraft] = useState<Partial<Values<P>> | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => () => clearTimeout(timer.current), []);

  const applied = useMemo(() => {
    const { [PAGE]: _page, ...rest } = url;
    return rest as Values<P>;
  }, [url]);

  // The debounced patch still waiting for its write, so a write that comes first carries it along.
  const pending = useRef<Partial<Values<P>> | null>(null);

  const set = useCallback(
    (patch: Partial<Values<P>>, { debounce = false }: ExtraFilterWrite = {}) => {
      clearTimeout(timer.current);
      const merged = { ...pending.current, ...patch };
      const write = () => {
        pending.current = null;
        setDraft(null);
        void setUrl({ ...merged, [PAGE]: null } as Parameters<typeof setUrl>[0]);
      };
      if (!debounce) return write();
      pending.current = merged;
      setDraft((current) => ({ ...current, ...patch }));
      timer.current = setTimeout(write, SEARCH_DEBOUNCE_MS);
    },
    [setUrl],
  );

  const values = useMemo(() => (draft ? { ...applied, ...draft } : applied), [applied, draft]);
  return { values, applied, set };
}

/**
 * A server table's hub query, built from its URL the way `hubQueryFromUrl` builds it on the server,
 * with the screen's own filters to show and write.
 */
export function useHubTableQuery<T extends HubTable>(table: T) {
  const parsed = useDataTableQuery(table.config);
  const extras = useTableExtraFilters(table.extras as T['extras'], table.config.urlKeys.page ?? 'page');
  const query = useMemo(() => toHubPageQuery(parsed, extras.applied as HubExtraValues, table.map), [parsed, extras.applied, table.map]);
  return { query, extras };
}
