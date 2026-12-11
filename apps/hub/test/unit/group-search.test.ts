import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { bingEngine, duckDuckGoEngine, serperEngine, type FetchFn } from '../../src/modules/discovery/adapters/group-search-engines.ts';
import { parseBing, parseDuckDuckGo, parseSerper, resultTarget } from '../../src/modules/discovery/domain/group-search-parse.ts';

const fixture = (name: string) => readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8');

describe('reading a results page', () => {
  it('takes the group keys of DuckDuckGo result links, each once, in page order', () => {
    expect(parseDuckDuckGo(fixture('search-duckduckgo-results.html'))).toEqual({ kind: 'results', keys: ['noithatmauhcm', '1234567890123'] });
  });

  it('takes the group keys of Bing result links, each once', () => {
    expect(parseBing(fixture('search-bing-results.html'))).toEqual({ kind: 'results', keys: ['noithatmau', '2233445566'] });
  });

  it('knows a challenge page', () => {
    expect(parseDuckDuckGo(fixture('search-duckduckgo-challenge.html'))).toEqual({ kind: 'blocked' });
    expect(parseBing('<html><body><div id="b_captcha">Solve the captcha</div></body></html>')).toEqual({ kind: 'blocked' });
  });

  it('knows results that ignored the site restriction', () => {
    expect(parseBing(fixture('search-bing-off-target.html'))).toEqual({ kind: 'off_target' });
  });

  it('takes the group keys of a Serper answer, and knows one that ignored the site restriction', () => {
    const organic = (...links: string[]) => JSON.stringify({ organic: links.map((link) => ({ title: 't', link })) });
    expect(
      parseSerper(organic('https://www.facebook.com/groups/cuanhommau/', 'https://m.facebook.com/groups/123456789/posts/1', 'https://www.facebook.com/groups/cuanhommau/about')),
    ).toEqual({ kind: 'results', keys: ['cuanhommau', '123456789'] });
    expect(parseSerper(organic('https://www.facebook.com/somepage'))).toEqual({ kind: 'results', keys: [] });
    expect(parseSerper(organic('https://hoidap247.com/'))).toEqual({ kind: 'off_target' });
    expect(parseSerper(JSON.stringify({ searchParameters: {} }))).toEqual({ kind: 'results', keys: [] });
  });

  it('gives no key for an empty or unexpected page', () => {
    expect(parseDuckDuckGo('<html><body>Không có kết quả</body></html>')).toEqual({ kind: 'results', keys: [] });
    expect(parseBing('')).toEqual({ kind: 'results', keys: [] });
  });

  it('unwraps the engines’ redirect links', () => {
    expect(resultTarget('//duckduckgo.com/l/?uddg=https%3A%2F%2Fwww.facebook.com%2Fgroups%2Fabc%2F&amp;rut=x')).toBe('https://www.facebook.com/groups/abc/');
    const encoded = Buffer.from('https://www.facebook.com/groups/xyz/').toString('base64url');
    expect(resultTarget(`https://www.bing.com/ck/a?!&amp;&amp;p=1&amp;u=a1${encoded}&amp;ntb=1`)).toBe('https://www.facebook.com/groups/xyz/');
    expect(resultTarget('https://www.facebook.com/groups/direct/')).toBe('https://www.facebook.com/groups/direct/');
  });
});

describe('asking an engine', () => {
  const answering =
    (status: number, body: string, seen: { url?: string; init?: RequestInit } = {}): FetchFn =>
    (url, init) => {
      seen.url = url;
      seen.init = init;
      return Promise.resolve(new Response(body, { status }));
    };

  it('posts the site-restricted query to DuckDuckGo with no cookie', async () => {
    const seen: { url?: string; init?: RequestInit } = {};
    const answer = await duckDuckGoEngine(answering(200, fixture('search-duckduckgo-results.html'), seen)).search('review nội thất');
    expect(answer).toEqual({ ok: true, keys: ['noithatmauhcm', '1234567890123'] });
    expect(seen.url).toBe('https://html.duckduckgo.com/html/');
    expect(new URLSearchParams(String(seen.init?.body)).get('q')).toBe('site:facebook.com/groups review nội thất');
    expect(Object.keys(seen.init?.headers ?? {}).map((h) => h.toLowerCase())).not.toContain('cookie');
  });

  it('asks Bing for the Vietnamese market', async () => {
    const seen: { url?: string } = {};
    await bingEngine(answering(200, fixture('search-bing-results.html'), seen)).search('bốc phốt');
    const url = new URL(seen.url!);
    expect(url.searchParams.get('q')).toBe('site:facebook.com/groups bốc phốt');
    expect(url.searchParams.get('cc')).toBe('VN');
  });

  it('posts the site-restricted query to Serper for Vietnam, with the key in a header', async () => {
    const seen: { url?: string; init?: RequestInit } = {};
    const answer = await serperEngine('k-123', answering(200, JSON.stringify({ organic: [{ link: 'https://www.facebook.com/groups/abc/' }] }), seen)).search('cửa nhôm');
    expect(answer).toEqual({ ok: true, keys: ['abc'] });
    expect(seen.url).toBe('https://google.serper.dev/search');
    expect(seen.init?.method).toBe('POST');
    expect(JSON.parse(String(seen.init?.body))).toEqual({ q: 'site:facebook.com/groups cửa nhôm', gl: 'vn', hl: 'vi' });
    expect(seen.init?.headers).toMatchObject({ 'x-api-key': 'k-123', 'content-type': 'application/json' });
  });

  it('stops Serper on a bad key, no credit or its rate limit, and fails on other trouble', async () => {
    for (const status of [401, 402, 403, 429]) {
      expect(await serperEngine('k', answering(status, '{}')).search('q')).toMatchObject({ ok: false, code: 'RATE_LIMITED', message: `HTTP ${status}` });
    }
    expect(await serperEngine('k', answering(500, 'oops')).search('q')).toMatchObject({ ok: false, code: 'UPSTREAM_BROKEN' });
    expect(await serperEngine('k', answering(200, '<html>')).search('q')).toMatchObject({ ok: false, code: 'UPSTREAM_BROKEN' });
  });

  it('reads a refusal as rate limited, results off Facebook as not found and other trouble by its kind', async () => {
    for (const status of [202, 403, 429]) {
      expect(await duckDuckGoEngine(answering(status, '')).search('q')).toMatchObject({ ok: false, code: 'RATE_LIMITED' });
    }
    expect(await duckDuckGoEngine(answering(200, fixture('search-duckduckgo-challenge.html'))).search('q')).toMatchObject({ ok: false, code: 'RATE_LIMITED' });
    expect(await bingEngine(answering(200, fixture('search-bing-off-target.html'))).search('q')).toMatchObject({ ok: false, code: 'NOT_FOUND' });
    expect(await bingEngine(answering(500, 'oops')).search('q')).toMatchObject({ ok: false, code: 'UPSTREAM_BROKEN', message: 'HTTP 500' });
    const offline: FetchFn = () => Promise.reject(new Error('getaddrinfo ENOTFOUND'));
    expect(await bingEngine(offline).search('q')).toMatchObject({ ok: false, code: 'UNREACHABLE' });
  });
});
