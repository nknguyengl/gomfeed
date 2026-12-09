// tiktok search-comments against a fake page: the search answers arrive as network captures, the comment
// pages from a jsdom window's fetch(). Nothing here touches a browser or the network.
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { commands } from '../index.js';
import { commentPageScript, timing } from '../tiktok-search-comments.js';
import {
  checkQuery,
  commentList,
  commentRows,
  MAX_SEARCH_PAGES,
  newestRows,
  parseApi,
  pickVideos,
  searchHasMore,
  searchVideos,
  TiktokApiError,
  videoUrl,
  wantsMorePages,
} from '../tiktok-parse.js';
import { apiPage, response } from './api-page-fakes.js';
import { rejection } from './page-fakes.js';

const fixture = (name) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const NOW = new Date(1_796_650_000 * 1000);
const codeOf = (fn) => {
  try {
    fn();
  } catch (err) {
    return err instanceof TiktokApiError ? err.code : 'other';
  }
  return 'none';
};

describe('parseApi', () => {
  it('reads an empty body as EMPTY, never as an empty list', () => {
    expect(codeOf(() => parseApi(200, ''))).toBe('EMPTY');
    expect(codeOf(() => parseApi(200, '  \n'))).toBe('EMPTY');
  });

  it('reads status 2483 as a lost session', () => {
    expect(codeOf(() => parseApi(200, '{"status_code":2483}'))).toBe('NEED_LOGIN');
    expect(codeOf(() => parseApi(200, '{"statusCode":2483}'))).toBe('NEED_LOGIN');
  });

  it('takes 403 with a suicide_prevent notice, and status 0, as success', () => {
    expect(parseApi(200, fixture('tiktok-search.json')).status_code).toBe(403);
    expect(parseApi(200, '{"status_code":0}').status_code).toBe(0);
  });

  it('reads any other status, HTTP error or bad JSON as UPSTREAM', () => {
    for (const [status, body] of [
      [200, '{"status_code":10201}'],
      [200, '{"status_code":403}'],
      [500, '{"status_code":0}'],
      [200, '<html>'],
    ]) {
      expect(codeOf(() => parseApi(status, body))).toBe('UPSTREAM');
    }
  });
});

describe('videos', () => {
  const videos = searchVideos(parseApi(200, fixture('tiktok-search.json')));

  it('reads both entry shapes and drops entries without a numeric id', () => {
    expect(videos.map((v) => v.id)).toEqual(['7300000000000000001', '7300000000000000002', '7300000000000000003', '7300000000000000004']);
    expect(videos[3].commentCount).toBe(3);
    expect(videos[0].author).toBe('shop.oto.demo');
  });

  it('keeps videos of the last 7 days that have comments, newest first', () => {
    expect(pickVideos(videos, NOW).map((v) => v.id)).toEqual(['7300000000000000004', '7300000000000000001']);
  });

  it('caps the videos read and drops a repeated video', () => {
    const many = Array.from({ length: 12 }, (_, i) => ({ id: String(i + 1), author: '', desc: '', createTime: 1_796_640_000 + i, commentCount: 1 }));
    expect(pickVideos([...many, ...many], NOW)).toHaveLength(8);
    expect(pickVideos(many, NOW, 3)[0].id).toBe('12');
  });

  it('links a video under its author, or by id alone', () => {
    expect(videoUrl({ id: '1', author: 'shop.demo' })).toBe('https://www.tiktok.com/@shop.demo/video/1');
    expect(videoUrl({ id: '1', author: '' })).toBe('https://www.tiktok.com/video/1');
  });
});

describe('more result pages', () => {
  const data = parseApi(200, fixture('tiktok-search.json'));
  const videos = searchVideos(data);
  const fresh = Array.from({ length: 8 }, (_, i) => ({ id: String(i + 1), author: '', desc: '', createTime: 1_796_640_000 + i, commentCount: 1 }));
  const state = { pages: 1, videos, hasMore: searchHasMore(data), now: NOW, until: NOW.getTime() + 30_000 };

  it('reads has_more as a number or a boolean', () => {
    expect(searchHasMore(data)).toBe(true);
    expect(searchHasMore({ has_more: 0 })).toBe(false);
    expect(searchHasMore({ has_more: true })).toBe(true);
    expect(searchHasMore({})).toBe(false);
  });

  it('scrolls on while the results go on, pages and time remain, and the read lacks videos', () => {
    expect(wantsMorePages(state)).toBe(true);
    expect(wantsMorePages({ ...state, pages: MAX_SEARCH_PAGES - 1 })).toBe(true);
  });

  it('stops at the last result, the page cap, the time limit, or once it has a full read of videos', () => {
    expect(wantsMorePages({ ...state, hasMore: false })).toBe(false);
    expect(wantsMorePages({ ...state, pages: MAX_SEARCH_PAGES })).toBe(false);
    expect(wantsMorePages({ ...state, until: NOW.getTime() })).toBe(false);
    expect(wantsMorePages({ ...state, videos: [...videos, ...fresh] })).toBe(false);
  });
});

describe('commentRows', () => {
  const video = { id: '7300000000000000001', author: 'shop.oto.demo', desc: 'Phụ kiện ô tô', createTime: 1_796_600_000, commentCount: 3 };

  it('maps a comment to a row and drops comments without an id or a text', () => {
    expect(commentRows(video, commentList(parseApi(200, fixture('tiktok-comments.json'))))).toEqual([
      {
        url: 'https://www.tiktok.com/@shop.oto.demo/video/7300000000000000001',
        author: 'buyer.demo',
        author_name: 'Người Mua',
        text: '[Phụ kiện ô tô] Giá bao nhiêu vậy shop? Ib mình nhé',
        posted_at: new Date(1_796_646_000 * 1000).toISOString(),
        comment_id: '7300000000000000101',
        video_id: '7300000000000000001',
      },
    ]);
  });

  it('keeps the newest rows when cut', () => {
    const rows = [1, 3, 2].map((s) => ({ posted_at: new Date(s * 1000).toISOString() }));
    expect(newestRows(rows, 2).map((r) => r.posted_at)).toEqual([new Date(3000).toISOString(), new Date(2000).toISOString()]);
  });
});

describe('checkQuery', () => {
  it('takes a trimmed keyword of at most 100 characters', () => {
    expect(checkQuery('  phụ kiện ô tô ')).toBe('phụ kiện ô tô');
    expect(checkQuery('ô'.repeat(100))).toHaveLength(100);
  });

  it('refuses an empty, too long or control-character keyword', () => {
    for (const q of [null, '', '   ', 'a'.repeat(101), 'a\nb']) expect(checkQuery(q)).toBeNull();
  });
});

// --- the command ---------------------------------------------------------------------------------------

const command = commands.find((c) => c.site === 'tiktok' && c.name === 'search-comments');
const searchEntry = (q, offset, body, status = 200) => ({
  url: `https://www.tiktok.com/api/search/item/full/?keyword=${encodeURIComponent(q)}&offset=${offset}&X-Bogus=x`,
  method: 'GET',
  responseStatus: status,
  responseContentType: 'application/json',
  responsePreview: typeof body === 'string' ? body : JSON.stringify(body),
});
const video = (id, createTime, commentCount = 2) => ({ id, desc: `video ${id}`, createTime, author: { uniqueId: `shop${id}` }, stats: { commentCount } });
const comment = (cid, at, text = `comment ${cid}`) => ({ cid, text, create_time: at, user: { unique_id: `u${cid}`, nickname: `User ${cid}` } });

/**
 * A logged-in TikTok page: going to the search page brings `pages[0]`, each scroll the next page; comment
 * pages answer from `comments` (video id → answer body, or a function of it).
 */
function tiktokPage({ q = 'sơn nhà', pages = [], comments = {}, cookies = [{ name: 'sessionid', value: 'abc' }], landing = null } = {}) {
  const page = apiPage({
    url: 'https://www.tiktok.com/explore',
    cookies,
    routes: [
      [
        '/api/comment/list/',
        (url) => {
          const id = new URL(url, 'https://www.tiktok.com').searchParams.get('aweme_id');
          const answer = comments[id];
          if (answer === undefined) return response({ status_code: 0, comments: [] });
          return typeof answer === 'function' ? answer() : response(answer);
        },
      ],
    ],
  });
  let current = 'https://www.tiktok.com/explore';
  let captured = [];
  let next = 0;
  const bring = () => {
    if (next < pages.length) captured.push(searchEntry(q, next * 12, pages[next]));
    next++;
  };
  Object.assign(page, {
    goto: async (to) => {
      page.calls.goto.push(to);
      current = landing ?? to;
      if (to.includes('/search/video')) bring();
    },
    getCurrentUrl: async () => current,
    startNetworkCapture: async () => true,
    readNetworkCapture: async () => {
      const out = captured;
      captured = [];
      return out;
    },
    scroll: async () => bring(),
    pressKey: async () => undefined,
  });
  return page;
}

const run = (page, kwargs) => command.func(page, { limit: 100, ...kwargs });
const T0 = 1_796_640_000;

describe('tiktok search-comments', () => {
  const saved = { ...timing };
  beforeEach(() => {
    Object.assign(timing, { exploreWaitMs: 0, firstAnswerMs: 50, nextAnswerMs: 50, pollMs: 5, pauseMinMs: 0, pauseJitterMs: 0, now: () => NOW });
  });
  afterEach(() => Object.assign(timing, saved));

  it('is a read command on TikTok that opens its own pages', () => {
    expect(command.access).toBe('read');
    expect(command.navigateBefore).toBe(false);
    expect(command.domain).toBe('www.tiktok.com');
  });

  it('reads the comments of the fresh videos a search finds, newest first, with the video link', async () => {
    const page = tiktokPage({
      pages: [{ status_code: 0, has_more: 0, item_list: [video('11', T0), video('12', T0 - 30 * 86_400), video('13', T0 + 60, 0)] }],
      comments: { 11: { status_code: 0, comments: [comment('101', T0 + 100), comment('102', T0 + 200)] } },
    });
    const rows = await run(page, { q: '  sơn nhà ' });
    expect(page.calls.goto[0]).toBe('https://www.tiktok.com/explore');
    expect(page.calls.goto[1]).toBe('https://www.tiktok.com/search/video?q=s%C6%A1n+nh%C3%A0');
    expect(rows.map((r) => r.comment_id)).toEqual(['102', '101']);
    expect(rows[0]).toMatchObject({ url: 'https://www.tiktok.com/@shop11/video/11', author: 'u102', author_name: 'User 102', video_id: '11', text: '[video 11] comment 102' });
    // Only the fresh video with comments had its comment page fetched, from inside the page.
    expect(page.calls.fetch.map((f) => new URL(f.url, 'https://www.tiktok.com').searchParams.get('aweme_id'))).toEqual(['11']);
  });

  it('scrolls for more result pages until it has its videos or the results end', async () => {
    const page = tiktokPage({
      pages: [
        { status_code: 0, has_more: 1, item_list: [video('1', T0 - 30 * 86_400)] },
        { status_code: 0, has_more: 1, item_list: [video('2', T0)] },
        { status_code: 0, has_more: 0, item_list: [video('3', T0 + 1)] },
        { status_code: 0, has_more: 1, item_list: [video('4', T0 + 2)] },
      ],
      comments: { 2: { status_code: 0, comments: [comment('201', T0)] }, 3: { status_code: 0, comments: [comment('301', T0)] } },
    });
    const rows = await run(page, { q: 'sơn nhà' });
    expect(rows.map((r) => r.video_id).sort()).toEqual(['2', '3']);
  });

  it('cuts the rows to the limit', async () => {
    const page = tiktokPage({
      q: 'a',
      pages: [{ status_code: 0, has_more: 0, item_list: [video('11', T0)] }],
      comments: { 11: { status_code: 0, comments: [comment('101', T0 + 1), comment('102', T0 + 2), comment('103', T0 + 3)] } },
    });
    expect((await run(page, { q: 'a', limit: 2 })).map((r) => r.comment_id)).toEqual(['103', '102']);
  });

  it('gives no rows, not an error, when no video is fresh', async () => {
    const page = tiktokPage({ q: 'a', pages: [{ status_code: 0, has_more: 0, item_list: [video('1', T0 - 30 * 86_400)] }] });
    expect(await run(page, { q: 'a' })).toEqual([]);
  });

  it('skips a video whose comment page fails, and fails when every video does', async () => {
    const pages = [{ status_code: 0, has_more: 0, item_list: [video('1', T0), video('2', T0 + 1)] }];
    const some = tiktokPage({ q: 'a', pages, comments: { 1: () => response('', { status: 200 }), 2: { status_code: 0, comments: [comment('201', T0)] } } });
    expect((await run(some, { q: 'a' })).map((r) => r.comment_id)).toEqual(['201']);

    const all = tiktokPage({ q: 'a', pages, comments: { 1: () => response(''), 2: () => response('') } });
    const err = await rejection(run(all, { q: 'a' }));
    expect(err.code).toBe('COMMAND_EXEC');
  });

  it('asks for a login without a session cookie, on the login page, or when TikTok says the session is gone', async () => {
    const pages = [{ status_code: 0, has_more: 0, item_list: [video('1', T0)] }];
    expect((await rejection(run(tiktokPage({ q: 'a', pages, cookies: [] }), { q: 'a' }))).code).toBe('AUTH_REQUIRED');
    expect((await rejection(run(tiktokPage({ q: 'a', pages, landing: 'https://www.tiktok.com/login?redirect_url=x' }), { q: 'a' }))).code).toBe('AUTH_REQUIRED');
    expect((await rejection(run(tiktokPage({ q: 'a', pages: [{ status_code: 2483 }] }), { q: 'a' }))).code).toBe('AUTH_REQUIRED');
    expect((await rejection(run(tiktokPage({ q: 'a', pages, comments: { 1: { status_code: 2483 } } }), { q: 'a' }))).code).toBe('AUTH_REQUIRED');
  });

  it('fails as broken when the search page loads no answer or an empty one', async () => {
    expect((await rejection(run(tiktokPage({ q: 'a', pages: [] }), { q: 'a' }))).code).toBe('COMMAND_EXEC');
    expect((await rejection(run(tiktokPage({ q: 'a', pages: [''] }), { q: 'a' }))).code).toBe('COMMAND_EXEC');
  });

  it('refuses a bad keyword before opening anything', async () => {
    const page = tiktokPage();
    expect((await rejection(run(page, { q: 'a\nb' }))).code).toBe('ARGUMENT');
    expect((await rejection(run(page, { q: '' }))).code).toBe('ARGUMENT');
    expect(page.calls.goto).toEqual([]);
  });

  it('builds a comment page request for one video id only', () => {
    expect(commentPageScript('7300000000000000001')).toContain('"7300000000000000001"');
    expect(commentPageScript('1"); alert(1); ("')).toContain(JSON.stringify('1"); alert(1); ("'));
  });
});
