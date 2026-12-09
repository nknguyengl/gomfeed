// reddit whoami / user-comments / read / comment against a fake page whose fetch() plays Reddit's JSON API.
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { commands } from '../index.js';
import { apiPage, response } from './api-page-fakes.js';
import { rejection } from './page-fakes.js';

const command = (name) => commands.find((c) => c.site === 'reddit' && c.name === name);
/** Runs a command as the host would: defaults filled, positionals by name. */
const run = (name, page, kwargs = {}) => {
  const cmd = command(name);
  const filled = Object.fromEntries(cmd.args.filter((a) => a.default !== undefined).map((a) => [a.name, a.default]));
  return cmd.func(page, { ...filled, ...kwargs });
};
const reddit = (routes) => apiPage({ url: 'https://www.reddit.com/', routes });
const me = (data) => ['/api/me.json', () => response({ data })];
const BLOCKED = () => response('<html><body>You\'ve been blocked by network security.</body></html>', { status: 403, type: 'text/html' });

describe('reddit whoami', () => {
  it('names the logged-in user first, as u/<name>', async () => {
    const rows = await run('whoami', reddit([me({ name: 'alice', id: 'k1', link_karma: 3, comment_karma: 4, created_utc: 1_700_000_000 })]));
    expect(rows[0]).toEqual({ field: 'Username', value: 'u/alice' });
    expect(rows).toContainEqual({ field: 'Total Karma', value: '7' });
    expect(command('whoami').navigateBefore).toBe('https://www.reddit.com');
  });

  it('reports a session without identity as a login problem and a network block as such', async () => {
    expect(await rejection(run('whoami', reddit([me({})])))).toMatchObject({ code: 'AUTH_REQUIRED', exitCode: 77 });
    expect(await rejection(run('whoami', reddit([['/api/me.json', BLOCKED]])))).toMatchObject({ code: 'SECURITY_BLOCK' });
  });
});

describe('reddit user-comments', () => {
  it('lists the comments with a full link and a body cut at 300 characters', async () => {
    const page = reddit([['/user/alice/comments.json', () => response({ data: { children: [{ data: { subreddit_name_prefixed: 'r/vn', score: 2, body: 'b'.repeat(400), permalink: '/r/vn/comments/abc/t/c1/' } }] } })]]);
    const rows = await run('user-comments', page, { username: 'u/alice', limit: 100 });
    expect(rows).toEqual([{ subreddit: 'r/vn', score: 2, body: `${'b'.repeat(300)}...`, url: 'https://www.reddit.com/r/vn/comments/abc/t/c1/' }]);
    expect(page.calls.fetch[0].url).toBe('/user/alice/comments.json?limit=100&raw_json=1');
  });
});

describe('reddit read', () => {
  const thread = [
    { data: { children: [{ data: { title: 'Title', selftext: 'Body', author: 'op', score: 5, is_self: true } }] } },
    { data: { children: [{ kind: 't1', data: { id: 'c1', author: 'bob', body: 'hello', score: 2, replies: '' } }] } },
  ];

  it('returns the post then its comments', async () => {
    const rows = await run('read', reddit([['/comments/abc.json', () => response(thread)]]), { 'post-id': 'https://www.reddit.com/r/vn/comments/abc/title/', limit: 1, depth: 1 });
    expect(rows.map((r) => [r.type, r.author, r.text])).toEqual([['POST', 'op', 'Title\n\nBody'], ['L0', 'bob', 'hello']]);
  });

  it('reports a missing post as no data and a malformed answer as a failure', async () => {
    expect(await rejection(run('read', reddit([['/comments/abc.json', () => response({}, { status: 404 })]]), { 'post-id': 'abc' }))).toMatchObject({ code: 'EMPTY_RESULT', exitCode: 66 });
    expect(await rejection(run('read', reddit([['/comments/abc.json', () => response([])]]), { 'post-id': 'abc' }))).toMatchObject({ code: 'COMMAND_EXEC' });
    expect(await rejection(run('read', reddit([]), { 'post-id': 'not a post!' }))).toMatchObject({ code: 'ARGUMENT' });
  });
});

describe('reddit comment', () => {
  let dir;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'reddit-comment-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const commentApi = (answer) => ['/api/comment', (_url, init) => answer(init)];

  it('posts once with the modhash and reports success', async () => {
    const page = reddit([me({ name: 'alice', modhash: 'mh1' }), commentApi(() => response({ json: { errors: [], data: {} } }))]);
    expect(await run('comment', page, { 'post-id': 'abc', text: 'xin chào & hi' })).toEqual([{ status: 'success', message: 'Comment posted on t3_abc' }]);
    expect(page.calls.submits).toBe(1);
    const post = page.calls.fetch.find((f) => f.url === '/api/comment');
    expect(post.method).toBe('POST');
    expect(new URLSearchParams(post.body).get('text')).toBe('xin chào & hi');
    expect(new URLSearchParams(post.body).get('uh')).toBe('mh1');
    expect(page.calls.goto).toEqual(['https://www.reddit.com']);
    expect(command('comment').navigateBefore).toBe(false);
  });

  it('reports a refusal as a failed row with Reddit\'s code, or the HTTP status', async () => {
    const refused = reddit([me({ modhash: 'm' }), commentApi(() => response({ json: { errors: [['RATELIMIT', 'you are doing that too much', 'ratelimit']] } }))]);
    expect(await run('comment', refused, { 'post-id': 't3_abc', text: 'x' })).toEqual([{ status: 'failed', message: 'RATELIMIT: you are doing that too much: ratelimit' }]);
    const forbidden = reddit([me({ modhash: 'm' }), commentApi(() => response({}, { status: 403 }))]);
    expect(await run('comment', forbidden, { 'post-id': 'abc', text: 'x' })).toEqual([{ status: 'failed', message: 'HTTP 403' }]);
  });

  it('never posts when the session read fails first', async () => {
    const page = reddit([['/api/me.json', BLOCKED], commentApi(() => response({ json: { errors: [] } }))]);
    expect(await rejection(run('comment', page, { 'post-id': 'abc', text: 'x' }))).toMatchObject({ code: 'SECURITY_BLOCK' });
    expect(page.calls.submits).toBe(0);
    expect(page.calls.fetch.some((f) => f.url === '/api/comment')).toBe(false);
  });

  it('writes the armed marker right before the POST, and refuses one that already exists', async () => {
    const armed = join(dir, 'armed-1');
    const page = reddit([me({ modhash: 'm' }), commentApi(() => {
      expect(existsSync(armed)).toBe(true);
      return response({ json: { errors: [] } });
    })]);
    expect(await run('comment', page, { 'post-id': 'abc', text: 'x', 'armed-file': armed })).toEqual([{ status: 'success', message: 'Comment posted on t3_abc' }]);
    expect(readFileSync(armed, 'utf8')).toMatch(/^\d{4}-/);
    const again = reddit([me({ modhash: 'm' }), commentApi(() => response({ json: { errors: [] } }))]);
    expect(await rejection(run('comment', again, { 'post-id': 'abc', text: 'x', 'armed-file': armed }))).toMatchObject({ code: 'SC_UPSTREAM_BROKEN' });
    expect(again.calls.submits).toBe(0);
  });
});
