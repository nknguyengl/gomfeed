// twitter timeline / thread / profile against a fake page whose fetch() plays X's GraphQL API, and
// twitter reply against a jsdom composer. Nothing here touches a browser or the network.
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { commands } from '../index.js';
import { timing } from '../twitter-reply.js';
import { apiPage, response } from './api-page-fakes.js';
import { rejection } from './page-fakes.js';

const command = (name) => commands.find((c) => c.site === 'twitter' && c.name === name);
const run = (name, page, kwargs = {}) => {
  const cmd = command(name);
  const filled = Object.fromEntries(cmd.args.filter((a) => a.default !== undefined).map((a) => [a.name, a.default]));
  return cmd.func(page, { ...filled, ...kwargs });
};
const SESSION = [{ name: 'ct0', value: 'csrf1' }, { name: 'twid', value: 'u%3D42' }];
/** The query-id lookup on GitHub fails, so the commands use their baked query ids. */
const NO_GITHUB = ['githubusercontent.com', () => response('nope', { status: 404, type: 'text/plain' })];
const x = (routes, cookies = SESSION) => apiPage({ url: 'https://x.com/home', routes: [NO_GITHUB, ...routes], cookies });

const tweet = (id, author, text) => ({ rest_id: id, core: { user_results: { result: { legacy: { screen_name: author } } } }, legacy: { full_text: text, favorite_count: 1 } });
const entry = (t) => ({ entryId: `tweet-${t.rest_id}`, content: { itemContent: { tweet_results: { result: t } } } });

describe('twitter timeline', () => {
  it('reads the home timeline with the session\'s csrf token, skipping promoted posts', async () => {
    const promoted = { entryId: 'promoted-1', content: { itemContent: { tweet_results: { result: tweet('9', 'ads', 'buy') }, promotedMetadata: {} } } };
    let headers;
    const page = x([['/HomeTimeline', (_u, init) => {
      headers = init.headers;
      return response({ data: { home: { home_timeline_urt: { instructions: [{ entries: [entry(tweet('1', 'alice', 'hi')), promoted] }] } } } });
    }]]);
    const rows = await run('timeline', page, { limit: 5 });
    expect(rows.map((r) => [r.id, r.author, r.text, r.url])).toEqual([['1', 'alice', 'hi', 'https://x.com/alice/status/1']]);
    expect(headers['X-Csrf-Token']).toBe('csrf1');
    expect(command('timeline').navigateBefore).toBe('https://x.com');
  });

  it('tells an answer without a timeline from a timeline without posts', async () => {
    const answer = (data) => x([['/HomeTimeline', () => response(data)]]);
    expect(await rejection(run('timeline', answer({ errors: [{ message: 'denied' }] })))).toMatchObject({ code: 'SC_SUSPECT_EMPTY', exitCode: 66 });
    expect(await run('timeline', answer({ data: { home: { home_timeline_urt: { instructions: [{ entries: [] }] } } } }))).toEqual([]);
  });

  it('needs a logged-in session', async () => {
    expect(await rejection(run('timeline', x([], [])))).toMatchObject({ code: 'AUTH_REQUIRED', exitCode: 77 });
  });
});

describe('twitter thread', () => {
  it('returns the post and its replies, taking a status URL or an id', async () => {
    const page = x([['/TweetDetail', () => response({ data: { threaded_conversation_with_injections_v2: { instructions: [{ entries: [entry(tweet('100', 'op', 'post')), entry(tweet('101', 'bob', 'reply'))] }] } } })]]);
    const rows = await run('thread', page, { 'tweet-id': 'https://x.com/op/status/100', limit: 100 });
    expect(rows.map((r) => [r.id, r.author, r.text])).toEqual([['100', 'op', 'post'], ['101', 'bob', 'reply']]);
    expect(page.calls.fetch.find((f) => f.url.includes('/TweetDetail')).url).toContain(encodeURIComponent('"focalTweetId":"100"'));
  });

  it('reports a login wall instead of reading an HTML page as data', async () => {
    const page = x([['/TweetDetail', () => response('<html>log in</html>', { status: 200, type: 'text/html' })]]);
    expect(await rejection(run('thread', page, { 'tweet-id': '100' }))).toMatchObject({ code: 'LOGIN_WALL', exitCode: 77 });
  });
});

describe('twitter profile', () => {
  it('names the logged-in account from the session when no username is given', async () => {
    const page = x([
      ['/UserByRestId', () => response({ data: { user: { result: { __typename: 'User', core: { screen_name: 'alice' } } } } })],
      ['/UserByScreenName', () => response({ data: { user: { result: { __typename: 'User', core: { screen_name: 'alice', name: 'Alice' }, legacy: { followers_count: 7 } } } } })],
    ]);
    const rows = await run('profile', page);
    expect(rows[0]).toMatchObject({ screen_name: 'alice', name: 'Alice', followers: 7 });
    expect(page.calls.goto).toEqual(['https://x.com/alice']);
  });

  it('needs the session cookies to know who is logged in', async () => {
    expect(await rejection(run('profile', x([], [{ name: 'ct0', value: 'c' }])))).toMatchObject({ code: 'AUTH_REQUIRED' });
  });
});

describe('twitter reply', () => {
  const POST_URL = 'https://x.com/op/status/100';
  const saved = { ...timing };
  let dir;
  beforeEach(() => {
    Object.assign(timing, { pollMs: 5, submitMs: 200, composerMs: 50 });
    dir = mkdtempSync(join(tmpdir(), 'twitter-reply-'));
  });
  afterEach(() => {
    Object.assign(timing, saved);
    rmSync(dir, { recursive: true, force: true });
  });

  /**
   * A composer page. `onClick` runs when the Reply button is clicked (default: X's success toast with the new
   * post's link); `composer: false` leaves the composer out; `disabled` keeps the button disabled.
   */
  function composerPage({ composer = true, disabled = false, onClick } = {}) {
    const html = `<!doctype html><body>
      ${composer ? '<div data-testid="tweetTextarea_0" contenteditable="true"></div>' : ''}
      <div role="alert">Old notice: your post was sent</div>
      <button data-testid="tweetButton" ${disabled ? 'disabled' : ''}>Reply</button></body>`;
    const page = apiPage({ url: 'https://x.com/compose/post', html });
    const { window } = page.dom;
    window.HTMLElement.prototype.getClientRects = function () {
      return [{}];
    };
    window.document.execCommand = (_cmd, _ui, text) => {
      window.document.activeElement.textContent += text;
      return true;
    };
    page.clicks = 0;
    window.document.querySelector('[data-testid="tweetButton"]').addEventListener('click', () => {
      page.clicks++;
      (onClick ?? ((doc) => {
        const toast = doc.createElement('div');
        toast.setAttribute('data-testid', 'toast');
        toast.innerHTML = 'Your post was sent. <a href="/alice/status/555">View</a>';
        doc.body.append(toast);
      }))(window.document);
    });
    return page;
  }

  it('types the reply, clicks once and returns the new post\'s link', async () => {
    const page = composerPage();
    expect(await run('reply', page, { url: POST_URL, text: 'xin chào' })).toEqual([{ status: 'success', message: 'Reply posted successfully.', text: 'xin chào', url: 'https://x.com/alice/status/555' }]);
    expect(page.calls.goto[0]).toBe('https://x.com/compose/post?in_reply_to=100');
    expect(page.clicks).toBe(1);
    expect(page.calls.submits).toBe(1);
  });

  it('stops before the click with the messages the agent reads as "not posted"', async () => {
    const noComposer = composerPage({ composer: false });
    expect((await rejection(run('reply', noComposer, { url: POST_URL, text: 'x' }))).message).toMatch(/^Could not find the reply button on the target tweet/);
    const disabled = composerPage({ disabled: true });
    expect((await rejection(run('reply', disabled, { url: POST_URL, text: 'x' }))).message).toMatch(/^Reply button is disabled or not found/);
    expect(noComposer.calls.submits + disabled.calls.submits).toBe(0);
    expect(await rejection(run('reply', composerPage(), { url: 'https://example.com/a/status/1', text: 'x' }))).toMatchObject({ code: 'ARGUMENT' });
  });

  it('reports an error toast after the click as a failure, and no toast as a timeout', async () => {
    const failed = composerPage({ onClick: (doc) => {
      const toast = doc.createElement('div');
      toast.setAttribute('role', 'alert');
      toast.textContent = 'Something went wrong, try again';
      doc.body.append(toast);
    } });
    expect(await rejection(run('reply', failed, { url: POST_URL, text: 'x' }))).toMatchObject({ code: 'COMMAND_EXEC', message: 'Something went wrong, try again' });
    expect(await rejection(run('reply', composerPage({ onClick: () => {} }), { url: POST_URL, text: 'x' }))).toMatchObject({ code: 'TIMEOUT', exitCode: 75 });
  });

  it('with an armed marker, writes it before the click and reports any later failure as "may be live"', async () => {
    const armed = join(dir, 'armed-1');
    const ok = composerPage();
    await run('reply', ok, { url: POST_URL, text: 'x', 'armed-file': armed });
    expect(existsSync(armed)).toBe(true);
    const silent = composerPage({ onClick: () => {} });
    expect(await rejection(run('reply', silent, { url: POST_URL, text: 'x', 'armed-file': join(dir, 'armed-2') }))).toMatchObject({ code: 'SC_WRITE_UNKNOWN' });
    // A failure before the click leaves no marker.
    await rejection(run('reply', composerPage({ disabled: true }), { url: POST_URL, text: 'x', 'armed-file': join(dir, 'armed-3') }));
    expect(existsSync(join(dir, 'armed-3'))).toBe(false);
  });
});
