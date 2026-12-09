import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Writable } from 'node:stream';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createFacebookPageReader, PAGE_USER_AGENT } from '../../src/modules/leads/adapters/facebook-page-reader.ts';
import { createFirecrawlReader, FIRECRAWL_CONCURRENCY, FIRECRAWL_MAX_WAITING } from '../../src/modules/leads/adapters/firecrawl-site-reader.ts';
import { createLogger } from '../../src/platform/logger.ts';

const KEY = 'fc-test-secret-key';

function memoryLogger() {
  const lines: string[] = [];
  const destination = new Writable({
    write(chunk, _enc, done) {
      lines.push(String(chunk));
      done();
    },
  });
  return { logger: createLogger({ destination, level: 'info' }), lines };
}

type Handler = (req: IncomingMessage, body: string, res: ServerResponse) => void;

let server: Server;
let base = '';
let handler: Handler = (_req, _body, res) => res.end();
const requests: { url: string; auth?: string | undefined; ua?: string | undefined; body: string }[] = [];

beforeAll(async () => {
  server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      requests.push({ url: req.url ?? '', auth: req.headers.authorization, ua: req.headers['user-agent'], body });
      handler(req, body, res);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));
beforeEach(() => {
  requests.length = 0;
});

const json = (res: ServerResponse, status: number, value: unknown) => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(value));
};

const homeText = Array.from({ length: 30 }, (_, i) => `Sắc Kim in hộp giấy cao cấp theo yêu cầu dòng ${i}`).join('\n');

describe('Firecrawl reader', () => {
  it('reads the home page and its subpages, and logs no key and no page text', async () => {
    handler = (_req, body, res) => {
      const { url } = JSON.parse(body) as { url: string };
      if (url === 'https://sackim.com/') {
        return json(res, 200, {
          success: true,
          data: {
            markdown: `![x](https://cdn/x.png)\n${homeText}`,
            links: ['https://sackim.com/gioi-thieu', 'https://sackim.com/bang-gia', 'https://other.vn/about'],
            metadata: { title: 'Sắc Kim', description: ['In hộp giấy'], statusCode: 200, contentType: 'text/html; charset=utf-8', creditsUsed: 1 },
          },
        });
      }
      if (url.endsWith('/bang-gia')) return json(res, 429, { success: false, error: 'rate limited' });
      return json(res, 200, { success: true, data: { markdown: 'Thành lập năm 2010 tại Hà Nội', links: [], metadata: { statusCode: 200 } } });
    };
    const { logger, lines } = memoryLogger();
    const read = createFirecrawlReader({ baseUrl: `${base}/`, apiKey: KEY, logger });
    const result = await read('https://sackim.com/');
    expect(result).toMatchObject({ ok: true, kind: 'website', url: 'https://sackim.com/', pages: 2 });
    if (!result.ok) throw new Error('expected a read');
    expect(result.text.startsWith('[Trang chủ]\nSắc Kim\nIn hộp giấy\n')).toBe(true);
    expect(result.text).toContain('[Giới thiệu]\nThành lập năm 2010 tại Hà Nội');
    expect(result.text).not.toContain('cdn/x.png');
    expect(requests.map((r) => r.url)).toEqual(['/v2/scrape', '/v2/scrape', '/v2/scrape']);
    expect(requests.every((r) => r.auth === `Bearer ${KEY}`)).toBe(true);
    expect(JSON.parse(requests[0]!.body)).toEqual({ url: 'https://sackim.com/', formats: ['markdown', 'links'], onlyMainContent: true, timeout: 15000 });
    const log = lines.join('');
    expect(log).toContain('"host":"sackim.com"');
    expect(log).not.toContain(KEY);
    expect(log).not.toContain('Sắc Kim in hộp');
  });

  it.each([
    ['Firecrawl refuses the site', 403, { success: false, error: 'we do not support this site' }, 'URL_BLOCKED'],
    ['a wrong key', 401, { success: false, error: 'Unauthorized' }, 'READER_UNAVAILABLE'],
    ['out of credit', 402, { success: false }, 'READER_UNAVAILABLE'],
    ['the rate limit', 429, { success: false }, 'READER_UNAVAILABLE'],
    ['a server error', 500, 'oops', 'READER_UNAVAILABLE'],
    ['an unknown domain', 200, { success: false, code: 'SCRAPE_DNS_RESOLUTION_ERROR' }, 'UNREACHABLE'],
    ['a page that answers 404', 200, { success: true, data: { markdown: '', metadata: { statusCode: 404 } } }, 'UNREACHABLE'],
    ['a PDF', 200, { success: true, data: { markdown: 'x', metadata: { statusCode: 200, contentType: 'application/pdf' } } }, 'NOT_HTML'],
    ['a page with almost no text', 200, { success: true, data: { markdown: '![a](b)\nXin chào', metadata: { statusCode: 200 } } }, 'TOO_LITTLE_TEXT'],
  ])('maps %s to its problem', async (_name, status, body, problem) => {
    handler = (_req, _body, res) => json(res, status, body);
    const read = createFirecrawlReader({ baseUrl: base, apiKey: KEY, logger: memoryLogger().logger });
    expect(await read('https://sackim.com/')).toEqual({ ok: false, kind: 'website', url: 'https://sackim.com/', problem });
  });

  it('reports the reader as unavailable when it cannot be reached', async () => {
    const read = createFirecrawlReader({ baseUrl: 'http://127.0.0.1:1', apiKey: KEY, logger: memoryLogger().logger });
    expect(await read('https://sackim.com/')).toMatchObject({ ok: false, problem: 'READER_UNAVAILABLE' });
  });

  it('keeps at most two requests in flight', async () => {
    let active = 0;
    let peak = 0;
    const fakeFetch: typeof fetch = async (_input, init) => {
      active++;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 20));
      active--;
      const { url } = JSON.parse(String(init?.body)) as { url: string };
      const links = url === 'https://sackim.com/' ? ['https://sackim.com/gioi-thieu', 'https://sackim.com/dich-vu', 'https://sackim.com/bang-gia'] : [];
      return Response.json({ success: true, data: { markdown: homeText, links, metadata: { statusCode: 200 } } });
    };
    const read = createFirecrawlReader({ baseUrl: base, apiKey: KEY, logger: memoryLogger().logger, fetch: fakeFetch });
    await Promise.all([read('https://sackim.com/'), read('https://sackim.com/')]);
    expect(peak).toBe(2);
  });

  it('refuses a read at once when too many already wait, instead of queueing it', async () => {
    let calls = 0;
    const release: (() => void)[] = [];
    const fakeFetch: typeof fetch = async () => {
      calls++;
      await new Promise<void>((r) => release.push(r));
      return Response.json({ success: true, data: { markdown: homeText, links: [], metadata: { statusCode: 200 } } });
    };
    const read = createFirecrawlReader({ baseUrl: base, apiKey: KEY, logger: memoryLogger().logger, fetch: fakeFetch });
    const held = Array.from({ length: FIRECRAWL_CONCURRENCY + FIRECRAWL_MAX_WAITING }, () => read('https://sackim.com/'));
    expect(await read('https://sackim.com/')).toMatchObject({ ok: false, problem: 'READER_UNAVAILABLE' });
    expect(calls).toBe(FIRECRAWL_CONCURRENCY);
    while (release.length > 0 || calls < held.length) {
      release.shift()?.();
      await new Promise((r) => setTimeout(r, 1));
    }
    expect((await Promise.all(held)).every((r) => r.ok)).toBe(true);
    expect(calls).toBe(held.length);
  });
});

describe('fanpage reader', () => {
  const page = 'https://www.facebook.com/examplespa.vn';
  const ogHead =
    '<html><head><meta property="og:title" content="L&#xe2;m Spa" /><meta property="og:description" content="L&#xe2;m Spa, Qu&#7853;n 7. 1.234 ng&#x1b0;&#x1edd;i theo d&#xf5;i. Spa ch&#x103;m s&#xf3;c da v&#xe0; massage" /></head>';

  /** Serves `page` from the fake server; the reader is pointed at it through `fetch`. */
  const viaServer: typeof fetch = (input, init) => fetch(`${base}/page?u=${encodeURIComponent(String(input))}`, init);

  it('reads og tags with an honest user agent and stops at </head>', async () => {
    handler = (_req, _body, res) => {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.write(ogHead);
      res.end(`<body>${'x'.repeat(200_000)}</body>`);
    };
    const read = createFacebookPageReader({ logger: memoryLogger().logger, fetch: viaServer });
    expect(await read(page)).toEqual({
      ok: true,
      kind: 'facebook_page',
      url: page,
      pages: 1,
      chars: expect.any(Number),
      text: '[Fanpage]\nLâm Spa\nLâm Spa, Quận 7. 1.234 người theo dõi. Spa chăm sóc da và massage',
    });
    expect(requests[0]!.ua).toBe(PAGE_USER_AGENT);
  });

  it.each([
    ['a redirect to the login wall', (res: ServerResponse) => (res.writeHead(302, { location: 'https://www.facebook.com/login' }), res.end()), 'UNREACHABLE'],
    ['a refusal', (res: ServerResponse) => (res.writeHead(400), res.end()), 'UNREACHABLE'],
    ['a non-HTML answer', (res: ServerResponse) => json(res, 200, {}), 'NOT_HTML'],
    ['a page without og tags', (res: ServerResponse) => (res.writeHead(200, { 'content-type': 'text/html' }), res.end('<head><title>Facebook</title></head>')), 'TOO_LITTLE_TEXT'],
  ])('maps %s to its problem', async (_name, answer, problem) => {
    handler = (_req, _body, res) => answer(res);
    const read = createFacebookPageReader({ logger: memoryLogger().logger, fetch: viaServer });
    expect(await read(page)).toEqual({ ok: false, kind: 'facebook_page', url: page, problem });
  });
});
