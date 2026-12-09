// TikTok reads over a fake reader: the route, its item shape, its error codes and schedule, and the
// real RSSHub worker reaching the reader past a dead proxy.
import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { RsshubFetchError, tiktokRoutes, type RsshubFetcher, type TiktokFetch } from '../../src/modules/collect/adapters/rsshub-client.ts';
import { createRsshubSupervisor } from '../../src/modules/collect/adapters/rsshub-supervisor.ts';
import { readPublic, TIKTOK_BUSY_RETRY_MINUTES } from '../../src/modules/collect/app/public-read.ts';
import { mapRsshubItems, type DataItem } from '../../src/modules/collect/domain/item-mapping.ts';
import { mapRsshubError, rsshubPathOf, tiktokReaderCodeOf } from '../../src/modules/collect/domain/rsshub-routes.ts';
import { memberReadMessage, nextVietnamDay, planNextRun } from '../../src/modules/collect/domain/source-rules.ts';

const READER = 'http://tiktok-reader:8080';
const fixture = (): unknown => JSON.parse(readFileSync(new URL('../fixtures/tiktok-reader-search.json', import.meta.url), 'utf8'));

/** A fake reader: answers every search with `status` and `body`, and records the URLs asked. */
function fakeReader(status: number, body: unknown) {
  const urls: string[] = [];
  const doFetch: TiktokFetch = async (url) => {
    urls.push(url);
    return { ok: status >= 200 && status < 300, status, json: async () => body };
  };
  return { doFetch, urls };
}

/** `url` null: the hub has no reader address. */
async function search(doFetch: TiktokFetch, q = 'phụ kiện ô tô', url: string | null = READER): Promise<DataItem[]> {
  const [entry] = tiktokRoutes({ url: url ?? undefined, fetch: doFetch });
  const answer = (await entry!.route.handler({ req: { param: () => q } })) as { item: DataItem[] };
  return answer.item;
}

const failureOf = async (doFetch: TiktokFetch, url: string | null = READER): Promise<Error> => (await search(doFetch, 'x', url).catch((e: unknown) => e)) as Error;

describe('the TikTok route', () => {
  it('maps a reader answer to one post per comment, linked to its video and opening with the video description', async () => {
    const reader = fakeReader(200, fixture());
    const items = await search(reader.doFetch, 'phụ kiện ô tô');
    expect(reader.urls).toEqual([`${READER}/search?q=${encodeURIComponent('phụ kiện ô tô').replaceAll('%20', '+')}`]);

    const { items: posts, warnings } = mapRsshubItems('tiktok', items);
    expect(warnings).toEqual([]);
    expect(posts.map((p) => p.nativeId)).toEqual(['7581234567890123458', '7581234567890123457', '7581234567890123456']);
    const byId = new Map(posts.map((p) => [p.nativeId, p]));

    const first = byId.get('7581234567890123456')!;
    expect(first.url).toBe('https://www.tiktok.com/@oto.demo/video/7580000000000000001');
    expect(first.author).toBe('Minh Tuấn');
    expect(first.postedAt).toBe('2026-12-06T14:21:09.000Z');
    expect(first.text.startsWith('[Review phụ kiện ô tô giá rẻ')).toBe(true);
    // The description is cut to 200 characters inside its brackets, then the comment follows.
    const bracket = first.text.slice(1, first.text.indexOf(']'));
    expect([...bracket].length).toBeLessThanOrEqual(200);
    expect(first.text).toContain('Shop ơi camera hành trình loại này lắp cho Xpander được không?');

    const second = byId.get('7581234567890123457')!;
    // No handle known for the video: the link without one. No display name: the handle.
    expect(second.url).toBe('https://www.tiktok.com/video/7580000000000000002');
    expect(second.author).toBe('buyer_demo.2');
    expect(second.text).toContain('[Dán phim cách nhiệt <tốt> & rẻ]');
    expect(second.text).toContain('Mình ở Thủ Đức\ncần dán phim cho xe');

    // A video without a description: the text is the comment alone.
    expect(byId.get('7581234567890123458')!.text).toBe('Giá bao nhiêu vậy ạ');
  });

  it('skips comments without an id, a video or a text, and refuses an answer that is not the reader\'s', async () => {
    const body = { items: [{ id: 'abc', videoId: '1', text: 'x' }, { id: '1', videoId: '', text: 'x' }, { id: '2', videoId: '3', text: ' ' }], warnings: [] };
    expect(await search(fakeReader(200, body).doFetch)).toEqual([]);
    const err = await failureOf(fakeReader(200, { videos: [] }).doFetch);
    expect(mapRsshubError(err.message)).toBe('UPSTREAM_BROKEN');
  });

  it('names a search path only for a keyword of 1 to 100 characters', () => {
    expect(rsshubPathOf('tiktok', 'search', { q: 'mua xe' })).toBe('/collector-tiktok/search/mua%20xe');
    expect(rsshubPathOf('tiktok', 'search', { q: '  ' })).toBeNull();
    expect(rsshubPathOf('tiktok', 'search', { q: 'ô'.repeat(100) })).not.toBeNull();
    expect(rsshubPathOf('tiktok', 'search', { q: 'ô'.repeat(101) })).toBeNull();
  });
});

describe('TikTok read errors', () => {
  const codeOf = async (status: number, body: unknown) => mapRsshubError((await failureOf(fakeReader(status, body).doFetch)).message);

  it('maps each reader answer to its error code', async () => {
    expect(await codeOf(401, { code: 'NEED_LOGIN', message: 'cookie expired for account shop.owner' })).toBe('NEED_SETUP');
    expect(await codeOf(502, { code: 'EMPTY', message: 'no results' })).toBe('UPSTREAM_BROKEN');
    expect(await codeOf(429, { code: 'BUSY', message: 'busy' })).toBe('RATE_LIMITED');
    expect(await codeOf(429, { code: 'DAILY_LIMIT', message: 'limit' })).toBe('RATE_LIMITED');
    expect(await codeOf(504, { code: 'TIMEOUT', message: 'slow' })).toBe('TIMEOUT');
    expect(await codeOf(502, { code: 'UPSTREAM', message: 'camoufox crashed' })).toBe('UPSTREAM_BROKEN');
    expect(await codeOf(400, { code: 'BAD_QUERY', message: 'bad' })).toBe('UPSTREAM_BROKEN');
    // A body without a code: the status decides.
    expect(await codeOf(401, 'not json')).toBe('NEED_SETUP');
    expect(await codeOf(500, null)).toBe('UPSTREAM_BROKEN');
    // A code the hub does not know reads as a broken upstream.
    expect(await codeOf(418, { code: 'TEAPOT' })).toBe('UPSTREAM_BROKEN');
  });

  it('maps an unreachable reader to UPSTREAM_BROKEN, a timed-out one to TIMEOUT, and no reader address to NEED_SETUP', async () => {
    const refused: TiktokFetch = async () => {
      throw Object.assign(new TypeError('fetch failed'), { cause: new Error(`connect ECONNREFUSED ${READER}`) });
    };
    const unreachable = await failureOf(refused);
    expect(mapRsshubError(unreachable.message)).toBe('UPSTREAM_BROKEN');
    expect(tiktokReaderCodeOf(unreachable.message)).toBe('UNREACHABLE');

    const slow: TiktokFetch = async () => {
      throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
    };
    expect(mapRsshubError((await failureOf(slow)).message)).toBe('TIMEOUT');

    const unset = await failureOf(fakeReader(200, fixture()).doFetch, null);
    expect(mapRsshubError(unset.message)).toBe('NEED_SETUP');
    expect(tiktokReaderCodeOf(unset.message)).toBe('NOT_CONFIGURED');
  });

  it('never carries the reader address, its own words or its account into the message', async () => {
    const messages = [
      (await failureOf(fakeReader(401, { code: 'NEED_LOGIN', message: `cookie of shop.owner expired at ${READER}` }).doFetch)).message,
      (await failureOf(fakeReader(502, { code: 'UPSTREAM', message: 'camoufox crashed' }).doFetch)).message,
      (
        await failureOf(async () => {
          throw new TypeError(`fetch failed: ${READER}`);
        })
      ).message,
      (await failureOf(fakeReader(200, fixture()).doFetch, null)).message,
    ];
    for (const message of messages) {
      expect(message).not.toMatch(/tiktok-reader|8080|camoufox|shop\.owner|cookie/i);
      expect(memberReadMessage(message)).toBe(message);
    }
    expect(memberReadMessage('camoufox died; tiktok-reader restarted')).toBe('the reader died; the reader restarted');
  });
});

describe('the TikTok schedule', () => {
  const feed = { everyMinutes: 1440, failCount: 2, emptyCount: 1 };
  const at = new Date('2026-12-08T10:00:00Z');

  it('comes back at the time a failed read names, its counters untouched', () => {
    const retryAt = new Date(at.getTime() + TIKTOK_BUSY_RETRY_MINUTES * 60_000);
    expect(planNextRun(feed, { code: 'RATE_LIMITED', fetched: 0, hadItemsBefore: true, retryAt }, at)).toEqual({
      nextRunAt: retryAt,
      failCount: 2,
      emptyCount: 1,
      emptyStreak: false,
    });
    // Without one, a broken read backs off as before.
    expect(planNextRun(feed, { code: 'UPSTREAM_BROKEN', fetched: 0, hadItemsBefore: true }, at).failCount).toBe(3);
  });

  it('starts the next search day one minute into the next Vietnamese day', () => {
    // 16:59 UTC is 23:59 in Vietnam; 17:00 UTC is already the next day there.
    expect(nextVietnamDay(new Date('2026-12-08T16:59:00Z')).toISOString()).toBe('2026-12-08T17:01:00.000Z');
    expect(nextVietnamDay(new Date('2026-12-08T17:00:00Z')).toISOString()).toBe('2026-12-09T17:01:00.000Z');
  });

  it('retries a busy reader after 15 minutes and a spent reader day the next Vietnamese day, and gives both searches back', async () => {
    const refunds: Date[] = [];
    const budget = { perDay: 48, take: async () => true, refund: async (now?: Date) => void refunds.push(now ?? new Date()) };
    const failing = (code: string): RsshubFetcher => ({
      fetch: () => Promise.reject(new RsshubFetchError('RATE_LIMITED', `TikTok reader [${code}]: x`)),
      close: async () => {},
    });
    const read = { channel: 'tiktok', action: 'search', params: { q: 'x' }, maxItems: 100 } as const;

    const before = Date.now();
    const busy = await readPublic(failing('BUSY'), read, () => false, { tiktok: budget });
    expect(busy).toMatchObject({ ok: false, code: 'RATE_LIMITED' });
    const busyAt = busy.ok ? 0 : busy.retryAt!.getTime();
    expect(busyAt - before).toBeGreaterThanOrEqual(TIKTOK_BUSY_RETRY_MINUTES * 60_000);
    expect(busyAt - before).toBeLessThan(TIKTOK_BUSY_RETRY_MINUTES * 60_000 + 60_000);

    const spent = await readPublic(failing('DAILY_LIMIT'), read, () => false, { tiktok: budget });
    expect(spent.ok ? null : spent.retryAt).toEqual(nextVietnamDay(new Date()));
    expect(refunds).toHaveLength(2);

    // TikTok was searched (and answered nothing): the search stays spent, the feed backs off.
    const empty = await readPublic(failing('EMPTY'), read, () => false, { tiktok: budget });
    expect(empty.ok ? null : empty.retryAt).toBeUndefined();
    expect(refunds).toHaveLength(2);
  });
});

describe('the TikTok route in the RSSHub worker', () => {
  let reader: Server | undefined;
  let supervisor: RsshubFetcher | undefined;
  const saved = { url: process.env.HUB_TIKTOK_READER_URL, proxy: process.env.PROXY_URI, regex: process.env.PROXY_URL_REGEX };
  const restore = (name: string, value: string | undefined) => {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  };

  afterEach(async () => {
    await supervisor?.close();
    supervisor = undefined;
    await new Promise<void>((resolve) => (reader ? reader.close(() => resolve()) : resolve()));
    reader = undefined;
    restore('HUB_TIKTOK_READER_URL', saved.url);
    restore('PROXY_URI', saved.proxy);
    restore('PROXY_URL_REGEX', saved.regex);
  });

  it('reaches the reader directly although every request would go through a dead proxy, as the first read of a new worker', async () => {
    const asked: string[] = [];
    reader = createServer((req, res) => {
      asked.push(req.url ?? '');
      // A read takes its time, as a real one does (15 to 35 s); the worker must not be killed meanwhile.
      setTimeout(() => {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(fixture()));
      }, 1_500);
    });
    await new Promise<void>((resolve) => reader!.listen(0, '127.0.0.1', () => resolve()));
    const { port } = reader.address() as AddressInfo;

    process.env.HUB_TIKTOK_READER_URL = `http://127.0.0.1:${port}`;
    // Nothing listens on port 9: a request sent through this proxy fails.
    process.env.PROXY_URI = 'http://127.0.0.1:9';
    process.env.PROXY_URL_REGEX = '';
    supervisor = createRsshubSupervisor();

    const feed = await supervisor.fetch(rsshubPathOf('tiktok', 'search', { q: 'mua xe' })!, 100);
    expect(asked).toEqual(['/search?q=mua+xe']);
    expect(mapRsshubItems('tiktok', feed.items).items.map((p) => p.nativeId)).toHaveLength(3);
  }, 60_000);

  it('reads a search that found no recent video as an empty read, not a broken one', async () => {
    reader = createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ items: [], warnings: [] }));
    });
    await new Promise<void>((resolve) => reader!.listen(0, '127.0.0.1', () => resolve()));
    const { port } = reader.address() as AddressInfo;
    process.env.HUB_TIKTOK_READER_URL = `http://127.0.0.1:${port}`;
    supervisor = createRsshubSupervisor();

    const feed = await supervisor.fetch(rsshubPathOf('tiktok', 'search', { q: 'học IELTS' })!, 100);
    expect(feed.items).toEqual([]);
  }, 60_000);
});
