import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, it } from 'node:test';
import { checkQuery, commentItems, commentList, MAX_SEARCH_PAGES, parseApi, parseCookieFile, pickVideos, ReadError, redact, searchHasMore, searchVideos, wantsMorePages, type Video } from '../src/parse.ts';

const fixture = (name: string): string => fs.readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const NOW = new Date(1_796_650_000 * 1000);
const codeOf = (fn: () => unknown): string => {
  try {
    fn();
  } catch (err) {
    return err instanceof ReadError ? err.code : 'other';
  }
  return 'none';
};

describe('parseApi', () => {
  it('reads an empty body as EMPTY, never as an empty list', () => {
    assert.equal(codeOf(() => parseApi(200, '')), 'EMPTY');
    assert.equal(codeOf(() => parseApi(200, '  \n')), 'EMPTY');
  });

  it('reads status 2483 as a lost session', () => {
    assert.equal(codeOf(() => parseApi(200, '{"status_code":2483}')), 'NEED_LOGIN');
    assert.equal(codeOf(() => parseApi(200, '{"statusCode":2483}')), 'NEED_LOGIN');
  });

  it('takes 403 with a suicide_prevent notice, and status 0, as success', () => {
    assert.equal(parseApi(200, fixture('search.json')).status_code, 403);
    assert.equal(parseApi(200, '{"status_code":0}').status_code, 0);
  });

  it('reads any other status, HTTP error or bad JSON as UPSTREAM', () => {
    assert.equal(codeOf(() => parseApi(200, '{"status_code":10201}')), 'UPSTREAM');
    assert.equal(codeOf(() => parseApi(200, '{"status_code":403}')), 'UPSTREAM');
    assert.equal(codeOf(() => parseApi(500, '{"status_code":0}')), 'UPSTREAM');
    assert.equal(codeOf(() => parseApi(200, '<html>')), 'UPSTREAM');
  });
});

describe('videos', () => {
  const videos = searchVideos(parseApi(200, fixture('search.json')));

  it('reads both entry shapes and drops entries without a numeric id', () => {
    assert.deepEqual(
      videos.map((v) => v.id),
      ['7300000000000000001', '7300000000000000002', '7300000000000000003', '7300000000000000004'],
    );
    assert.equal(videos[3]!.commentCount, 3);
    assert.equal(videos[0]!.author, 'shop.oto.demo');
  });

  it('keeps videos of the last 7 days that have comments, newest first', () => {
    assert.deepEqual(
      pickVideos(videos, NOW).map((v) => v.id),
      ['7300000000000000004', '7300000000000000001'],
    );
  });

  it('caps the videos read and drops a repeated video', () => {
    const many: Video[] = Array.from({ length: 12 }, (_, i) => ({ id: String(i + 1), author: '', desc: '', createTime: 1_796_640_000 + i, commentCount: 1 }));
    assert.equal(pickVideos([...many, ...many], NOW).length, 8);
    assert.equal(pickVideos(many, NOW, 3)[0]!.id, '12');
  });
});

describe('more result pages', () => {
  const data = parseApi(200, fixture('search.json'));
  const videos = searchVideos(data);
  const fresh: Video[] = Array.from({ length: 8 }, (_, i) => ({ id: String(i + 1), author: '', desc: '', createTime: 1_796_640_000 + i, commentCount: 1 }));
  const state = { pages: 1, videos, hasMore: searchHasMore(data), now: NOW, until: NOW.getTime() + 30_000 };

  it('reads has_more as a number or a boolean', () => {
    assert.equal(searchHasMore(data), true);
    assert.equal(searchHasMore({ has_more: 0 }), false);
    assert.equal(searchHasMore({ has_more: true }), true);
    assert.equal(searchHasMore({}), false);
  });

  it('scrolls on while the results go on, pages and time remain, and the read lacks videos', () => {
    assert.equal(wantsMorePages(state), true);
    assert.equal(wantsMorePages({ ...state, pages: MAX_SEARCH_PAGES - 1 }), true);
  });

  it('stops at the last result, the page cap, the time limit, or once it has a full read of videos', () => {
    assert.equal(wantsMorePages({ ...state, hasMore: false }), false);
    assert.equal(wantsMorePages({ ...state, pages: MAX_SEARCH_PAGES }), false);
    assert.equal(wantsMorePages({ ...state, until: NOW.getTime() }), false);
    assert.equal(wantsMorePages({ ...state, videos: [...videos, ...fresh] }), false);
  });
});

describe('commentItems', () => {
  const video: Video = { id: '7300000000000000001', author: 'shop.oto.demo', desc: 'Phụ kiện ô tô', createTime: 1_796_600_000, commentCount: 3 };

  it('maps a comment to an item and drops comments without an id or a text', () => {
    const items = commentItems(video, commentList(parseApi(200, fixture('comments.json'))));
    assert.deepEqual(items, [
      {
        id: '7300000000000000101',
        videoId: '7300000000000000001',
        videoAuthor: 'shop.oto.demo',
        videoDesc: 'Phụ kiện ô tô',
        author: 'buyer.demo',
        authorName: 'Người Mua',
        text: 'Giá bao nhiêu vậy shop? Ib mình nhé',
        createdAt: new Date(1_796_646_000 * 1000).toISOString(),
      },
    ]);
  });
});

describe('checkQuery', () => {
  it('takes a trimmed keyword of at most 100 characters', () => {
    assert.equal(checkQuery('  phụ kiện ô tô '), 'phụ kiện ô tô');
    assert.equal(checkQuery('ô'.repeat(100)).length, 100);
  });

  it('refuses an empty, too long or control-character keyword', () => {
    for (const q of [null, '', '   ', 'a'.repeat(101), 'a\nb']) assert.equal(codeOf(() => checkQuery(q)), 'BAD_QUERY');
  });
});

describe('cookies', () => {
  const value = 'a1b2c3d4e5f6/+=sess';
  const pairs = parseCookieFile(`cookie: sessionid=${value}; tt_csrf_token=XyZ-123_abc; odd; =nameless; lang=vi`);

  it('reads the pairs of a Cookie header and skips broken ones', () => {
    assert.deepEqual(
      pairs.map((p) => p.name),
      ['sessionid', 'tt_csrf_token', 'lang'],
    );
  });

  it('redacts a value raw, inside JSON and URL-encoded', () => {
    const values = pairs.map((p) => p.value);
    const leaks = [
      `failed: sessionid=${value}; path=/`,
      `cookies: ${JSON.stringify([{ name: 'sessionid', value }])}`,
      `GET /api?x=1&s=${encodeURIComponent(value)}`,
    ];
    for (const text of leaks) {
      const out = redact(text, values);
      assert.ok(!out.includes(value), out);
      assert.ok(!out.includes(encodeURIComponent(value)), out);
      assert.ok(out.includes('[redacted]'), out);
    }
  });

  it('leaves short common values alone', () => {
    assert.equal(redact('lang=vi', ['vi']), 'lang=vi');
  });
});
