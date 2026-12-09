import type { SiteReadProblem } from '@gomfeed/contracts';
import type { Logger } from '../../../platform/logger.ts';
import type { SiteReadResult } from '../app/site-reader.ts';
import { mergePages, pickSubpages, SITE_MIN_CHARS, textChars, type PageText } from '../domain/site-text.ts';

// Reads a website through Firecrawl's hosted REST API (`POST /v2/scrape`): the page is fetched and
// rendered on Firecrawl's machines, so the hub never connects to an address a member typed. The
// request carries the URL and the scrape options only, nothing about the member or workspace.

/** How long Firecrawl may spend on one page; the slowest page of the spike took 10 seconds. */
export const FIRECRAWL_PAGE_TIMEOUT_MS = 15_000;
/** Requests in flight at once across the hub: the concurrency of Firecrawl's free plan. */
export const FIRECRAWL_CONCURRENCY = 2;

export interface FirecrawlOptions {
  /** `HUB_FIRECRAWL_URL`, without a trailing slash. */
  baseUrl: string;
  /** Secret: sent to Firecrawl only, never logged. */
  apiKey: string;
  logger: Logger;
  /** Tests: a fake network. */
  fetch?: typeof fetch;
}

interface Scraped {
  markdown: string;
  links: string[];
  title?: string | undefined;
  description?: string | undefined;
  siteName?: string | undefined;
  credits: number;
}

type ScrapeOutcome = { ok: true; page: Scraped } | { ok: false; problem: SiteReadProblem; detail: string };

/** Requests that may wait for a slot; more are refused at once rather than queued for minutes. */
export const FIRECRAWL_MAX_WAITING = 6;
/** The longest wait for a slot before the read gives up. */
export const FIRECRAWL_WAIT_MS = 20_000;

class SlotBusyError extends Error {}

/**
 * At most `limit` calls of `fn` at once. A call waits for a slot only while fewer than
 * `maxWaiting` wait and for at most `waitMs`; otherwise it throws `SlotBusyError`. A freed slot is
 * handed to the next waiter directly, so a new caller cannot slip in ahead of it.
 */
function limiter(limit: number, maxWaiting: number, waitMs: number): <T>(fn: () => Promise<T>) => Promise<T> {
  let active = 0;
  const waiting: (() => void)[] = [];
  const release = () => {
    const next = waiting.shift();
    if (next) next();
    else active--;
  };
  return async (fn) => {
    if (active < limit) active++;
    else {
      if (waiting.length >= maxWaiting) throw new SlotBusyError('busy');
      await new Promise<void>((resolve, reject) => {
        const turn = () => {
          clearTimeout(timer);
          resolve();
        };
        const timer = setTimeout(() => {
          waiting.splice(waiting.indexOf(turn), 1);
          reject(new SlotBusyError('wait'));
        }, waitMs);
        waiting.push(turn);
      });
    }
    try {
      return await fn();
    } finally {
      release();
    }
  };
}

/** Firecrawl's metadata values are a string, or a list of them when a page repeats a tag. */
const first = (value: unknown): string | undefined => {
  const v = Array.isArray(value) ? value[0] : value;
  return typeof v === 'string' && v.trim() !== '' ? v.trim() : undefined;
};

/** Error statuses of Firecrawl itself (not of the page it read). */
function problemOfStatus(status: number): SiteReadProblem {
  if (status === 403 || status === 400) return 'URL_BLOCKED'; // "we do not support this site", or a URL it refuses
  if (status === 408) return 'UNREACHABLE'; // the page did not load in time
  return 'READER_UNAVAILABLE'; // 401 wrong key, 402 out of credit, 429 over the rate limit, 5xx
}

/** `success: false` codes: the site did not answer (DNS, TLS, connection), unless Firecrawl refuses it. */
const problemOfCode = (code: string): SiteReadProblem => (/UNSUPPORTED|BLOCKED|FORBIDDEN/i.test(code) ? 'URL_BLOCKED' : 'UNREACHABLE');

export function createFirecrawlReader(options: FirecrawlOptions): (url: string) => Promise<SiteReadResult> {
  const doFetch = options.fetch ?? fetch;
  const endpoint = `${options.baseUrl.replace(/\/+$/, '')}/v2/scrape`;
  const slot = limiter(FIRECRAWL_CONCURRENCY, FIRECRAWL_MAX_WAITING, FIRECRAWL_WAIT_MS);

  const scrape = (url: string): Promise<ScrapeOutcome> =>
    slot(async (): Promise<ScrapeOutcome> => {
      let res: Response;
      try {
        res = await doFetch(endpoint, {
          method: 'POST',
          headers: { authorization: `Bearer ${options.apiKey}`, 'content-type': 'application/json' },
          body: JSON.stringify({ url, formats: ['markdown', 'links'], onlyMainContent: true, timeout: FIRECRAWL_PAGE_TIMEOUT_MS }),
          signal: AbortSignal.timeout(FIRECRAWL_PAGE_TIMEOUT_MS + 10_000),
        });
      } catch (error) {
        const timedOut = error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
        return { ok: false, problem: timedOut ? 'UNREACHABLE' : 'READER_UNAVAILABLE', detail: timedOut ? 'timeout' : 'network' };
      }
      const body = (await res.json().catch(() => null)) as { success?: boolean; code?: unknown; data?: Record<string, unknown> } | null;
      if (!res.ok) return { ok: false, problem: problemOfStatus(res.status), detail: `http ${res.status}` };
      if (!body?.success || !body.data) {
        const code = typeof body?.code === 'string' ? body.code : 'unknown';
        return { ok: false, problem: problemOfCode(code), detail: code };
      }
      const data = body.data;
      const meta = (data.metadata ?? {}) as Record<string, unknown>;
      const status = typeof meta.statusCode === 'number' ? meta.statusCode : 200;
      if (status >= 400) return { ok: false, problem: 'UNREACHABLE', detail: `page ${status}` };
      const contentType = first(meta.contentType);
      if (contentType && !/html|xml/i.test(contentType)) return { ok: false, problem: 'NOT_HTML', detail: contentType.split(';')[0]! };
      return {
        ok: true,
        page: {
          markdown: typeof data.markdown === 'string' ? data.markdown : '',
          links: Array.isArray(data.links) ? data.links.filter((l): l is string => typeof l === 'string') : [],
          title: first(meta.title) ?? first(meta.ogTitle),
          description: first(meta.description) ?? first(meta.ogDescription),
          siteName: first(meta.ogSiteName),
          credits: typeof meta.creditsUsed === 'number' ? meta.creditsUsed : 1,
        },
      };
    }).catch((error: unknown): ScrapeOutcome => {
      if (error instanceof SlotBusyError) return { ok: false, problem: 'READER_UNAVAILABLE', detail: error.message };
      throw error;
    });

  return async (url) => {
    const started = Date.now();
    const host = new URL(url).hostname;
    const home = await scrape(url);
    if (!home.ok) {
      options.logger.info({ host, pages: 0, ms: Date.now() - started, problem: home.problem, detail: home.detail }, 'site read failed');
      return { ok: false, kind: 'website', url, problem: home.problem };
    }
    const subpages = pickSubpages(url, home.page.links);
    // A page of the site that fails is left out; only the home page decides the outcome.
    const read = await Promise.all(subpages.map(async (s) => ({ ...s, outcome: await scrape(s.url) })));
    const pages: PageText[] = [{ label: 'Trang chủ', ...home.page }];
    let credits = home.page.credits;
    const skipped: string[] = [];
    for (const r of read) {
      if (r.outcome.ok) {
        pages.push({ label: r.label, markdown: r.outcome.page.markdown });
        credits += r.outcome.page.credits;
      } else {
        skipped.push(r.outcome.detail);
      }
    }
    const text = mergePages(pages);
    const chars = textChars(text);
    options.logger.info({ host, pages: pages.length, chars, ms: Date.now() - started, credits, skipped }, 'site read');
    if (chars < SITE_MIN_CHARS) return { ok: false, kind: 'website', url, problem: 'TOO_LITTLE_TEXT' };
    return { ok: true, kind: 'website', url, pages: pages.length, chars: text.length, text };
  };
}
