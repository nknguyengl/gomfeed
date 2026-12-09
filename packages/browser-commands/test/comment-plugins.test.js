// DOM tests for the comment commands: the real page scripts run against HTML fixtures in jsdom, driven by a
// fake page whose evaluate() executes inside the fixture window. Nothing here touches a browser.
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ArgumentError } from '../errors.js';
import { __test__ as fb } from '../facebook-comment.js';
import { __test__ as th } from '../threads-reply.js';
import { __test__ as ig } from '../instagram-comment.js';
import { normalizeText, notPosted, sameAccount, textMatches } from '../write-plugin-helpers.js';
import { fakePage, fixture, makeDom, rejection } from './page-fakes.js';

/** A fresh folder per test, as the agent gives each job; `armed` is where the marker would go. */
function jobDir() {
  const dir = mkdtempSync(join(tmpdir(), 'sc-plugin-test-'));
  return { dir, armed: join(dir, 'armed-key') };
}

const FB_URL = 'https://www.facebook.com/groups/itjobs/posts/123456/';
const TH_URL = 'https://www.threads.com/@someone/post/DgTarget1';
const IG_URL = 'https://www.instagram.com/p/DAbCdEfGhIj/';
const fbArgs = (over = {}) => ({ url: FB_URL, text: 'Mình quan tâm, inbox nhé', account: '100001', 'screenshot-dir': undefined, ...over });

/** --execute arguments with a fresh armed-marker path; returns the args and the marker path. */
function executing(args) {
  const { dir, armed } = jobDir();
  return { args: { ...args, execute: true, 'armed-file': armed, 'screenshot-dir': dir }, armed };
}

/** When the send button is clicked, the page renders the new comment as Facebook does. */
function fbPostsOnSend(dom, authorHref = '/groups/itjobs/user/100001/') {
  const doc = dom.window.document;
  doc.getElementById('send').addEventListener('click', () => {
    const text = doc.querySelector('[data-sc-composer]').textContent;
    const art = doc.createElement('div');
    art.setAttribute('role', 'article');
    art.setAttribute('aria-label', 'Comment by Alice Tran a few seconds ago');
    art.innerHTML = `<a href="${authorHref}">Alice Tran</a><span></span><a href="/groups/itjobs/posts/123456/?comment_id=999">now</a>`;
    art.querySelector('span').textContent = text;
    doc.getElementById('comments').appendChild(art);
  });
}

describe('shared helpers', () => {
  it('compares handles without case, "@" or "u/", and accepts a truncated shown text', () => {
    expect(sameAccount('@Alice.Dev', 'alice.dev')).toBe(true);
    expect(sameAccount('u/Someone', 'someone')).toBe(true);
    expect(sameAccount('alice', 'kai2')).toBe(false);
    expect(textMatches('Lan Tran Mình quan tâm, inbox nhé 3h', 'Mình quan tâm, inbox nhé')).toBe(true);
    expect(textMatches('Hoàn toàn khác', 'Mình quan tâm')).toBe(false);
  });

  it('ignores the Unicode form and invisible marks when comparing text', () => {
    expect(normalizeText('Việt​  Nam')).toBe(normalizeText('Việt Nam'));
  });

  it('turns any failure before the submit into an SC_ code', () => {
    expect(notPosted(new ArgumentError('bad')).code).toBe('SC_BAD_INPUT');
    expect(notPosted(new Error('boom')).code).toBe('SC_UPSTREAM_BROKEN');
  });
});

describe('facebook post-comment', () => {
  it('accepts single-post links and rejects anything else', () => {
    expect(fb.parsePostUrl('https://m.facebook.com/groups/itjobs/permalink/1/')).toBe('https://www.facebook.com/groups/itjobs/permalink/1/');
    expect(fb.parsePostUrl('https://www.facebook.com/story.php?story_fbid=1&id=2')).toContain('story_fbid=1');
    expect(() => fb.parsePostUrl('https://www.facebook.com/groups/itjobs/')).toThrow(ArgumentError);
    expect(() => fb.parsePostUrl('https://evil.com/groups/a/posts/1')).toThrow(ArgumentError);
  });

  it('takes the account as a user id or a username, never a display name', () => {
    expect(fb.parseAccount('100001')).toEqual({ id: '100001', vanity: undefined });
    expect(fb.parseAccount('Alice.Tran')).toEqual({ id: undefined, vanity: 'alice.tran' });
    expect(() => fb.parseAccount('Alice Tran')).toThrow(ArgumentError);
  });

  it('dry-run fills, screenshots only the post and clears, without ever submitting', async () => {
    const dom = makeDom(fixture('facebook-post.html'), FB_URL);
    fbPostsOnSend(dom);
    const page = fakePage(dom);
    const [row] = await fb.facebookPostComment(page, fbArgs());
    expect(row).toMatchObject({ status: 'dry-run', post_url: FB_URL, account: '100001', comment_url: null });
    expect(page.calls.submits).toBe(0);
    expect(page.calls.enter).toBe(0);
    expect(page.calls.screenshot).toHaveLength(1);
    expect(page.calls.masked).toEqual([true]);
    expect(dom.window.document.getElementById('sc-shot-mask')).toBeNull();
    expect(dom.window.document.querySelectorAll('[aria-label^="Comment by Alice"]')).toHaveLength(0);
    expect(dom.window.document.querySelector('[aria-label="Comment as Alice Tran"]').textContent).toBe('');
  });

  it('accepts the account by username when the profile resolves to it', async () => {
    const page = fakePage(makeDom(fixture('facebook-post.html'), FB_URL));
    const [row] = await fb.facebookPostComment(page, fbArgs({ account: 'alice.tran' }));
    expect(row.status).toBe('dry-run');
  });

  it('--execute writes the armed marker, submits exactly once and returns the comment URL seen on the page', async () => {
    const dom = makeDom(fixture('facebook-post.html'), FB_URL);
    fbPostsOnSend(dom);
    const page = fakePage(dom);
    const { args, armed } = executing(fbArgs());
    const [row] = await fb.facebookPostComment(page, args);
    expect(page.calls.submits).toBe(1);
    expect(page.calls.enter).toBe(0);
    expect(existsSync(armed)).toBe(true);
    expect(row).toMatchObject({ status: 'posted', comment_url: 'https://www.facebook.com/groups/itjobs/posts/123456/?comment_id=999' });
    expect(page.calls.screenshot).toHaveLength(2);
    expect(page.calls.masked).toEqual([true, true]);
  });

  it('prefers the comment URL from the captured create response', async () => {
    const dom = makeDom(fixture('facebook-post.html'), FB_URL);
    fbPostsOnSend(dom);
    const preview = '{"data":{"comment_create":{"feedback_comment_edge":{"node":{"url":"https:\\/\\/www.facebook.com\\/groups\\/itjobs\\/posts\\/123456\\/?comment_id=777"}}}}}';
    const page = fakePage(dom, { capture: [{ url: 'https://www.facebook.com/api/graphql/', responsePreview: preview }] });
    const { args } = executing(fbArgs());
    const [row] = await fb.facebookPostComment(page, args);
    expect(row.comment_url).toBe('https://www.facebook.com/groups/itjobs/posts/123456/?comment_id=777');
  });

  it('refuses --execute without an armed marker path, and an already existing marker, before submitting', async () => {
    const noMarker = fakePage(makeDom(fixture('facebook-post.html'), FB_URL));
    expect((await rejection(fb.facebookPostComment(noMarker, fbArgs({ execute: true })))).code).toBe('SC_BAD_INPUT');
    const stale = fakePage(makeDom(fixture('facebook-post.html'), FB_URL));
    const { args, armed } = executing(fbArgs());
    writeFileSync(armed, 'left over');
    expect((await rejection(fb.facebookPostComment(stale, args))).code).toBe('SC_UPSTREAM_BROKEN');
    expect(noMarker.calls.submits + stale.calls.submits).toBe(0);
  });

  it('refuses to submit when the page cannot run a script exactly once, without arming', async () => {
    const dom = makeDom(fixture('facebook-post.html'), FB_URL);
    fbPostsOnSend(dom);
    const page = fakePage(dom);
    delete page.evaluateOnce;
    const { args, armed } = executing(fbArgs());
    expect((await rejection(fb.facebookPostComment(page, args))).code).toBe('SC_UPSTREAM_BROKEN');
    expect(existsSync(armed)).toBe(false);
    expect(dom.window.document.querySelectorAll('[aria-label^="Comment by Alice"]')).toHaveLength(0);
  });

  it('refuses text with a line break before typing anything', async () => {
    for (const text of ['dòng một\ndòng hai', 'a\r\nb', 'a b']) {
      const page = fakePage(makeDom(fixture('facebook-post.html'), FB_URL));
      const { args } = executing(fbArgs({ text }));
      expect((await rejection(fb.facebookPostComment(page, args))).code).toBe('SC_BAD_INPUT');
      expect(page.calls.fill).toHaveLength(0);
      expect(page.calls.submits).toBe(0);
    }
  });

  it('refuses another logged-in account with SC_FORBIDDEN and never fills', async () => {
    for (const account of ['100009', 'someone.else']) {
      const page = fakePage(makeDom(fixture('facebook-post.html'), FB_URL));
      const { args } = executing(fbArgs({ account }));
      expect((await rejection(fb.facebookPostComment(page, args))).code).toBe('SC_FORBIDDEN');
      expect(page.calls.submits + page.calls.enter).toBe(0);
      expect(page.calls.fill).toHaveLength(0);
    }
  });

  it('says NEED_LOGIN when the logged-in account cannot be told', async () => {
    const noCookie = fakePage(makeDom(fixture('facebook-post.html'), FB_URL), { cookies: [] });
    expect((await rejection(fb.facebookPostComment(noCookie, executing(fbArgs()).args))).code).toBe('SC_NEED_LOGIN');
    const noUsername = fakePage(makeDom(fixture('facebook-post.html'), FB_URL, { profileUrl: null }));
    expect((await rejection(fb.facebookPostComment(noUsername, executing(fbArgs({ account: 'alice.tran' })).args))).code).toBe('SC_NEED_LOGIN');
    expect(noCookie.calls.fill.length + noUsername.calls.fill.length).toBe(0);
  });

  it('refuses a second comment by the account, found by id or by username, with SC_DUPLICATE', async () => {
    const byId = fixture('facebook-post.html').replace('/groups/itjobs/user/100002/', '/groups/itjobs/user/100001/');
    const byName = fixture('facebook-post.html').replace('/minh.le.9?comment_id=222', '/alice.tran?comment_id=222');
    for (const html of [byId, byName]) {
      const page = fakePage(makeDom(html, FB_URL));
      expect((await rejection(fb.facebookPostComment(page, executing(fbArgs()).args))).code).toBe('SC_DUPLICATE');
      expect(page.calls.submits).toBe(0);
    }
  });

  it('refuses when a comment author cannot be identified', async () => {
    const html = fixture('facebook-post.html').replace('<a href="/minh.le.9?comment_id=222">Minh Le</a>', '');
    const page = fakePage(makeDom(html, FB_URL));
    expect((await rejection(fb.facebookPostComment(page, executing(fbArgs()).args))).code).toBe('SC_UPSTREAM_BROKEN');
    expect(page.calls.submits).toBe(0);
  });

  it('maps the login page, a checkpoint, a removed post and an ambiguous page to not-posted codes', async () => {
    const login = makeDom('<form id="login_form"><input name="pass"></form>', 'https://www.facebook.com/login/');
    expect((await rejection(fb.facebookPostComment(fakePage(login), fbArgs()))).code).toBe('SC_NEED_LOGIN');
    const checkpoint = makeDom('<div>Confirm your identity</div>', 'https://www.facebook.com/checkpoint/123');
    expect((await rejection(fb.facebookPostComment(fakePage(checkpoint), fbArgs()))).code).toBe('SC_CHECKPOINT');
    const gone = makeDom('<div role="main">This content isn\'t available right now</div>', FB_URL);
    expect((await rejection(fb.facebookPostComment(fakePage(gone), fbArgs()))).code).toBe('SC_NOT_FOUND');
    const two = makeDom(fixture('facebook-post.html').replace('</body>', '<div role="main"><div role="article">another</div></div></body>'), FB_URL);
    const twoPage = fakePage(two);
    expect((await rejection(fb.facebookPostComment(twoPage, fbArgs()))).code).toBe('SC_NOT_FOUND');
    expect(twoPage.calls.fill).toHaveLength(0);
  });

  it('a submit that throws or answers nothing is SC_WRITE_UNKNOWN, armed and never retried', async () => {
    for (const answer of [() => Promise.reject(new Error('target navigated')), () => Promise.resolve(null)]) {
      const page = fakePage(makeDom(fixture('facebook-post.html'), FB_URL));
      page.evaluateOnce = async () => {
        page.calls.submits++;
        return answer();
      };
      const { args, armed } = executing(fbArgs());
      const err = await rejection(fb.facebookPostComment(page, args));
      expect(err.code).toBe('SC_WRITE_UNKNOWN');
      expect(page.calls.submits).toBe(1);
      expect(existsSync(armed)).toBe(true);
    }
  });
});

describe('facebook find-comment', () => {
  it('finds the account comment by author alone and reports a clean absence', async () => {
    const html = fixture('facebook-post.html').replace('/groups/itjobs/user/100002/', '/groups/itjobs/user/100001/');
    const [hit] = await fb.facebookFindComment(fakePage(makeDom(html, FB_URL)), fbArgs({ text: 'chữ đã bị sửa' }));
    expect(hit).toMatchObject({ found: true, comment_url: 'https://www.facebook.com/groups/itjobs/posts/123456/?comment_id=111' });
    const missPage = fakePage(makeDom(fixture('facebook-post.html'), FB_URL));
    const [miss] = await fb.facebookFindComment(missPage, fbArgs());
    expect(miss).toMatchObject({ found: false, comment_url: null });
    expect(missPage.calls.masked).toEqual([true]);
  });

  it('expands "more comments" and keeps what earlier rounds showed', async () => {
    const html = fixture('facebook-post.html').replace('<form>', '<div role="button" id="more">View more comments</div><form>');
    const dom = makeDom(html, FB_URL);
    const doc = dom.window.document;
    doc.getElementById('more').addEventListener('click', () => {
      doc.getElementById('more').remove();
      doc.getElementById('comments').innerHTML =
        '<div role="article" aria-label="Comment by Alice Tran 5 days ago"><a href="/profile.php?id=100001">Alice Tran</a><span>Cũ</span><a href="/groups/itjobs/posts/123456/?comment_id=55">5d</a></div>';
    });
    const [hit] = await fb.facebookFindComment(fakePage(dom), fbArgs());
    expect(hit).toMatchObject({ found: true, comment_url: 'https://www.facebook.com/groups/itjobs/posts/123456/?comment_id=55' });
  });

  it('will not say "absent" while comments stay unloaded, loading or filtered', async () => {
    const stuck = fixture('facebook-post.html').replace('<form>', '<div role="button">View more comments</div><form>');
    expect((await rejection(fb.facebookFindComment(fakePage(makeDom(stuck, FB_URL)), fbArgs()))).code).toBe('SC_UPSTREAM_BROKEN');
    const loading = fixture('facebook-post.html').replace('<form>', '<div role="progressbar"></div><form>');
    expect((await rejection(fb.facebookFindComment(fakePage(makeDom(loading, FB_URL)), fbArgs()))).code).toBe('SC_NOT_FOUND');
    const filtered = fixture('facebook-post.html').replace('<form>', '<div role="button">Most relevant</div><form>');
    expect((await rejection(fb.facebookFindComment(fakePage(makeDom(filtered, FB_URL)), fbArgs()))).code).toBe('SC_UPSTREAM_BROKEN');
  });

  it('switches "Most relevant" to "All comments" before reading', async () => {
    const html = fixture('facebook-post.html').replace('<form>', '<div role="button" id="sort">Most relevant</div><form>');
    const dom = makeDom(html, FB_URL);
    const doc = dom.window.document;
    doc.getElementById('sort').addEventListener('click', () => {
      const menu = doc.createElement('div');
      menu.innerHTML = '<div role="menuitem" id="all">All comments Show all comments</div>';
      doc.body.appendChild(menu);
      doc.getElementById('all').addEventListener('click', () => {
        doc.getElementById('sort').textContent = 'All comments';
      });
    });
    const [miss] = await fb.facebookFindComment(fakePage(dom), fbArgs());
    expect(miss.found).toBe(false);
  });
});

describe('threads post-comment', () => {
  const thArgs = (over = {}) => ({ url: TH_URL, text: 'Thử Rustlings nhé', account: 'alice.dev', ...over });

  /** The Reply action opens a composer dialog with a Post button; Post renders the new reply. */
  function threadsDom(html = fixture('threads-post.html')) {
    const dom = makeDom(html, TH_URL);
    const doc = dom.window.document;
    doc.getElementById('reply-btn').addEventListener('click', () => {
      const dialog = doc.createElement('div');
      dialog.setAttribute('role', 'dialog');
      dialog.innerHTML = '<div><div contenteditable="true" role="textbox" aria-label="Empty text field"></div></div><div role="button" id="post">Post</div>';
      doc.body.appendChild(dialog);
      doc.getElementById('post').addEventListener('click', () => {
        const text = doc.querySelector('[data-sc-composer]').textContent;
        const reply = doc.createElement('div');
        reply.setAttribute('data-pressable-container', 'true');
        reply.innerHTML = '<a href="/@alice.dev/post/DgMine9"><time datetime="2026-11-26T01:00:00.000Z">now</time></a><span></span>';
        reply.querySelector('span').textContent = text;
        doc.querySelector('main').appendChild(reply);
        dialog.remove();
      });
    });
    return dom;
  }

  it('parses post links on threads.com and threads.net', () => {
    expect(th.parsePostUrl('https://threads.net/@someone/post/DgTarget1/')).toEqual({ url: TH_URL, author: 'someone', id: 'DgTarget1' });
    expect(() => th.parsePostUrl('https://www.threads.com/@someone')).toThrow(ArgumentError);
  });

  it('dry-run opens and fills the reply dialog without submitting', async () => {
    const page = fakePage(threadsDom());
    const [row] = await th.threadsPostComment(page, thArgs());
    expect(row).toMatchObject({ status: 'dry-run', account: 'alice.dev' });
    expect(page.calls.submits).toBe(0);
    expect(page.calls.masked).toEqual([true]);
  });

  it('--execute arms, submits once and returns the reply URL seen under the post', async () => {
    const page = fakePage(threadsDom());
    const { args, armed } = executing(thArgs());
    const [row] = await th.threadsPostComment(page, args);
    expect(page.calls.submits).toBe(1);
    expect(existsSync(armed)).toBe(true);
    expect(row).toMatchObject({ status: 'posted', comment_url: 'https://www.threads.com/@alice.dev/post/DgMine9' });
  });

  it('refuses a wrong account, an earlier reply and a logged-out page without submitting', async () => {
    const wrong = fakePage(threadsDom());
    expect((await rejection(th.threadsPostComment(wrong, executing(thArgs({ account: 'someone.else' })).args))).code).toBe('SC_FORBIDDEN');
    const replied = fakePage(threadsDom(fixture('threads-post.html').replace(/@other/g, '@alice.dev')));
    expect((await rejection(th.threadsPostComment(replied, executing(thArgs()).args))).code).toBe('SC_DUPLICATE');
    const out = fakePage(makeDom('<a href="/login">Log in</a>', TH_URL));
    expect((await rejection(th.threadsPostComment(out, executing(thArgs()).args))).code).toBe('SC_NEED_LOGIN');
    expect(wrong.calls.submits + replied.calls.submits + out.calls.submits).toBe(0);
  });

  it('refuses text with a line break, an already open composer and an ambiguous page', async () => {
    const multi = fakePage(threadsDom());
    expect((await rejection(th.threadsPostComment(multi, executing(thArgs({ text: 'a\nb' })).args))).code).toBe('SC_BAD_INPUT');
    expect(multi.calls.fill).toHaveLength(0);
    const open = fixture('threads-post.html').replace('</body>', '<div role="dialog"><div contenteditable="true" role="textbox"></div></div></body>');
    const openPage = fakePage(threadsDom(open));
    expect((await rejection(th.threadsPostComment(openPage, executing(thArgs()).args))).code).toBe('SC_UPSTREAM_BROKEN');
    expect(openPage.calls.fill).toHaveLength(0);
    const twice = fixture('threads-post.html').replace('</body>', '<div role="main"><a href="/@someone/post/DgTarget1"><time datetime="2026-11-24T10:00:00.000Z">1d</time></a></div></body>');
    expect((await rejection(th.threadsPostComment(fakePage(threadsDom(twice)), executing(thArgs()).args))).code).toBe('SC_NOT_FOUND');
  });

  it('a submit that answers nothing is SC_WRITE_UNKNOWN and armed', async () => {
    const page = fakePage(threadsDom());
    page.evaluateOnce = async () => {
      page.calls.submits++;
      return undefined;
    };
    const { args, armed } = executing(thArgs());
    expect((await rejection(th.threadsPostComment(page, args))).code).toBe('SC_WRITE_UNKNOWN');
    expect(existsSync(armed)).toBe(true);
  });

  it('find-comment reports any reply by the account and found:false only after reading every reply', async () => {
    const replied = makeDom(fixture('threads-post.html').replace(/@other/g, '@alice.dev'), TH_URL);
    const [hit] = await th.threadsFindComment(fakePage(replied), thArgs({ text: 'chữ khác hẳn' }));
    expect(hit).toMatchObject({ found: true, comment_url: 'https://www.threads.com/@alice.dev/post/DgReply2' });
    const [miss] = await th.threadsFindComment(fakePage(threadsDom()), thArgs());
    expect(miss).toMatchObject({ found: false, comment_url: null });
  });

  it('keeps replies seen on earlier scrolls of the virtualized list', async () => {
    const dom = makeDom(fixture('threads-post.html').replace(/@other/g, '@alice.dev'), TH_URL);
    const page = fakePage(dom);
    page.scroll = async () => {
      const reply = dom.window.document.querySelector('a[href*="DgReply2"]');
      if (reply) reply.closest('[data-pressable-container]').remove();
    };
    Object.defineProperty(dom.window, 'innerHeight', { value: 0, configurable: true });
    let rounds = 0;
    page.wait = async () => {
      if (++rounds === 2) Object.defineProperty(dom.window, 'innerHeight', { value: 10000, configurable: true });
    };
    const [hit] = await th.threadsFindComment(page, thArgs());
    expect(hit).toMatchObject({ found: true, comment_url: 'https://www.threads.com/@alice.dev/post/DgReply2' });
  });

  it('will not say "absent" while the list never reaches its end, keeps loading or a scroll fails', async () => {
    const endless = makeDom(fixture('threads-post.html'), TH_URL);
    Object.defineProperty(endless.window, 'innerHeight', { value: 0, configurable: true });
    Object.defineProperty(endless.window.document.documentElement, 'scrollHeight', { value: 99999, configurable: true });
    expect((await rejection(th.threadsFindComment(fakePage(endless), thArgs()))).code).toBe('SC_UPSTREAM_BROKEN');
    const loading = makeDom(fixture('threads-post.html').replace('</main>', '<div role="progressbar"></div></main>'), TH_URL);
    expect((await rejection(th.threadsFindComment(fakePage(loading), thArgs()))).code).toBe('SC_NOT_FOUND');
    const broken = fakePage(makeDom(fixture('threads-post.html'), TH_URL));
    broken.scroll = async () => {
      throw new Error('scroll failed');
    };
    broken.wait = async () => undefined;
    const dom = makeDom(fixture('threads-post.html'), TH_URL);
    Object.defineProperty(dom.window, 'innerHeight', { value: 0, configurable: true });
    Object.defineProperty(dom.window.document.documentElement, 'scrollHeight', { value: 99999, configurable: true });
    const scrollFails = fakePage(dom);
    scrollFails.scroll = broken.scroll;
    expect((await rejection(th.threadsFindComment(scrollFails, thArgs()))).code).toBe('SC_UPSTREAM_BROKEN');
  });
});

describe('instagram post-comment', () => {
  const igArgs = (over = {}) => ({ url: IG_URL, text: 'Đẹp quá', account: 'alice.dev', ...over });

  /**
   * A page whose Instagram endpoints answer from the options; submits are counted on evaluateOnce.
   * `pages` lists the comment pages in order (each answer body); the default is one complete page.
   */
  function igPage({ me = 'alice.dev', comments = [], pages = null, add = { status: 200, body: { status: 'ok', id: '18000000001' } }, code = 'DAbCdEfGhIj' } = {}) {
    const calls = { submits: 0, screenshot: [], paths: [] };
    const mediaId = ig.mediaIdFromCode('DAbCdEfGhIj');
    const list = pages ?? [{ comments, has_more_comments: false }];
    let page = 0;
    const answer = (script) => {
      if (script.includes('ds_user_id=')) return '42';
      if (script.includes('data-sc-post')) return true;
      if (script.includes('sc-shot-mask')) return true;
      const path = JSON.parse(script.match(/fetch\(("[^"]+")/)[1]);
      calls.paths.push(path);
      if (path === '/api/v1/users/42/info/') return { status: 200, body: { user: { pk: 42, username: me } } };
      if (path === `/api/v1/media/${mediaId}/info/`) return { status: 200, body: { items: [{ code, comments_disabled: false }] } };
      if (path.startsWith(`/api/v1/media/${mediaId}/comments/`)) {
        const body = list[Math.min(page++, list.length - 1)];
        return body instanceof Error ? { status: 500, body: null } : { status: 200, body };
      }
      if (path === `/api/v1/web/comments/${mediaId}/add/`) return add;
      return { status: 404, body: null };
    };
    return {
      calls,
      goto: async () => undefined,
      getCurrentUrl: async () => IG_URL,
      evaluate: async (script) => answer(script),
      evaluateOnce: async (script) => {
        calls.submits++;
        return answer(script);
      },
      screenshot: async ({ path }) => {
        calls.screenshot.push(path);
        return path;
      },
    };
  }

  it('maps a shortcode to its media id and rejects non-post links', () => {
    expect(ig.mediaIdFromCode('B')).toBe('1');
    expect(ig.mediaIdFromCode('BA')).toBe('64');
    expect(ig.parsePostUrl('https://instagram.com/reel/DAbCdEfGhIj')).toEqual({ url: IG_URL, code: 'DAbCdEfGhIj' });
    expect(() => ig.parsePostUrl('https://www.instagram.com/alice.dev/')).toThrow(ArgumentError);
  });

  it('dry-run checks everything but never sends the add-comment request', async () => {
    const page = igPage();
    const [row] = await ig.instagramPostComment(page, igArgs());
    expect(row).toMatchObject({ status: 'dry-run', comment_url: null });
    expect(page.calls.submits).toBe(0);
    expect(page.calls.paths.some((p) => p.includes('/add/'))).toBe(false);
  });

  it('--execute arms and sends exactly one add-comment request, even with a line break in the text', async () => {
    const page = igPage();
    const { args, armed } = executing(igArgs({ text: 'Đẹp quá\nthật sự' }));
    const [row] = await ig.instagramPostComment(page, args);
    expect(page.calls.submits).toBe(1);
    expect(existsSync(armed)).toBe(true);
    expect(row).toMatchObject({ status: 'posted', comment_url: 'https://www.instagram.com/p/DAbCdEfGhIj/c/18000000001/' });
  });

  it('refuses a wrong account, an existing comment and an unconfirmed shortcode mapping', async () => {
    const wrong = igPage({ me: 'someone' });
    expect((await rejection(ig.instagramPostComment(wrong, executing(igArgs()).args))).code).toBe('SC_FORBIDDEN');
    const dup = igPage({ comments: [{ pk: '5', text: 'hi', user: { username: 'Alice.Dev' } }] });
    expect((await rejection(ig.instagramPostComment(dup, executing(igArgs()).args))).code).toBe('SC_DUPLICATE');
    const mismatch = igPage({ code: 'Zzzzzzzzzzz' });
    expect((await rejection(ig.instagramPostComment(mismatch, executing(igArgs()).args))).code).toBe('SC_UPSTREAM_BROKEN');
    expect(wrong.calls.submits + dup.calls.submits + mismatch.calls.submits).toBe(0);
  });

  it('pages through every comment page and finds a duplicate on a later one', async () => {
    const page = igPage({
      pages: [
        { comments: [{ pk: '1', text: 'a', user: { username: 'x' } }], next_min_id: 'c1', has_more_comments: true },
        { comments: [{ pk: '2', text: 'b', user: { username: 'alice.dev' } }], has_more_comments: false },
      ],
    });
    expect((await rejection(ig.instagramPostComment(page, executing(igArgs()).args))).code).toBe('SC_DUPLICATE');
    expect(page.calls.paths.some((p) => p.includes('min_id=c1'))).toBe(true);
    expect(page.calls.submits).toBe(0);
  });

  it('will not check against an incomplete comment list, before posting or when verifying', async () => {
    const unsure = [
      [{ comments: [], has_more_comments: true }],
      [{ comments: [] }],
      [{ comments: [], has_more_comments: false, has_more_headload_comments: true }],
      [{ comments: [], next_max_id: 'same', has_more_comments: true }],
      [{ comments: [], next_min_id: 'c1', has_more_comments: true }, new Error('page 2 failed')],
      [{ comments: [{ pk: '9', text: 'x', user: {} }], has_more_comments: false }],
    ];
    for (const pages of unsure) {
      const post = igPage({ pages });
      expect((await rejection(ig.instagramPostComment(post, executing(igArgs()).args))).code).toBe('SC_UPSTREAM_BROKEN');
      expect(post.calls.submits).toBe(0);
      expect((await rejection(ig.instagramFindComment(igPage({ pages }), igArgs()))).code).toBe('SC_UPSTREAM_BROKEN');
    }
    const endless = igPage({ pages: Array.from({ length: 25 }, (_, i) => ({ comments: [], next_min_id: `c${i}`, has_more_comments: true })) });
    expect((await rejection(ig.instagramFindComment(endless, igArgs()))).code).toBe('SC_UPSTREAM_BROKEN');
  });

  it('only an explicit limit refusal or 429 is "not posted"; a 5xx or unknown 4xx is unknown', async () => {
    const cases = [
      [{ status: 400, body: { status: 'fail', message: 'feedback_required' } }, 'SC_RATE_LIMITED'],
      [{ status: 429, body: null }, 'SC_RATE_LIMITED'],
      [{ status: 500, body: { message: 'please regenerate later' } }, 'SC_WRITE_UNKNOWN'],
      [{ status: 502, body: { message: 'rate limit' } }, 'SC_WRITE_UNKNOWN'],
      [{ status: 400, body: { status: 'fail', message: 'something new' } }, 'SC_WRITE_UNKNOWN'],
      [{ status: 400, body: { status: 'fail', message: 'generate' } }, 'SC_WRITE_UNKNOWN'],
    ];
    for (const [add, code] of cases) {
      const page = igPage({ add });
      expect((await rejection(ig.instagramPostComment(page, executing(igArgs()).args))).code).toBe(code);
      expect(page.calls.submits).toBe(1);
    }
    expect(ig.rejectedComment(408, { message: 'rate limit' })).toBeNull();
  });

  it('find-comment matches by account alone and prefers the comment with the text', async () => {
    const page = igPage({
      comments: [
        { pk: '6', text: 'khác', user: { username: 'alice.dev' } },
        { pk: '7', text: 'Đẹp quá', user: { username: 'alice.dev' } },
      ],
    });
    const [hit] = await ig.instagramFindComment(page, igArgs());
    expect(hit).toMatchObject({ found: true, comment_url: 'https://www.instagram.com/p/DAbCdEfGhIj/c/7/' });
    const [edited] = await ig.instagramFindComment(igPage({ comments: [{ pk: '6', text: 'khác', user: { username: 'alice.dev' } }] }), igArgs());
    expect(edited).toMatchObject({ found: true, comment_url: 'https://www.instagram.com/p/DAbCdEfGhIj/c/6/' });
    const [miss] = await ig.instagramFindComment(igPage(), igArgs());
    expect(miss).toMatchObject({ found: false, comment_url: null });
  });
});
