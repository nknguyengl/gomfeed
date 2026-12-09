// DOM tests for the reply readers: the real page scripts run against HTML fixtures in jsdom, driven by a
// fake page. Nothing here touches a browser, and nothing may ever submit.
import { describe, expect, it } from 'vitest';
import { __test__ as fb } from '../facebook-comment-replies.js';
import { __test__ as th } from '../threads-comment-replies.js';
import { clipText } from '../write-plugin-helpers.js';
import { fakePage, fixture, makeDom, rejection } from './page-fakes.js';

const FB_POST = 'https://www.facebook.com/groups/itjobs/posts/123456/';
const FB_COMMENT = `${FB_POST}?comment_id=111`;
const fbArgs = (over = {}) => ({ url: FB_POST, 'comment-url': FB_COMMENT, text: 'Mình quan tâm, inbox nhé', account: '100001', ...over });

const TH_POST = 'https://www.threads.com/@someone/post/DgTarget1';
const TH_COMMENT = 'https://www.threads.com/@alice.dev/post/DgMine9';
const thArgs = (over = {}) => ({ url: TH_POST, 'comment-url': TH_COMMENT, text: 'Thử Rustlings nhé', account: 'alice.dev', ...over });

/** Runs a reader and checks it never submitted, typed or screenshotted anything. */
async function read(fn, page, args) {
  const rows = await fn(page, args);
  expect(page.calls.submits + page.calls.enter + page.calls.fill.length + page.calls.screenshot.length).toBe(0);
  return rows;
}

describe('facebook comment-replies', () => {
  it('takes only a single-post comment link with a numeric comment_id', () => {
    expect(fb.parseCommentUrl('https://m.facebook.com/groups/itjobs/posts/123456/?comment_id=111')).toEqual({ url: FB_COMMENT, commentId: '111' });
    for (const bad of [FB_POST, `${FB_POST}?comment_id=abc`, `${FB_COMMENT}&reply_comment_id=5`, 'https://evil.com/groups/a/posts/1?comment_id=1']) {
      expect(() => fb.parseCommentUrl(bad)).toThrow();
    }
  });

  it('lists the replies of comment C only, without the account own reply, ids from reply_comment_id', async () => {
    const page = fakePage(makeDom(fixture('facebook-comment-thread.html'), FB_COMMENT));
    const [row] = await read(fb.facebookCommentReplies, page, fbArgs());
    expect(page.calls.goto).toEqual([FB_COMMENT]);
    expect(row).toEqual({
      state: 'ok',
      complete: true,
      replies: [
        {
          nativeId: '501',
          author: 'Lan Tran',
          authorUrl: 'https://www.facebook.com/profile.php?id=100002',
          text: 'Bạn gửi CV qua mail nhé',
          url: 'https://www.facebook.com/groups/itjobs/posts/123456/?comment_id=111&reply_comment_id=501&__cft__=y',
          publishedAt: null,
        },
        {
          nativeId: '502',
          author: 'Minh Le',
          authorUrl: 'https://www.facebook.com/minh.le.9',
          text: 'Mình cũng đang tìm, Lan Tran ơi chỉ mình với',
          url: 'https://www.facebook.com/groups/itjobs/posts/123456/?comment_id=111&reply_comment_id=502',
          publishedAt: null,
        },
      ],
    });
  });

  it('expands "View N replies" and "See more" before reading', async () => {
    const html = fixture('facebook-comment-thread.html').replace('<div id="replies-111">', '<div role="button" id="more">View 3 replies</div><div id="replies-111">');
    const dom = makeDom(html, FB_COMMENT);
    const doc = dom.window.document;
    const thread = doc.getElementById('replies-111');
    const shown = thread.innerHTML;
    thread.innerHTML = '';
    doc.getElementById('more').addEventListener('click', () => {
      doc.getElementById('more').remove();
      thread.innerHTML = shown;
      const lan = thread.querySelector('[dir="auto"]');
      lan.innerHTML = 'Bạn gửi CV… <div role="button" id="see-more">See more</div>';
      doc.getElementById('see-more').addEventListener('click', () => {
        lan.textContent = 'Bạn gửi CV qua mail nhé, mình chuyển cho HR';
      });
    });
    const [row] = await read(fb.facebookCommentReplies, fakePage(dom), fbArgs());
    expect(row.state).toBe('ok');
    expect(row.replies.map((r) => [r.nativeId, r.text])).toEqual([
      ['501', 'Bạn gửi CV qua mail nhé, mình chuyển cho HR'],
      ['502', 'Mình cũng đang tìm, Lan Tran ơi chỉ mình với'],
    ]);
  });

  it('says comment_missing only after reading every comment', async () => {
    const page = fakePage(makeDom(fixture('facebook-comment-thread.html'), `${FB_POST}?comment_id=999`));
    const [row] = await read(fb.facebookCommentReplies, page, fbArgs({ 'comment-url': `${FB_POST}?comment_id=999` }));
    expect(row).toEqual({ state: 'comment_missing', complete: true, replies: [] });
  });

  it('fails instead of saying comment_missing while replies stay unloaded or the page keeps loading', async () => {
    const stuck = fixture('facebook-comment-thread.html').replace('<div id="replies-111">', '<div role="button">View 3 replies</div><div id="replies-111">');
    const missing = fbArgs({ 'comment-url': `${FB_POST}?comment_id=999` });
    expect((await rejection(fb.facebookCommentReplies(fakePage(makeDom(stuck, FB_COMMENT)), missing))).code).toBe('SC_UPSTREAM_BROKEN');
    const loading = fixture('facebook-comment-thread.html').replace('<div id="comments">', '<div role="progressbar"></div><div id="comments">');
    expect((await rejection(fb.facebookCommentReplies(fakePage(makeDom(loading, FB_COMMENT)), missing))).code).toBe('SC_NOT_FOUND');
  });

  it('says post_missing when the post itself is gone', async () => {
    const page = fakePage(makeDom('<div role="main">This content isn\'t available right now</div>', FB_COMMENT));
    const [row] = await read(fb.facebookCommentReplies, page, fbArgs());
    expect(row).toEqual({ state: 'post_missing', complete: true, replies: [] });
  });

  it('a post sharing deleted content shows the notice inside the post: it is read, not post_missing', async () => {
    const shared = fixture('facebook-comment-thread.html').replace(
      '<div data-ad-preview="message">Cần tìm dev Node.js remote</div>',
      '<div data-ad-preview="message">Cần tìm dev Node.js remote</div><div>This content isn\'t available right now</div>',
    );
    const [row] = await read(fb.facebookCommentReplies, fakePage(makeDom(shared, FB_COMMENT)), fbArgs());
    expect(row.state).toBe('ok');
    expect(row.replies.map((r) => r.nativeId)).toEqual(['501', '502']);
    // No post container at all, and the notice only inside an article: not proof the post is gone.
    const unplaced = '<div role="article" aria-label="Shared">This content isn\'t available right now</div>';
    expect((await rejection(fb.facebookCommentReplies(fakePage(makeDom(unplaced, FB_COMMENT)), fbArgs()))).code).toBe('SC_NOT_FOUND');
  });

  it('once C is shown, expands only C own thread and stops, whatever the rest of the post still hides', async () => {
    const reply504 =
      '<div role="article" aria-label="Reply by Hai Do 5 minutes ago"><a href="/groups/itjobs/user/100005/">Hai Do</a><div dir="auto">Mình nữa</div><a href="/groups/itjobs/posts/123456/?comment_id=111&amp;reply_comment_id=504">5m</a></div>';
    const html = fixture('facebook-comment-thread.html')
      // Hidden comments before C (the first control in the post), a hidden reply in C's thread, and more elsewhere.
      .replace('<div id="comments">', '<div id="comments">\n<div role="button" id="previous-comments">View previous comments</div>')
      .replace('</div>\n    <div role="article" aria-label="Comment by Hoa Pham', '<div role="button" id="c-replies">View 1 more reply</div></div>\n    <div role="article" aria-label="Comment by Hoa Pham')
      .replace('<div id="replies-222">', '<div role="button" id="other-replies">View 5 replies</div><div id="replies-222">')
      .replace('</div>\n</div>\n</body>', '</div>\n<div role="button" id="more-comments">View more comments</div>\n</div>\n</body>');
    const dom = makeDom(html, FB_COMMENT);
    const doc = dom.window.document;
    const clicked = [];
    for (const id of ['previous-comments', 'c-replies', 'other-replies', 'more-comments']) {
      doc.getElementById(id).addEventListener('click', () => clicked.push(id));
    }
    doc.getElementById('c-replies').addEventListener('click', () => doc.getElementById('c-replies').insertAdjacentHTML('beforebegin', reply504));
    doc.getElementById('c-replies').addEventListener('click', () => doc.getElementById('c-replies').remove());
    const [row] = await read(fb.facebookCommentReplies, fakePage(dom), fbArgs());
    expect(row).toMatchObject({ state: 'ok', complete: true });
    expect(row.replies.map((r) => r.nativeId)).toEqual(['501', '502', '504']);
    expect(clicked).toEqual(['c-replies']);
  });

  it('leaves out the account own reply by username when the hub handle is a username', async () => {
    const html = fixture('facebook-comment-thread.html').replace(
      '<a href="/groups/itjobs/user/100001/">Alice Tran</a><div dir="auto">Cảm ơn bạn</div>',
      '<a href="/alice.tran">Alice Tran</a><div dir="auto">Cảm ơn bạn</div>',
    );
    const [row] = await read(fb.facebookCommentReplies, fakePage(makeDom(html, FB_COMMENT)), fbArgs({ account: 'Alice.Tran' }));
    expect(row.replies.map((r) => r.nativeId)).toEqual(['501', '502']);
  });

  it('a username handle whose login shows only a user id is refused before anything is read, so an own reply is never reported', async () => {
    const html = fixture('facebook-comment-thread.html').replace(
      '<a href="/groups/itjobs/user/100001/">Alice Tran</a><div dir="auto">Cảm ơn bạn</div>',
      '<a href="/alice.tran">Alice Tran</a><div dir="auto">Cảm ơn bạn</div>',
    );
    // The username lookup of the logged-in account fails: only the c_user id is known.
    const page = fakePage(makeDom(html, FB_COMMENT, { profileUrl: null }));
    expect((await rejection(fb.facebookCommentReplies(page, fbArgs({ account: 'alice.tran' })))).code).toBe('SC_NEED_LOGIN');
  });

  it('cuts text between code points and drops NUL, so the row always fits the contract', async () => {
    const dom = makeDom(fixture('facebook-comment-thread.html'), FB_COMMENT);
    dom.window.document.querySelector('#replies-111 [dir="auto"]').textContent = `a\u0000${'y'.repeat(4998)}😀`;
    const [row] = await read(fb.facebookCommentReplies, fakePage(dom), fbArgs());
    expect(row.replies[0].text).toBe(`a${'y'.repeat(4998)}`);
    expect(clipText('ab😀c', 3)).toBe('ab');
    expect(clipText('ab😀c', 4)).toBe('ab😀');
    expect(clipText('a\uD800b', 9)).toBe('a\uFFFDb');
  });

  it('past 100 replies keeps the newest 100 and says the list is not whole', async () => {
    const many = Array.from(
      { length: 105 },
      (_, i) =>
        `<div role="article" aria-label="Reply by Lan Tran 1 hour ago"><a href="/groups/itjobs/user/100002/">Lan Tran</a><div dir="auto">số ${i}</div><a href="/groups/itjobs/posts/123456/?comment_id=111&amp;reply_comment_id=${7000 + i}">1h</a></div>`,
    ).join('');
    const html = fixture('facebook-comment-thread.html').replace('<div id="replies-111">', `<div id="replies-111">${many}`);
    const [row] = await read(fb.facebookCommentReplies, fakePage(makeDom(html, FB_COMMENT)), fbArgs());
    expect(row.complete).toBe(false);
    expect(row.replies).toHaveLength(100);
    // 105 + Lan + Minh = 107 replies from others, oldest first: the first seven are dropped.
    expect(row.replies[0].nativeId).toBe('7007');
    expect(row.replies.at(-1).nativeId).toBe('502');
  });

  it('refuses another logged-in account, a login page and a bad argument', async () => {
    const wrong = fakePage(makeDom(fixture('facebook-comment-thread.html'), FB_COMMENT), { cookies: [{ name: 'c_user', value: '100009' }] });
    expect((await rejection(fb.facebookCommentReplies(wrong, fbArgs()))).code).toBe('SC_FORBIDDEN');
    const login = fakePage(makeDom('<form id="login_form"><input name="pass"></form>', FB_COMMENT));
    expect((await rejection(fb.facebookCommentReplies(login, fbArgs()))).code).toBe('SC_NEED_LOGIN');
    const page = fakePage(makeDom(fixture('facebook-comment-thread.html'), FB_COMMENT));
    expect((await rejection(fb.facebookCommentReplies(page, fbArgs({ 'comment-url': FB_POST })))).code).toBe('SC_BAD_INPUT');
    expect(page.calls.goto).toEqual([]);
  });
});

describe('threads comment-replies', () => {
  it('lists the posts after ours, without the post replied to and without the account own posts', async () => {
    const page = fakePage(makeDom(fixture('threads-comment-thread.html'), TH_COMMENT));
    const [row] = await read(th.threadsCommentReplies, page, thArgs());
    expect(page.calls.goto).toEqual([TH_COMMENT]);
    expect(row).toEqual({
      state: 'ok',
      complete: true,
      replies: [
        {
          nativeId: 'DgReply2',
          author: 'other',
          authorUrl: 'https://www.threads.com/@other',
          text: 'Cảm ơn, để mình thử',
          url: 'https://www.threads.com/@other/post/DgReply2',
          publishedAt: '2026-11-25T03:00:00.000Z',
        },
        {
          nativeId: 'DgReply3',
          author: 'third.one',
          authorUrl: 'https://www.threads.com/@third.one',
          text: 'Có bản tiếng Việt không?',
          url: 'https://www.threads.com/@third.one/post/DgReply3',
          publishedAt: '2026-11-25T05:00:00.000Z',
        },
      ],
    });
  });

  it('says comment_missing when the page of our post is not available', async () => {
    const page = fakePage(makeDom("<main>Sorry, this page isn't available.</main>", TH_COMMENT));
    const [row] = await read(th.threadsCommentReplies, page, thArgs());
    expect(row).toEqual({ state: 'comment_missing', complete: true, replies: [] });
  });

  it('fails instead of answering while the list never reaches its end or keeps loading', async () => {
    const endless = makeDom(fixture('threads-comment-thread.html'), TH_COMMENT);
    Object.defineProperty(endless.window, 'innerHeight', { value: 0, configurable: true });
    Object.defineProperty(endless.window.document.documentElement, 'scrollHeight', { value: 99999, configurable: true });
    expect((await rejection(th.threadsCommentReplies(fakePage(endless), thArgs()))).code).toBe('SC_UPSTREAM_BROKEN');
    const loading = makeDom(fixture('threads-comment-thread.html').replace('</main>', '<div role="progressbar"></div></main>'), TH_COMMENT);
    expect((await rejection(th.threadsCommentReplies(fakePage(loading), thArgs()))).code).toBe('SC_NOT_FOUND');
  });

  it('past 100 replies keeps the newest 100 and says the list is not whole', async () => {
    const many = Array.from(
      { length: 105 },
      (_, i) =>
        `<div data-pressable-container="true"><a href="/@fan${i}">fan${i}</a><a href="/@fan${i}/post/DgFan${i}"><time datetime="2026-11-25T06:00:00.000Z">17h</time></a><span dir="auto">số ${i}</span></div>`,
    ).join('');
    const html = fixture('threads-comment-thread.html').replace('</main>', `${many}</main>`);
    const [row] = await read(th.threadsCommentReplies, fakePage(makeDom(html, TH_COMMENT)), thArgs());
    expect(row.complete).toBe(false);
    expect(row.replies).toHaveLength(100);
    // 2 + 105 replies from others, oldest first: the first seven are dropped.
    expect(row.replies[0].nativeId).toBe('DgFan5');
    expect(row.replies.at(-1).nativeId).toBe('DgFan104');
  });

  it('refuses another logged-in account and a comment link that is not a post', async () => {
    const page = fakePage(makeDom(fixture('threads-comment-thread.html'), TH_COMMENT));
    expect((await rejection(th.threadsCommentReplies(page, thArgs({ account: 'someone.else' })))).code).toBe('SC_FORBIDDEN');
    expect((await rejection(th.threadsCommentReplies(page, thArgs({ 'comment-url': 'https://www.threads.com/@alice.dev' })))).code).toBe('SC_BAD_INPUT');
  });
});
