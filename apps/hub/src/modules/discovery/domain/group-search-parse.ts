import { groupKeyOf } from './group-rules.ts';

// Reading a web search results page: the Facebook group keys its result links point to, and whether
// the page is an answer at all. Fails closed: anything unexpected gives no key. Pure.

/** What one results page said. */
export type SearchPage =
  /** A results page; `keys` may be empty. */
  | { kind: 'results'; keys: string[] }
  /** A bot challenge or captcha instead of results: the engine is stopped for a while. */
  | { kind: 'blocked' }
  /** Results that ignore the `site:` restriction: none of them is on facebook.com. */
  | { kind: 'off_target' };

const HREF = /\shref="([^"]+)"/gi;

const unescapeHtml = (value: string): string =>
  value
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#x2F;/gi, '/')
    .replace(/&#39;/g, "'");

/** The page a result link leads to: the engine's redirect unwrapped (`uddg=` or `u=a1<base64url>`). */
export function resultTarget(href: string): string {
  const link = unescapeHtml(href);
  let url: URL;
  try {
    url = new URL(link, 'https://search.invalid/');
  } catch {
    return link;
  }
  const uddg = url.searchParams.get('uddg');
  if (uddg) return uddg;
  const u = url.searchParams.get('u');
  if (u?.startsWith('a1')) {
    try {
      return Buffer.from(u.slice(2), 'base64url').toString('utf8');
    } catch {
      return link;
    }
  }
  return link;
}

const isFacebook = (target: string): boolean => /^https?:\/\/([a-z0-9-]+\.)*facebook\.com(\/|$)/i.test(target);

/** Group keys of the result links, in order, each once, and how many links lead to facebook.com. */
function groupsOf(targets: Iterable<string>): { keys: string[]; facebookLinks: number } {
  const keys: string[] = [];
  let facebookLinks = 0;
  for (const target of targets) {
    if (!isFacebook(target)) continue;
    facebookLinks++;
    if (!/\/groups\//i.test(target)) continue;
    const key = groupKeyOf(target);
    if (key && !keys.includes(key)) keys.push(key);
  }
  return { keys, facebookLinks };
}

/** Group keys of the page's result links, in page order, each once. */
const linkedGroups = (html: string) => groupsOf(Array.from(html.matchAll(HREF), (match) => resultTarget(match[1]!)));

const DUCKDUCKGO_CHALLENGE = /anomaly\.js|id="challenge-form"|bots use DuckDuckGo/i;
const DUCKDUCKGO_RESULT = /class="[^"]*\bresult__a\b/i;

/** A DuckDuckGo HTML page. */
export function parseDuckDuckGo(html: string): SearchPage {
  if (DUCKDUCKGO_CHALLENGE.test(html)) return { kind: 'blocked' };
  const { keys, facebookLinks } = linkedGroups(html);
  if (facebookLinks === 0 && DUCKDUCKGO_RESULT.test(html)) return { kind: 'off_target' };
  return { kind: 'results', keys };
}

const BING_CHALLENGE = /captcha|id="b_challenge"|\/turing\//i;
const BING_RESULT = /class="b_algo"/i;

/** A Bing HTML page. */
export function parseBing(html: string): SearchPage {
  if (BING_CHALLENGE.test(html)) return { kind: 'blocked' };
  const { keys, facebookLinks } = linkedGroups(html);
  if (facebookLinks === 0 && BING_RESULT.test(html)) return { kind: 'off_target' };
  return { kind: 'results', keys };
}

/**
 * A Serper answer (Google's results as JSON): its organic results' links. Results with no link on
 * facebook.com ignored the `site:` restriction. Anything but an object with an `organic` list
 * gives no key.
 */
export function parseSerper(body: string): SearchPage {
  const answer: unknown = JSON.parse(body);
  const organic = answer !== null && typeof answer === 'object' && 'organic' in answer && Array.isArray(answer.organic) ? (answer.organic as unknown[]) : [];
  const links = organic.flatMap((result) =>
    result !== null && typeof result === 'object' && 'link' in result && typeof result.link === 'string' ? [result.link] : [],
  );
  const { keys, facebookLinks } = groupsOf(links);
  if (facebookLinks === 0 && links.length > 0) return { kind: 'off_target' };
  return { kind: 'results', keys };
}
