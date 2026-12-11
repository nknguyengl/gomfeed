// Feed entries → items, with the same fixtures (anonymized) and expectations as the legacy collector.
import { readFileSync } from 'node:fs';
import { feedOfSource, type Channel, type SourceParams } from '@gomfeed/contracts';
import { describe, expect, it } from 'vitest';
import { createRsshubClient, type RsshubFetcher, type RsshubLibrary, type RsshubResponse, type RsshubRoute } from '../../src/modules/collect/adapters/rsshub-client.ts';
import { htmlToText, mapFeedRows, mapRsshubItems, storableDeep, type DataItem } from '../../src/modules/collect/domain/item-mapping.ts';
import { mapRsshubError, parseForumRss, parseRedditAtom, rsshubPathOf } from '../../src/modules/collect/domain/rsshub-routes.ts';
import { opencliLimit } from '../../src/modules/collect/domain/source-rules.ts';

const fixture = (name: string) => readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8');
const json = (name: string): unknown => JSON.parse(fixture(name));

/** RSSHub over a fake library: hub routes are served by their handlers, every other path by `answer`. */
function rsshubWith(answer: (path: string) => unknown, ofetch: (url: string) => Promise<string> = async () => ''): RsshubFetcher {
  const routes = new Map<string, { route: RsshubRoute['route']; names: string[] }>();
  const lib: RsshubLibrary = {
    init: async () => {},
    registerRoute: async (ns, route) => {
      const [prefix, ...names] = route.path.split('/:');
      routes.set(`/${ns}${prefix}`, { route, names });
    },
    request: async (path) => {
      const hit = [...routes].find(([prefix]) => path.startsWith(`${prefix}/`));
      if (hit) {
        const [prefix, { route, names }] = hit;
        const values = path.slice(prefix.length + 1).split('?')[0]!.split('/').map(decodeURIComponent);
        try {
          return (await route.handler({ req: { param: (name) => values[names.indexOf(name)] ?? '' } })) as RsshubResponse;
        } catch (err) {
          return { error: { message: err instanceof Error ? err.message : String(err) } };
        }
      }
      return answer(path) as RsshubResponse;
    },
    ofetch: async (url) => ofetch(url),
  };
  return createRsshubClient({ load: async () => lib });
}

const fixedItems = (items: DataItem[]) => rsshubWith(() => ({ item: items }));

/** What a run of an rsshub source does: route path, read, map. */
async function readRsshub(rsshub: RsshubFetcher, channel: Channel, action: string, params: SourceParams, limit: number) {
  const path = rsshubPathOf(channel, action, params);
  if (!path) throw new Error(`no RSSHub route for ${channel}.${action}`);
  return mapRsshubItems(channel, (await rsshub.fetch(path, limit)).items);
}

describe('rsshub mapping', () => {
  it('facebook: id from guid, html to text, missing id is a warning', async () => {
    const res = await readRsshub(
      fixedItems([
        { guid: 'facebook:111', link: 'https://www.facebook.com/groups/g/posts/111/', description: '<p>Cần làm&nbsp;web</p><p>gấp</p>', author: 'Người Dùng A', pubDate: 'Mon, 23 Nov 2026 01:00:00 GMT' },
        { link: 'https://www.facebook.com/x', description: 'no guid' },
      ]),
      'facebook', 'group', { group: 'g' }, 10,
    );
    expect(res.items).toEqual([expect.objectContaining({ nativeId: '111', text: 'Cần làm web\ngấp', author: 'Người Dùng A', postedAt: '2026-11-23T01:00:00.000Z' })]);
    expect(res.warnings).toEqual([{ code: 'SKIPPED_ITEMS', n: 1 }]);
  });

  it('threads and bluesky: id from link', async () => {
    const rsshub = fixedItems([
      { link: 'https://www.threads.com/t/DAbc_1-2', title: 't', description: 'x' },
      { link: 'https://bsky.app/profile/user.bsky.social/post/3kxyz', description: 'y' },
    ]);
    expect((await readRsshub(rsshub, 'threads', 'search', { q: 'a', type: 'recent' }, 1)).items[0]!.nativeId).toBe('DAbc_1-2');
    const bsky = await readRsshub(rsshub, 'bluesky', 'search', { q: 'a' }, 5);
    expect(bsky.items.map((i) => i.nativeId)).toEqual(['user.bsky.social/3kxyz']);
  });

  it('reddit: parses Atom', () => {
    const xml = `<feed><entry><author><name>/u/someone</name></author><content type="html">&lt;p&gt;need a site&lt;/p&gt;</content><id>t3_abc12</id><link href="https://www.reddit.com/r/x/comments/abc12/t/" /><published>2026-11-23T01:00:00+00:00</published><title>Need &amp; site</title></entry></feed>`;
    const [first] = parseRedditAtom(xml);
    expect(first).toMatchObject({ guid: 't3_abc12', title: 'Need & site', author: 'someone', link: 'https://www.reddit.com/r/x/comments/abc12/t/' });
    expect(htmlToText(first!.description)).toBe('need a site');
  });
});

describe('NUL characters', () => {
  it('are dropped from every stored field, raw included (keys too)', () => {
    const nul = '\u0000';
    const rss = mapRsshubItems('facebook', [
      { guid: 'facebook:1', link: `https://www.facebook.com/groups/g/posts/1/${nul}`, title: `a${nul}b`, author: `ng${nul}uoi`, extra: { [`k${nul}`]: [`v${nul}`] } },
    ]);
    expect(rss.items[0]).toMatchObject({ text: 'ab', author: 'nguoi', url: 'https://www.facebook.com/groups/g/posts/1/' });
    expect(JSON.stringify(rss.items[0]!.raw)).not.toContain('\\u0000');
    expect(rss.items[0]!.raw).toMatchObject({ title: 'ab', extra: { k: ['v'] } });
    const rows = mapFeedRows('x', [{ id: '1', url: 'https://x.com/u/status/1', author: `u${nul}`, text: `t${nul}` }]);
    expect(rows.items[0]).toMatchObject({ text: 't', author: 'u' });
    expect(storableDeep({ n: 1, b: true, z: null })).toEqual({ n: 1, b: true, z: null });
  });
});

describe('lone surrogates', () => {
  it('become U+FFFD so raw serializes to JSON Postgres accepts', () => {
    // A feed title cut in the middle of 😭 keeps only its high surrogate.
    const cut = 'nhiều.\ud83d...';
    const rss = mapRsshubItems('threads', [{ guid: 'threads:1', link: 'https://www.threads.com/t/1', title: cut, description: `<p>${cut}</p>`, author: 'a' }]);
    const json = JSON.stringify(rss.items[0]!.raw);
    expect(json).not.toMatch(/\\ud[89ab]/i);
    expect(rss.items[0]!.raw).toMatchObject({ title: 'nhiều.�...' });
    expect(rss.items[0]!.text).not.toMatch(/[\ud800-\udfff]/);
    expect(storableDeep({ e: '😭' })).toEqual({ e: '😭' });
  });
});

describe('opencli feed rows', () => {
  it('x feed: timeline rows to items, for-you by default, limit capped', () => {
    expect(feedOfSource('x', 'feed', {})).toEqual({ source: 'x.feed', type: 'for-you' });
    expect(opencliLimit('x', 500)).toBe(100);
    const res = mapFeedRows('x', [
      { id: '2100000000000000001', author: 'userA', text: 'Sửa đồ nhựa hỏng', created_at: 'Sun Nov 22 23:43:06 +0000 2026', url: 'https://x.com/userA/status/2100000000000000001', likes: 5 },
      { id: null, author: 'userB', text: 'no id', url: '' },
    ]);
    expect(res.items).toEqual([expect.objectContaining({ channel: 'x', nativeId: '2100000000000000001', author: 'userA', text: 'Sửa đồ nhựa hỏng', postedAt: '2026-11-22T23:43:06.000Z' })]);
    expect(res.warnings).toEqual([{ code: 'SKIPPED_ITEMS', n: 1 }]);
  });

  it('facebook feed: ids from group posts, pfbid, videos and reels', () => {
    expect(feedOfSource('facebook', 'feed', {})).toEqual({ source: 'facebook.feed' });
    expect(opencliLimit('facebook', 80)).toBe(50);
    const res = mapFeedRows('facebook', [
      { url: 'https://www.facebook.com/groups/1600000000000001/posts/4700000000000001/', author: 'Người A', text: 'Pass vest', posted_at: '2026-11-23T11:47:00.000Z' },
      { url: 'https://www.facebook.com/somepage/posts/pfbid02xoLKuN', author: 'Trang B', text: 'b', posted_at: null },
      { url: 'https://www.facebook.com/100000000000002/videos/29700000000000001', text: 'c' },
      { url: 'https://www.facebook.com/reel/1234567890', text: 'd' },
      { url: 'https://www.facebook.com/photo/?fbid=1', text: 'no post id' },
    ]);
    expect(res.items.map((i) => i.nativeId)).toEqual(['4700000000000001', 'pfbid02xoLKuN', '29700000000000001', '1234567890']);
    expect(res.items[0]).toMatchObject({ author: 'Người A', postedAt: '2026-11-23T11:47:00.000Z' });
    expect(res.warnings).toEqual([{ code: 'SKIPPED_ITEMS', n: 1 }]);
  });

  it('instagram explore: shortcode id from /p/ and /reel/, null author and time allowed', () => {
    expect(opencliLimit('instagram', 80)).toBe(50);
    const res = mapFeedRows('instagram', [
      { id: 'DAbCdEf-Gh1', url: 'https://www.instagram.com/p/DAbCdEf-Gh1/', author: 'shop_a', text: 'Bàn laptop', posted_at: '2026-10-28T06:56:39.000Z' },
      { id: 'Dd_x1', url: 'https://www.instagram.com/reel/Dd_x1/', author: null, text: '', posted_at: null },
      { id: null, url: 'https://www.instagram.com/explore/', text: 'x' },
    ]);
    expect(res.items.map((i) => [i.nativeId, i.author, i.postedAt])).toEqual([
      ['DAbCdEf-Gh1', 'shop_a', '2026-10-28T06:56:39.000Z'],
      ['Dd_x1', null, null],
    ]);
    expect(res.warnings).toEqual([{ code: 'SKIPPED_ITEMS', n: 1 }]);
  });

  it('threads feed: the same post code id as the RSSHub link', () => {
    const res = mapFeedRows('threads', [
      { id: 'DgExample01', url: 'https://www.threads.com/@someone/post/DgExample01', author: 'someone', text: 'Làm web', posted_at: '2026-11-23T09:11:03.000Z' },
    ]);
    expect(res.items).toEqual([expect.objectContaining({ channel: 'threads', nativeId: 'DgExample01', author: 'someone', postedAt: '2026-11-23T09:11:03.000Z' })]);
  });

  it('tiktok search: the comment id, linked to its video; the server never reads TikTok', () => {
    expect(opencliLimit('tiktok', 500)).toBe(100);
    const video = 'https://www.tiktok.com/@shop/video/7400000000000000001';
    const res = mapFeedRows('tiktok', [
      { url: video, author: 'nguoi_a', text: 'Video: Sơn nhà\n\nBáo giá giúp mình', posted_at: '2026-12-08T03:00:00.000Z', comment_id: '7400000000000000101' },
      { url: video, author: 'nguoi_b', text: 'x', comment_id: 'not-a-number' },
      { url: video, text: 'x' },
    ]);
    expect(res.items).toEqual([expect.objectContaining({ channel: 'tiktok', nativeId: '7400000000000000101', url: video, author: 'nguoi_a', postedAt: '2026-12-08T03:00:00.000Z' })]);
    expect(res.warnings).toEqual([{ code: 'SKIPPED_ITEMS', n: 2 }]);
    expect(mapRsshubItems('tiktok', [{ guid: 'tiktok:1', link: video, description: 'x' }]).items).toEqual([]);
  });

  it('reddit feed: keeps the t3_ fullname like the Atom route', () => {
    const res = mapFeedRows('reddit', [
      { id: 't3_1abc234', url: 'https://www.reddit.com/r/vozforums/comments/1abc234/x/', author: 'someone', text: 'Tiêu đề\nnội dung', posted_at: '2026-11-23T07:42:26.327Z' },
      { id: 'bad', url: 'https://www.reddit.com/r/x/comments/zz/' },
    ]);
    expect(res.items).toEqual([expect.objectContaining({ channel: 'reddit', nativeId: 't3_1abc234', text: 'Tiêu đề\nnội dung', postedAt: '2026-11-23T07:42:26.327Z' })]);
    expect(res.warnings).toEqual([{ code: 'SKIPPED_ITEMS', n: 1 }]);
  });
});

describe('rsshub client', () => {
  it('maps recorded error messages', () => {
    expect(mapRsshubError("Cannot read properties of undefined (reading 'to')")).toBe('NOT_FOUND');
    expect(mapRsshubError('Facebook GraphQL failed: {"data":{"node":null},"extensions":{"is_final":true}}')).toBe('NOT_FOUND');
    expect(mapRsshubError('something new')).toBe('UPSTREAM_BROKEN');
  });

  it('registers routes before the first request, inits once, clears FACEBOOK_COOKIE', async () => {
    const calls: string[] = [];
    const lib: RsshubLibrary = {
      init: async (conf) => {
        calls.push(`init:${JSON.stringify(conf.FACEBOOK_COOKIE)}`);
      },
      registerRoute: async (ns) => {
        calls.push(`route:${ns}`);
      },
      request: async (path) => {
        calls.push(`req:${path}`);
        return path.includes('bad') ? { error: { message: 'Facebook GraphQL failed: {"node":null}' } } : { item: [{ guid: '1' }, { guid: '2' }] };
      },
      ofetch: async () => '',
    };
    const client = createRsshubClient({
      load: async () => lib,
      routes: () => [{ namespace: 'ns', namespaceConfig: { name: 'n' }, route: { path: '/p', handler: async () => ({}) } }],
    });
    expect((await client.fetch('/a', 1)).items).toHaveLength(1);
    await expect(client.fetch('/bad', 5)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(calls).toEqual(['init:""', 'route:ns', 'req:/a?limit=1', 'req:/bad?limit=5']);
  });

  it('passes the feed title on (a group name), trimmed, and none when the route gives none', async () => {
    const titled = rsshubWith(() => ({ title: '  Hội Review Spa  ', item: [{ guid: '1' }] }));
    expect(await titled.fetch('/facebook/group/g', 5)).toEqual({ title: 'Hội Review Spa', items: [{ guid: '1' }] });
    expect(await fixedItems([{ guid: '1' }]).fetch('/facebook/group/g', 5)).toEqual({ items: [{ guid: '1' }] });
  });

  it('a throwing request is UPSTREAM_BROKEN, and a private group says how to read it', async () => {
    const throwing = rsshubWith(() => {
      throw new Error('boom');
    });
    await expect(throwing.fetch('/x', 1)).rejects.toMatchObject({ code: 'UPSTREAM_BROKEN', message: expect.stringContaining('boom') });
    const privateGroup = rsshubWith(() => ({ error: { message: "Cannot read properties of undefined (reading 'to')" } }));
    await expect(privateGroup.fetch('/facebook/group/g', 1)).rejects.toMatchObject({ code: 'NOT_FOUND', message: expect.stringContaining('through an agent') });
  });
});

describe('rsshub fixtures', () => {
  it('facebook group: ids and postedAt', async () => {
    const { items, warnings } = await readRsshub(rsshubWith(() => json('rsshub-facebook-group.json')), 'facebook', 'group', { group: 'examplegroup' }, 21);
    expect(warnings).toEqual([]);
    expect(items.map((i) => [i.nativeId, i.postedAt])).toEqual([
      ['1000000000000001', '2026-11-23T05:08:48.000Z'],
      ['1000000000000002', '2026-11-23T04:55:42.000Z'],
    ]);
    expect(items[0]!.text).toContain('\nTháng mới');
  });

  it('reddit Atom goes through the hub route', async () => {
    const urls: string[] = [];
    const rsshub = rsshubWith(
      () => ({ item: [] }),
      async (url) => {
        urls.push(url);
        return fixture('reddit-new.rss');
      },
    );
    const { items } = await readRsshub(rsshub, 'reddit', 'subreddit', { sub: 'webdev' }, 10);
    expect(urls).toEqual(['https://www.reddit.com/r/webdev/new/.rss']);
    expect(items).toEqual([expect.objectContaining({ nativeId: 't3_1abc23', author: 'example_user', text: 'Looking for someone to build a shop site & CRM' })]);
  });

  it('threads and bluesky ids', async () => {
    const rsshub = rsshubWith((p) => json(p.startsWith('/threads') ? 'rsshub-threads-search.json' : 'rsshub-bluesky-keyword.json'));
    expect((await readRsshub(rsshub, 'threads', 'search', { q: 'web', type: 'recent' }, 5)).items[0]!.nativeId).toBe('DQexample_01');
    expect((await readRsshub(rsshub, 'bluesky', 'search', { q: 'web' }, 5)).items[0]!.nativeId).toBe('example.bsky.social/3mexample22');
  });

  it.each(json('rsshub-errors.json') as { message: string; code: string }[])('error "$message" is $code', ({ message, code }) => {
    expect(mapRsshubError(message)).toBe(code);
  });

  it.each([
    ['otofun', '374', 'forum-otofun.rss', 'https://www.otofun.net.vn/forums/374/index.rss'],
    ['voz', '77', 'forum-voz.rss', 'https://voz.vn/forums/77/index.rss'],
  ])('forum %s board goes through the hub route with one parser', async (site, board, file, feedUrl) => {
    const urls: string[] = [];
    const rsshub = rsshubWith(
      () => ({ item: [] }),
      async (url) => {
        urls.push(url);
        return fixture(file);
      },
    );
    const { items } = await readRsshub(rsshub, 'forum', 'board', { site, board }, 30);
    expect(urls).toEqual([feedUrl]);
    expect(items.length).toBeGreaterThan(0);
    for (const item of items) {
      expect(item.nativeId).toMatch(new RegExp(`^${site}:\\d+$`));
      expect(item.url).not.toContain('utm_');
      expect(item.author).toMatch(/^(example|another)_/);
      expect(item.postedAt).toMatch(/^2026-12-0\dT/);
    }
  });
});

describe('forum boards', () => {
  it('one item per thread: title and first post, id from the thread link, tracking query dropped', () => {
    const items = mapRsshubItems('forum', parseForumRss(fixture('forum-otofun.rss'), 'otofun'));
    expect(items.items.map((i) => [i.nativeId, i.url, i.author, i.postedAt])).toEqual([
      ['otofun:1000001', 'https://www.otofun.net.vn/threads/xin-kinh-nghiem-mua-xe-lan-dau.1000001/', 'example_ofer', '2026-12-03T04:23:09.000Z'],
      ['otofun:1000002', 'https://www.otofun.net.vn/threads/mazda-cx-5-tucson-chon-xe-nao.1000002/', 'another_ofer', '2026-12-02T10:00:00.000Z'],
    ]);
    expect(items.items[0]!.text).toBe('Xin kinh nghiệm mua xe lần đầu\nNhà em cần mua xe 7 chỗ tầm 800 triệu\nCác cụ tư vấn giúp em với');
    expect(items.items[1]!.text.split('\n')[0]).toBe('Mazda CX-5 & Tucson: chọn xe nào?');
    expect(items.warnings).toEqual([{ code: 'SKIPPED_ITEMS', n: 1 }]);
  });

  it('falls back to the XenForo thread guid when the link has no id', () => {
    const [first, second] = mapRsshubItems('forum', parseForumRss(fixture('forum-voz.rss'), 'voz')).items;
    expect(first).toMatchObject({ nativeId: 'voz:2000001', url: 'https://voz.vn/t/can-tim-gara-bao-duong-uy-tin-o-thu-duc.2000001/' });
    expect(second).toMatchObject({ nativeId: 'voz:2000002', url: 'https://voz.vn/t/hoi-gia-thay-lop/' });
  });

  it('only allowed sites and numeric boards have a route', () => {
    expect(rsshubPathOf('forum', 'board', { site: 'otofun', board: '374' })).toBe('/collector-forum/otofun/374');
    const refused: Record<string, string>[] = [{ site: 'example', board: '1' }, { site: 'voz', board: '../x' }, { site: 'voz', board: '77a' }, { site: 'constructor', board: '1' }, { site: 'voz' }];
    for (const params of refused) {
      expect(rsshubPathOf('forum', 'board', params)).toBeNull();
    }
  });

  it('the route refuses a site outside the table even when asked directly', async () => {
    const fetched: string[] = [];
    const rsshub = rsshubWith(() => ({ item: [] }), async (url) => (fetched.push(url), ''));
    await expect(rsshub.fetch('/collector-forum/evil.example/1', 5)).rejects.toMatchObject({ message: expect.stringContaining('No readable forum board') });
    expect(fetched).toEqual([]);
  });

  it('a missing board is NOT_FOUND', () => {
    expect(mapRsshubError('[GET] "https://voz.vn/forums/99999/index.rss": 404 Not Found')).toBe('NOT_FOUND');
  });
});

