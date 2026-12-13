// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';

import { isStatsPath, MAX_BODY_BYTES, statsRoute, upstreamHeaders, visitorCountry, withCountry, withCountryIn } from './stats-proxy';
import worker, { type Env } from './worker';

describe('statsRoute', () => {
  const route = (method: string, path: string) => {
    const found = statsRoute(method, new URL(`https://gomfeed.com${path}`));
    return found && { kind: found.kind, upstream: found.upstream.href };
  };

  it('sends events and flag calls to the API host, without the prefix and with the query', () => {
    expect(route('POST', '/gx/e/?ip=0&ver=1.2')).toEqual({ kind: 'events', upstream: 'https://eu.i.posthog.com/e/?ip=0&ver=1.2' });
    expect(route('POST', '/gx/i/v0/e/')).toEqual({ kind: 'events', upstream: 'https://eu.i.posthog.com/i/v0/e/' });
    expect(route('POST', '/gx/flags/?v=2')).toEqual({ kind: 'flags', upstream: 'https://eu.i.posthog.com/flags/?v=2' });
  });

  it('reads the remote config from the asset host', () => {
    expect(route('GET', '/gx/array/phc_x/config')).toEqual({ kind: 'config', upstream: 'https://eu-assets.i.posthog.com/array/phc_x/config' });
  });

  it('refuses every other PostHog address and method', () => {
    for (const [method, path] of [
      ['GET', '/gx/api/projects/'],
      ['POST', '/gx/api/projects/1/insights/'],
      ['GET', '/gx/static/array.js'],
      ['GET', '/gx/array/phc_x/config.js'],
      ['GET', '/gx/array/phc_x/../../api/projects/'],
      ['GET', '/gx/e/'],
      ['PUT', '/gx/e/'],
      ['POST', '/gx/batch/'],
      ['GET', '/gx/'],
    ] as const) {
      expect(route(method, path), `${method} ${path}`).toBeUndefined();
    }
  });
});

describe('isStatsPath', () => {
  it('matches the folder only', () => {
    expect(isStatsPath('/gx/e/')).toBe(true);
    expect(isStatsPath('/gx')).toBe(false);
    expect(isStatsPath('/gxy/')).toBe(false);
    expect(isStatsPath('/download/')).toBe(false);
  });
});

describe('upstreamHeaders', () => {
  it('drops the cookie, the host and any Authorization, and sends the visitor IP', () => {
    const out = upstreamHeaders(
      new Headers({
        cookie: 'a=b',
        host: 'gomfeed.com',
        authorization: 'Bearer phx_personal',
        'cf-connecting-ip': '203.0.113.7',
        'content-type': 'application/json',
      }),
    );
    expect(out.get('cookie')).toBeNull();
    expect(out.get('host')).toBeNull();
    expect(out.get('authorization')).toBeNull();
    expect(out.get('x-forwarded-for')).toBe('203.0.113.7');
    expect(out.get('content-type')).toBe('application/json');
  });
});

describe('visitorCountry', () => {
  it('takes a two-letter country and refuses unknown, Tor and anything else', () => {
    expect(visitorCountry('VN')).toBe('VN');
    expect(visitorCountry('XX')).toBeUndefined();
    expect(visitorCountry('T1')).toBeUndefined();
    expect(visitorCountry(undefined)).toBeUndefined();
    expect(visitorCountry('vn')).toBeUndefined();
  });
});

describe('withCountry', () => {
  const country = (body: string) => JSON.parse(body) as unknown;

  it('adds the country to one event, a list and a batch', () => {
    expect(country(withCountry(JSON.stringify({ event: '$pageview', properties: { a: 1 } }), 'VN'))).toEqual({
      event: '$pageview',
      properties: { a: 1, $geoip_country_code: 'VN' },
    });
    expect(country(withCountry(JSON.stringify([{ event: 'x' }, { event: 'y', properties: {} }]), 'DE'))).toEqual([
      { event: 'x', properties: { $geoip_country_code: 'DE' } },
      { event: 'y', properties: { $geoip_country_code: 'DE' } },
    ]);
    expect(country(withCountry(JSON.stringify({ api_key: 'k', batch: [{ event: 'x', properties: {} }] }), 'US'))).toEqual({
      api_key: 'k',
      batch: [{ event: 'x', properties: { $geoip_country_code: 'US' } }],
    });
  });

  it('leaves the body as it is without a country or when it cannot read it', () => {
    const body = JSON.stringify({ event: 'x', properties: {} });
    expect(withCountry(body, undefined)).toBe(body);
    expect(withCountry('data=eyJ9', 'VN')).toBe('data=eyJ9');
    expect(withCountry('"text"', 'VN')).toBe('"text"');
    expect(withCountry('[1,2]', 'VN')).toBe('[1,2]');
    expect(withCountry('{"properties":"x"}', 'VN')).toBe('{"properties":"x"}');
  });
});

describe('withCountryIn', () => {
  const beacon = (value: unknown) => Buffer.from(JSON.stringify(value), 'utf8').toString('base64');
  const unbeacon = (body: string) => JSON.parse(Buffer.from(body, 'base64').toString('utf8')) as unknown;

  it('adds the country inside a base64 beacon, keeping non-ASCII text intact', () => {
    const body = beacon({ api_key: 'k', batch: [{ event: 'download_clicked', properties: { title: 'Tải Gomfeed' } }] });
    expect(unbeacon(withCountryIn(body, 'base64', 'VN'))).toEqual({
      api_key: 'k',
      batch: [{ event: 'download_clicked', properties: { title: 'Tải Gomfeed', $geoip_country_code: 'VN' } }],
    });
  });

  it('treats a body without compression as JSON and leaves other encodings alone', () => {
    expect(JSON.parse(withCountryIn('{"event":"x"}', null, 'VN'))).toEqual({ event: 'x', properties: { $geoip_country_code: 'VN' } });
    expect(withCountryIn('H4sIAAAA', 'gzip-js', 'VN')).toBe('H4sIAAAA');
    expect(withCountryIn('not base64!', 'base64', 'VN')).toBe('not base64!');
    expect(withCountryIn(beacon({ event: 'x' }), 'base64', undefined)).toBe(beacon({ event: 'x' }));
  });

  it('adds the country inside the data= form a refused beacon falls back to', () => {
    const body = `data=${encodeURIComponent(beacon({ batch: [{ event: 'x', properties: {} }] }))}`;
    const out = withCountryIn(body, 'base64', 'VN');
    expect(out.startsWith('data=')).toBe(true);
    expect(unbeacon(decodeURIComponent(out.slice(5)))).toEqual({ batch: [{ event: 'x', properties: { $geoip_country_code: 'VN' } }] });
    expect(withCountryIn('data=%E0%A4%A', 'base64', 'VN')).toBe('data=%E0%A4%A');
  });
});

describe('worker', () => {
  const waited: Promise<unknown>[] = [];
  const ctx = { waitUntil: (p: Promise<unknown>) => void waited.push(p) };
  const assets = () => {
    const fetch = vi.fn(async () => new Response('asset'));
    return { env: { ASSETS: { fetch } } satisfies Env, fetch };
  };
  type Upstream = ReturnType<typeof vi.fn<(url: URL, init: RequestInit) => Promise<Response>>>;
  const upstreamWith = (response: () => Response): Upstream => {
    const upstream = vi.fn(async (_url: URL, _init: RequestInit) => response());
    vi.stubGlobal('fetch', upstream);
    return upstream;
  };
  const post = (path: string, body: BodyInit, headers: Record<string, string> = {}, country = 'VN') => {
    const request = new Request(`https://gomfeed.com${path}`, { method: 'POST', headers, body });
    Object.defineProperty(request, 'cf', { value: { country } });
    return request;
  };

  /** Cloudflare's edge cache, as a map from address to answer. */
  function stubCache() {
    const stored = new Map<string, Response>();
    const cache = {
      match: vi.fn(async (key: Request) => stored.get(key.url)?.clone()),
      put: vi.fn(async (key: Request, response: Response) => void stored.set(key.url, response)),
    };
    vi.stubGlobal('caches', { default: cache });
    return cache;
  }

  afterEach(() => {
    vi.unstubAllGlobals();
    waited.length = 0;
  });

  it('exports only its handler, as Cloudflare requires of a Worker module', async () => {
    expect(Object.keys(await import('./worker'))).toEqual(['default']);
  });

  it('sends anything outside /gx/ to the site files, /gx itself included', async () => {
    const { env, fetch } = assets();
    const upstream = upstreamWith(() => new Response());
    for (const path of ['/_next/static/missing.js', '/gx']) {
      const res = await worker.fetch(new Request(`https://gomfeed.com${path}`), env, ctx);
      expect(await res.text()).toBe('asset');
    }
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(upstream).not.toHaveBeenCalled();
  });

  it('answers 404 under /gx/ for anything the page script does not call', async () => {
    const { env } = assets();
    const upstream = upstreamWith(() => new Response());
    const request = new Request('https://gomfeed.com/gx/api/projects/', { headers: { authorization: 'Bearer phx_personal' } });
    expect((await worker.fetch(request, env, ctx)).status).toBe(404);
    expect((await worker.fetch(new Request('https://gomfeed.com/gx/static/array.js'), env, ctx)).status).toBe(404);
    expect(upstream).not.toHaveBeenCalled();
  });

  it('forwards an event to PostHog EU with the country and the visitor IP, without following redirects', async () => {
    const { env, fetch } = assets();
    const upstream = upstreamWith(() => new Response('{"status":1}'));
    const request = post('/gx/e/?ver=1', JSON.stringify({ event: '$pageview', properties: {} }), {
      'content-type': 'application/json',
      'cf-connecting-ip': '203.0.113.7',
      cookie: 'x=y',
    });
    const res = await worker.fetch(request, env, ctx);
    expect(res.status).toBe(200);
    expect(fetch).not.toHaveBeenCalled();
    const [url, init] = upstream.mock.calls[0]!;
    expect(String(url)).toBe('https://eu.i.posthog.com/e/?ver=1');
    expect(init.redirect).toBe('manual');
    expect(JSON.parse(init.body as string)).toEqual({ event: '$pageview', properties: { $geoip_country_code: 'VN' } });
    const headers = init.headers as Headers;
    expect(headers.get('x-forwarded-for')).toBe('203.0.113.7');
    expect(headers.get('cookie')).toBeNull();
  });

  it('adds the country to a beacon and drops its old length', async () => {
    const { env } = assets();
    const upstream = upstreamWith(() => new Response());
    const body = Buffer.from(JSON.stringify({ batch: [{ event: 'download_clicked', properties: {} }] })).toString('base64');
    await worker.fetch(post('/gx/e/?compression=base64', body, { 'content-length': String(body.length) }, 'DE'), env, ctx);
    const init = upstream.mock.calls[0]![1];
    expect(JSON.parse(Buffer.from(init.body as string, 'base64').toString('utf8'))).toEqual({
      batch: [{ event: 'download_clicked', properties: { $geoip_country_code: 'DE' } }],
    });
    expect((init.headers as Headers).get('content-length')).toBeNull();
  });

  it('passes a flag call body on byte for byte', async () => {
    const { env } = assets();
    const upstream = upstreamWith(() => new Response('{}'));
    await worker.fetch(post('/gx/flags/?v=2', '{"token":"phc_x","distinct_id":"d"}'), env, ctx);
    expect(new TextDecoder().decode(upstream.mock.calls[0]![1].body as ArrayBuffer)).toBe('{"token":"phc_x","distinct_id":"d"}');
  });

  it('refuses a body too big to be from the site', async () => {
    const { env } = assets();
    const upstream = upstreamWith(() => new Response());
    const big = 'x'.repeat(MAX_BODY_BYTES + 1);
    expect((await worker.fetch(post('/gx/e/', big), env, ctx)).status).toBe(413);
    expect((await worker.fetch(post('/gx/e/', 'x', { 'content-length': String(MAX_BODY_BYTES + 1) }), env, ctx)).status).toBe(413);
    expect(upstream).not.toHaveBeenCalled();
  });

  it('never lets PostHog set a cookie on gomfeed.com', async () => {
    const { env } = assets();
    upstreamWith(() => new Response('{}', { headers: { 'set-cookie': '__cf_bm=1; Path=/', 'content-type': 'application/json' } }));
    const res = await worker.fetch(post('/gx/e/', '{}'), env, ctx);
    expect(res.headers.get('set-cookie')).toBeNull();
    expect(res.headers.get('content-type')).toBe('application/json');
  });

  it('caches the remote config by its path, and only a 200', async () => {
    const { env } = assets();
    const cache = stubCache();
    const upstream = upstreamWith(() => new Response('{"ok":true}', { headers: { 'set-cookie': 'a=b' } }));
    const first = await worker.fetch(new Request('https://gomfeed.com/gx/array/phc_x/config?_=1'), env, ctx);
    await Promise.all(waited);
    const second = await worker.fetch(new Request('https://gomfeed.com/gx/array/phc_x/config?_=2'), env, ctx);
    expect(await first.text()).toBe('{"ok":true}');
    expect(await second.text()).toBe('{"ok":true}');
    expect(first.headers.get('set-cookie')).toBeNull();
    expect(upstream).toHaveBeenCalledOnce();
    expect(cache.put.mock.calls[0]![0].url).toBe('https://gomfeed.com/gx/array/phc_x/config');

    upstream.mockImplementation(async () => new Response('', { status: 404 }));
    await worker.fetch(new Request('https://gomfeed.com/gx/array/phc_y/config'), env, ctx);
    expect(cache.put).toHaveBeenCalledOnce();
  });
});
