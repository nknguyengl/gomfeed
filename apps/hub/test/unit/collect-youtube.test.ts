// YouTube reads over a fake Data API: the routes, their item shape, and errors that never carry the key.
import { describe, expect, it } from 'vitest';
import { youtubeRoutes, type RsshubRoute } from '../../src/modules/collect/adapters/rsshub-client.ts';
import { mapRsshubItems, type DataItem } from '../../src/modules/collect/domain/item-mapping.ts';
import { mapRsshubError, rsshubPathOf } from '../../src/modules/collect/domain/rsshub-routes.ts';

const KEY = `AIza${'x'.repeat(35)}`;
const CHANNEL = `UC${'a'.repeat(22)}`;
const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();

function thread(id: string, video: string, text: string, publishedAt = hoursAgo(1)) {
  return { id, snippet: { videoId: video, topLevelComment: { id, snippet: { videoId: video, textDisplay: text, textOriginal: text, authorDisplayName: `@${id}`, publishedAt } } } };
}

interface Answer {
  status?: number;
  body: unknown;
}

/** A fake fetch: answers by Data API method, and records each request's URL and key header. */
function fakeApi(answer: (method: string, url: URL) => Answer) {
  const calls: { url: string; key: string | null }[] = [];
  const doFetch = (async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    calls.push({ url: url.toString(), key: new Headers(init?.headers).get('x-goog-api-key') });
    const { status = 200, body } = answer(url.pathname.split('/').pop()!, url);
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  return { doFetch, calls };
}

const googleError = (code: number, reason: string) => ({ error: { code, message: `Secret detail ${KEY}`, errors: [{ reason, message: 'x' }] } });

function route(routes: RsshubRoute[], path: string) {
  const found = routes.find((r) => r.route.path === path);
  if (!found) throw new Error(`no route ${path}`);
  return found.route;
}

async function run(routes: RsshubRoute[], path: string, param: string): Promise<{ item: DataItem[] }> {
  return (await route(routes, path).handler({ req: { param: () => param } })) as { item: DataItem[] };
}

describe('youtube routes', () => {
  it('a channel read: comments with their video title, a link to the comment, the key only in the header', async () => {
    const api = fakeApi((method) =>
      method === 'commentThreads'
        ? { body: { items: [thread('c1', 'v1', 'Shop ơi xe này giá bao nhiêu?\nCho mình xin số'), thread('c2', 'v2', 'Hay quá')] } }
        : { body: { items: [{ id: 'v1', snippet: { title: 'Đánh giá xe &amp; giá' } }, { id: 'v2', snippet: { title: 'Video hai' } }] } },
    );
    const routes = youtubeRoutes({ key: KEY, fetch: api.doFetch });
    const { items, warnings } = mapRsshubItems('youtube', (await run(routes, '/channel/:id', CHANNEL)).item);
    expect(warnings).toEqual([]);
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({ nativeId: 'c1', url: 'https://www.youtube.com/watch?v=v1&lc=c1', author: '@c1' });
    expect(items[0]!.text.startsWith('[Đánh giá xe & giá]')).toBe(true);
    expect(items[0]!.text).toContain('Shop ơi xe này giá bao nhiêu?\nCho mình xin số');
    expect(api.calls.map((c) => new URL(c.url).pathname)).toEqual(['/youtube/v3/commentThreads', '/youtube/v3/videos']);
    expect(new URL(api.calls[0]!.url).searchParams.get('allThreadsRelatedToChannelId')).toBe(CHANNEL);
    for (const call of api.calls) {
      expect(call.key).toBe(KEY);
      expect(call.url).not.toContain(KEY);
    }
  });

  it('drops comments older than the 30 days the hub may keep', async () => {
    const api = fakeApi((method) =>
      method === 'commentThreads' ? { body: { items: [thread('new', 'v1', 'mới'), thread('old', 'v1', 'cũ', hoursAgo(31 * 24))] } } : { body: { items: [] } },
    );
    const { item } = await run(youtubeRoutes({ key: KEY, fetch: api.doFetch }), '/channel/:id', CHANNEL);
    expect(item.map((i) => i.guid)).toEqual(['youtube:new']);
  });

  it('a search reads the comments of each video found, skipping videos Google refuses on their own', async () => {
    const api = fakeApi((method, url) => {
      if (method === 'search') return { body: { items: [{ id: { videoId: 'v1' }, snippet: { title: 'Một' } }, { id: { videoId: 'v2' }, snippet: { title: 'Hai' } }, { id: { videoId: 'v3' }, snippet: { title: 'Ba' } }] } };
      if (url.searchParams.get('videoId') === 'v1') return { status: 403, body: googleError(403, 'commentsDisabled') };
      if (url.searchParams.get('videoId') === 'v3') return { status: 403, body: googleError(403, 'forbidden') };
      return { body: { items: [thread('c9', 'v2', 'Cần mua gấp')] } };
    });
    const { item } = await run(youtubeRoutes({ key: KEY, fetch: api.doFetch }), '/search/:q', 'mua xe');
    expect(item.map((i) => i.guid)).toEqual(['youtube:c9']);
    expect(api.calls.filter((c) => c.url.includes('videoId=')).every((c) => new URL(c.url).searchParams.get('maxResults') === '10')).toBe(true);
    const search = new URL(api.calls[0]!.url).searchParams;
    expect(search.get('q')).toBe('mua xe');
    expect(search.get('regionCode')).toBe('VN');
    expect(search.get('type')).toBe('video');
  });

  it('errors map to the run outcome and never carry the key or Google’s message', async () => {
    const failing = (status: number, reason: string) => youtubeRoutes({ key: KEY, fetch: fakeApi(() => ({ status, body: googleError(status, reason) })).doFetch });
    const cases: [number, string, string][] = [
      [403, 'quotaExceeded', 'RATE_LIMITED'],
      [403, 'rateLimitExceeded', 'RATE_LIMITED'],
      [400, 'keyInvalid', 'NEED_SETUP'],
      [403, 'accessNotConfigured', 'NEED_SETUP'],
      [404, 'channelNotFound', 'NOT_FOUND'],
    ];
    for (const [status, reason, code] of cases) {
      const err = (await run(failing(status, reason), '/channel/:id', CHANNEL).catch((e: unknown) => e)) as Error;
      expect(err).toBeInstanceOf(Error);
      expect(err.message).not.toContain(KEY);
      expect(err.message).not.toContain('Secret detail');
      expect(mapRsshubError(err.message)).toBe(code);
    }
  });

  it('a key or quota error on one video fails the search; a generic refusal is not a key problem', async () => {
    const api = fakeApi((method) => (method === 'search' ? { body: { items: [{ id: { videoId: 'v1' }, snippet: { title: 'Một' } }] } } : { status: 403, body: googleError(403, 'quotaExceeded') }));
    const err = (await run(youtubeRoutes({ key: KEY, fetch: api.doFetch }), '/search/:q', 'mua xe').catch((e: unknown) => e)) as Error;
    expect(mapRsshubError(err.message)).toBe('RATE_LIMITED');
    const forbidden = youtubeRoutes({ key: KEY, fetch: fakeApi(() => ({ status: 403, body: googleError(403, 'forbidden') })).doFetch });
    const refused = (await run(forbidden, '/channel/:id', CHANNEL).catch((e: unknown) => e)) as Error;
    expect(mapRsshubError(refused.message)).not.toBe('NEED_SETUP');
  });

  it('without a key the read asks for setup and makes no request', async () => {
    const api = fakeApi(() => ({ body: {} }));
    const err = (await run(youtubeRoutes({ key: undefined, fetch: api.doFetch }), '/search/:q', 'x').catch((e: unknown) => e)) as Error;
    expect(mapRsshubError(err.message)).toBe('NEED_SETUP');
    expect(api.calls).toEqual([]);
  });

  it('a channel route needs a real channel id', async () => {
    expect(rsshubPathOf('youtube', 'channel', { channel: CHANNEL })).toBe(`/collector-youtube/channel/${CHANNEL}`);
    expect(rsshubPathOf('youtube', 'channel', { channel: '../x' })).toBeNull();
    const api = fakeApi(() => ({ body: {} }));
    await expect(run(youtubeRoutes({ key: KEY, fetch: api.doFetch }), '/channel/:id', 'nope')).rejects.toThrow('No readable YouTube channel');
    expect(api.calls).toEqual([]);
  });
});
