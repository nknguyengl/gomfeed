// Why a feed read brought back no posts: not a member, an odd-looking empty page, or really nothing there.
// The real page scripts run against small pages in jsdom, driven by a fake page.
import { describe, expect, it } from 'vitest';
import { groupFeed } from '../group-feed.js';
import { collectPosts, parseCommentCount } from '../facebook-post-extract.js';
import { homeFeed as facebookHome } from '../home-feed-facebook.js';
import { __test__ as reddit } from '../home-feed-reddit.js';
import { __test__ as threads } from '../home-feed-threads.js';
import { __test__ as instagram } from '../explore-feed-instagram.js';
import { fakePage, makeDom, rejection } from './page-fakes.js';

const GROUP = 'https://www.facebook.com/groups/phongtro/';

/** A page whose timers fire at once and whose elements have a size unless they are inside [hidden]. */
function pageOf(html, url = GROUP) {
  const dom = makeDom(`<body>${html}</body>`, url);
  const w = dom.window;
  Object.defineProperty(w.HTMLElement.prototype, 'innerText', {
    get() {
      return this.textContent;
    },
  });
  w.HTMLElement.prototype.getBoundingClientRect = function () {
    const size = this.closest('[hidden]') ? 0 : 10;
    return { width: size, height: size };
  };
  w.scrollTo = () => {};
  w.setTimeout = (fn) => setImmediate(fn);
  return fakePage(dom);
}

const post = (id, body) => `<div role="article"><div aria-label="Actions for this post"></div><a href="${GROUP}posts/${id}/">3h</a>${body}</div>`;
const group = (html) => rejection(groupFeed(pageOf(html), { group: 'phongtro', limit: 10 }));

describe('facebook group-feed with no posts', () => {
  it('says the account is not a member', async () => {
    const err = await group('<div role="main"><h1>Phòng trọ</h1><div role="button">Tham gia nhóm</div></div>');
    expect([err.code, err.exitCode]).toEqual(['SC_NOT_MEMBER', 66]);
  });

  it('calls a page whose feed never showed suspicious', async () => {
    const err = await group('<div role="main"><h1>Phòng trọ</h1></div>');
    expect([err.code, err.exitCode]).toEqual(['SC_SUSPECT_EMPTY', 66]);
  });

  it('does not take a member of a private group for a stranger while the feed is slow', async () => {
    const err = await group('<div role="main"><h1>Phòng trọ</h1><span>Nhóm Riêng tư · 12K thành viên</span><div role="button">Đã tham gia</div><div role="progressbar"></div></div>');
    expect(err.code).toBe('SC_SUSPECT_EMPTY');
  });

  it('calls a feed still loading when the wait ended suspicious', async () => {
    const err = await group('<div role="main"><div role="feed"><div role="progressbar"></div></div></div>');
    expect(err.code).toBe('SC_SUSPECT_EMPTY');
  });

  it('calls post frames it cannot read suspicious', async () => {
    const err = await group('<div role="main"><div role="feed"><div role="article"><div aria-label="Actions for this post"></div><p>Cho thuê phòng</p></div></div></div>');
    expect(err.code).toBe('SC_SUSPECT_EMPTY');
  });

  it('keeps a feed that showed and holds no post an ordinary empty read', async () => {
    const err = await group('<div role="main"><div role="feed"></div></div>');
    expect([err.code, err.exitCode]).toEqual(['EMPTY_RESULT', 66]);
  });

  it('keeps a group of photos without words an ordinary empty read', async () => {
    const err = await group(`<div role="main"><div role="feed">${post(1, '<img>')}${post(2, '<img>')}</div></div>`);
    expect(err.code).toBe('EMPTY_RESULT');
  });

  it('keeps a group of photos an ordinary empty read while its feed loads more', async () => {
    const err = await group(`<div role="main"><div role="feed">${post(1, '<img>')}${post(2, '<img>')}<div role="progressbar"></div></div></div>`);
    expect(err.code).toBe('EMPTY_RESULT');
  });

  it('ignores a loading mark outside the feed, or one that is hidden', async () => {
    const err = await group('<div role="banner"><div role="progressbar"></div></div><div role="main"><div role="feed"><div hidden><div role="progressbar"></div></div></div></div>');
    expect(err.code).toBe('EMPTY_RESULT');
  });

  it('still returns the posts it can read', async () => {
    const page = pageOf(`<div role="main"><div role="feed">${post(1, '<div data-ad-preview="message">Cần tìm phòng trọ quận 7</div>')}</div></div>`);
    await expect(groupFeed(page, { group: 'phongtro', limit: 1 })).resolves.toMatchObject([{ id: '1', text: 'Cần tìm phòng trọ quận 7' }]);
  });

  it('reads the comment counter of each post, never one from its words, and null when there is none', async () => {
    const message = (text) => `<div data-ad-preview="message"><span>${text}</span></div>`;
    const page = pageOf(
      `<div role="main"><div role="feed">${post(1, `${message('Cần thợ')}<div role="button"><span>1,2K bình luận</span></div>`)}${post(2, `${message('99 bình luận')}<a>Like</a>`)}${post(3, `${message('Tìm nhà')}<div role="button" aria-label="7 comments">7</div>`)}</div></div>`,
    );
    const rows = await groupFeed(page, { group: 'phongtro', limit: 3 });
    expect(rows.map((r) => r.comments)).toEqual([1200, null, 7]);
  });
});

describe('facebook comment counter', () => {
  it('reads both languages and short forms', () => {
    const read = (texts) => texts.map(parseCommentCount);
    expect(read(['12 bình luận', '1 comment', '1,234 comments', '1.234 bình luận', '1,2K bình luận', '1.2K comments', '3 nghìn bình luận', '1,5 triệu bình luận'])).toEqual([12, 1, 1234, 1234, 1200, 1200, 3000, 1_500_000]);
    expect(read(['0 comments'])).toEqual([0]);
  });

  it('takes nothing else for a count', () => {
    for (const text of ['Bình luận', 'Comment', 'View 3 more comments', '12 lượt chia sẻ', '12', 'có 5 bình luận hay', '1,2 bình luận', '']) expect(parseCommentCount(text), text).toBeNull();
  });

  it('keeps the newest number a later look at the same post showed', async () => {
    const row = { url: 'u', author: 'a', text: 't', posted_at: null };
    const looks = [[{ ...row, comments: null }], [{ ...row, comments: 4 }], [{ ...row, comments: 9 }], [{ ...row, comments: null }]];
    let size = 0;
    const page = {
      goto: async () => {},
      evaluate: async (script) => (script.includes('const limit =') ? { status: 'ok', rows: looks.shift() ?? [], pending: [], diagnostics: { containers: 1 } } : ++size),
    };
    expect((await collectPosts(page, { url: 'x', limit: 5, maxRounds: 4 })).rows).toEqual([{ ...row, comments: 9 }]);
  });
});

describe('home feeds with no posts', () => {
  it('facebook: suspicious when nothing rendered, ordinary when every frame is an ad', async () => {
    const empty = await rejection(facebookHome(pageOf('<div role="main"></div>', 'https://www.facebook.com/'), { limit: 5 }));
    expect(empty.code).toBe('SC_SUSPECT_EMPTY');
    const ad = '<div role="article"><div aria-label="Actions for this post"></div><a href="?x" data-sc-ts="0" data-sc-unresolved="2">Sponsored</a></div>';
    const ads = await rejection(facebookHome(pageOf(`<div role="main"><div role="feed">${ad}</div></div>`, 'https://www.facebook.com/'), { limit: 5 }));
    expect(ads.code).toBe('EMPTY_RESULT');
  });

  it('threads: always suspicious, its feed is never legitimately empty', async () => {
    const err = await rejection(threads.homeFeed(pageOf('<main></main>', 'https://www.threads.com/'), { limit: 5 }));
    expect([err.code, err.exitCode]).toEqual(['SC_SUSPECT_EMPTY', 66]);
  });

  it('instagram: always suspicious, Explore is never legitimately empty', async () => {
    const err = await rejection(instagram.exploreFeed(pageOf('<main></main>', 'https://www.instagram.com/explore/'), { limit: 5, details: 0 }));
    expect([err.code, err.exitCode]).toEqual(['SC_SUSPECT_EMPTY', 66]);
  });

  it('reddit: suspicious when nothing rendered or a post cannot be read, ordinary when there are only ads', async () => {
    const read = async (html) => (await rejection(reddit.homeFeed(pageOf(html, 'https://www.reddit.com/'), { limit: 5 }))).code;
    expect(await read('<main></main>')).toBe('SC_SUSPECT_EMPTY');
    expect(await read('<shreddit-post></shreddit-post>')).toBe('SC_SUSPECT_EMPTY');
    expect(await read('<shreddit-ad-post><shreddit-post promoted></shreddit-post></shreddit-ad-post>')).toBe('EMPTY_RESULT');
  });
});
