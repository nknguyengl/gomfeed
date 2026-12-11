import type { ErrorCode } from '@gomfeed/contracts';
import { parseBing, parseDuckDuckGo, parseSerper, type SearchPage } from '../domain/group-search-parse.ts';

/** How long one search request may take. */
export const SEARCH_TIMEOUT_MS = 8_000;

/**
 * A fixed, generic browser User-Agent: the requests carry no cookie, no hub, workspace or operator
 * detail, only the query.
 */
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

/**
 * Why an engine gave no answer: `RATE_LIMITED` a challenge or a refusal (the engine is stopped for
 * a day), `NOT_FOUND` results that are not Facebook pages, `UNREACHABLE` no answer at all,
 * `UPSTREAM_BROKEN` an error or a page that cannot be read. All but the first: try the next engine.
 */
export type SearchFailureCode = Extract<ErrorCode, 'RATE_LIMITED' | 'NOT_FOUND' | 'UNREACHABLE' | 'UPSTREAM_BROKEN'>;

/** What an engine answered for one query. */
export type SearchAnswer = { ok: true; keys: string[] } | { ok: false; code: SearchFailureCode; message: string };

/** A free web search that lists the Facebook groups a query finds. */
export interface GroupSearchEngine {
  /** Stored in `group_searches.engine` and logs; never shown to a workspace. */
  readonly name: string;
  search(query: string): Promise<SearchAnswer>;
}

export type FetchFn = (input: string, init: RequestInit) => Promise<Response>;

/** The query as sent: restricted to Facebook group pages. */
export const siteQuery = (query: string): string => `site:facebook.com/groups ${query}`;

/** HTTP statuses that mean the engine refuses this host for now. */
const BLOCK_STATUSES = new Set([202, 403, 429]);

async function ask(
  fetchFn: FetchFn,
  url: string,
  init: RequestInit,
  parse: (body: string) => SearchPage,
  blockStatuses: ReadonlySet<number> = BLOCK_STATUSES,
): Promise<SearchAnswer> {
  let response: Response;
  try {
    response = await fetchFn(url, {
      ...init,
      redirect: 'follow',
      signal: AbortSignal.timeout(SEARCH_TIMEOUT_MS),
      headers: { 'user-agent': USER_AGENT, 'accept-language': 'vi-VN,vi;q=0.9', accept: 'text/html', ...init.headers },
    });
  } catch (err) {
    return { ok: false, code: 'UNREACHABLE', message: err instanceof Error ? err.message : String(err) };
  }
  if (blockStatuses.has(response.status)) {
    await response.body?.cancel();
    return { ok: false, code: 'RATE_LIMITED', message: `HTTP ${response.status}` };
  }
  if (!response.ok) {
    await response.body?.cancel();
    return { ok: false, code: 'UPSTREAM_BROKEN', message: `HTTP ${response.status}` };
  }
  let page: SearchPage;
  try {
    page = parse(await response.text());
  } catch (err) {
    return { ok: false, code: 'UPSTREAM_BROKEN', message: err instanceof Error ? err.message : String(err) };
  }
  if (page.kind === 'blocked') return { ok: false, code: 'RATE_LIMITED', message: 'challenge page' };
  if (page.kind === 'off_target') return { ok: false, code: 'NOT_FOUND', message: 'no result on facebook.com' };
  return { ok: true, keys: page.keys };
}

/** DuckDuckGo's HTML endpoint (a form post, as its own page sends it). */
export function duckDuckGoEngine(fetchFn: FetchFn = fetch): GroupSearchEngine {
  return {
    name: 'duckduckgo',
    search: (query) =>
      ask(
        fetchFn,
        'https://html.duckduckgo.com/html/',
        {
          method: 'POST',
          body: new URLSearchParams({ q: siteQuery(query), kl: 'vn-vi' }).toString(),
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
        },
        parseDuckDuckGo,
      ),
  };
}

/** Bing's results page, Vietnamese market. */
export function bingEngine(fetchFn: FetchFn = fetch): GroupSearchEngine {
  return {
    name: 'bing',
    search: (query) =>
      ask(
        fetchFn,
        `https://www.bing.com/search?${new URLSearchParams({ q: siteQuery(query), cc: 'VN', setlang: 'vi' }).toString()}`,
        { method: 'GET' },
        parseBing,
      ),
  };
}

/** Serper's answers that mean the key is wrong, out of credit or over its rate: stop it for a while. */
const SERPER_BLOCK_STATUSES = new Set([401, 402, 403, 429]);

/** Google's results through Serper (paid, one credit a query), Vietnamese market. */
export function serperEngine(apiKey: string, fetchFn: FetchFn = fetch): GroupSearchEngine {
  return {
    name: 'serper',
    search: (query) =>
      ask(
        fetchFn,
        'https://google.serper.dev/search',
        {
          method: 'POST',
          body: JSON.stringify({ q: siteQuery(query), gl: 'vn', hl: 'vi' }),
          headers: { 'content-type': 'application/json', accept: 'application/json', 'x-api-key': apiKey },
        },
        parseSerper,
        SERPER_BLOCK_STATUSES,
      ),
  };
}
