import type { Logger } from '../../../platform/logger.ts';
import type { SiteReadResult } from '../app/site-reader.ts';
import { openGraph, PAGE_MIN_CHARS, textChars } from '../domain/site-text.ts';

// Reads a fanpage's link preview: the `og:title` and `og:description` Facebook serves anonymously
// to link-preview bots. The URL was rebuilt by `checkSiteUrl` (always `https://www.facebook.com/…`),
// so the hub only ever connects to Facebook. Best effort: no login, no posts, no redirects.

/** An honest user agent: Facebook answers a browser user agent without cookies with 400. */
export const PAGE_USER_AGENT = 'Mozilla/5.0 (compatible; GomFeedPreview/1.0)';
export const PAGE_TIMEOUT_MS = 8_000;
/** Bytes read at most; the `<head>` of a page is about 120 KB. */
export const PAGE_MAX_BYTES = 1_000_000;

export interface FacebookPageOptions {
  logger: Logger;
  /** Tests: a fake network. */
  fetch?: typeof fetch;
}

/** The page up to `</head>`, at most `PAGE_MAX_BYTES`; the rest of the body is not downloaded. */
async function readHead(res: Response): Promise<string> {
  if (!res.body) return '';
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let html = '';
  let bytes = 0;
  try {
    while (bytes < PAGE_MAX_BYTES) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      html += decoder.decode(value, { stream: true });
      const end = html.search(/<\/head>/i);
      if (end >= 0) return html.slice(0, end);
    }
    return html.slice(0, PAGE_MAX_BYTES);
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

export function createFacebookPageReader(options: FacebookPageOptions): (url: string) => Promise<SiteReadResult> {
  const doFetch = options.fetch ?? fetch;
  return async (url) => {
    const started = Date.now();
    const fail = (problem: 'UNREACHABLE' | 'NOT_HTML' | 'TOO_LITTLE_TEXT', detail: string): SiteReadResult => {
      options.logger.info({ host: 'www.facebook.com', ms: Date.now() - started, problem, detail }, 'page read failed');
      return { ok: false, kind: 'facebook_page', url, problem };
    };
    let res: Response;
    try {
      res = await doFetch(url, {
        redirect: 'manual',
        headers: { 'user-agent': PAGE_USER_AGENT, accept: 'text/html', 'accept-language': 'vi,en;q=0.8' },
        signal: AbortSignal.timeout(PAGE_TIMEOUT_MS),
      });
    } catch {
      return fail('UNREACHABLE', 'network');
    }
    // A redirect goes to the login wall or another site: there is nothing public to read.
    if (res.status !== 200) {
      await res.body?.cancel().catch(() => undefined);
      return fail('UNREACHABLE', `http ${res.status}`);
    }
    if (!/html/i.test(res.headers.get('content-type') ?? '')) {
      await res.body?.cancel().catch(() => undefined);
      return fail('NOT_HTML', 'content-type');
    }
    let head: string;
    try {
      head = await readHead(res);
    } catch {
      return fail('UNREACHABLE', 'body');
    }
    const og = openGraph(head);
    const text = [`[Fanpage]`, og.title, og.description].filter((v): v is string => !!v).join('\n');
    const chars = textChars(text);
    if (chars < PAGE_MIN_CHARS) return fail('TOO_LITTLE_TEXT', 'og');
    options.logger.info({ host: 'www.facebook.com', pages: 1, chars, ms: Date.now() - started }, 'page read');
    return { ok: true, kind: 'facebook_page', url, pages: 1, chars: text.length, text };
  };
}
