import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ReadRepliesOutput, type ReadRepliesInput, type VerifyCommentInput, type WriteCommentInput } from '@gomfeed/contracts/agent';
import { NotPostedError } from '../src/agent-error.ts';
import { createCommandRunner, type SpawnResult } from '../src/command-runner.ts';
import { createRepliesReader, createWriteRunner } from '../src/write-adapters/index.ts';
import { clipText } from '../src/write-adapters/plugin-comment.ts';
import { redditRefusal } from '../src/write-adapters/reddit.ts';
import { textMatches } from '../src/write-adapters/shared.ts';
import { IDS, PROFILE, envelope, fakeSpawn, tempDir, type SpawnCall } from './helpers.ts';

const failure = (code: string, message: string, exitCode = 1): SpawnResult => ({
  exitCode,
  stdout: JSON.stringify({ ok: false, error: { code, message, exitCode } }),
  stderr: '',
  timedOut: false,
  aborted: false,
});

/** `site command` of a call, and its argv after the entry. */
const command = (c: SpawnCall) => `${c.args[2]} ${c.args[3]}`;
const positionals = (c: SpawnCall) => c.args.slice(c.args.indexOf('--') + 1);

type Answers = Record<string, SpawnResult | ((c: SpawnCall) => SpawnResult)>;

function setup(answers: Answers) {
  const fake = fakeSpawn((c) => {
    const a = answers[command(c)];
    if (!a) throw new Error(`unexpected command ${command(c)}`);
    return typeof a === 'function' ? a(c) : a;
  });
  const runner = createCommandRunner({ hostEntry: '/v/command-host.mjs', browsersDir: '/b', commandsEntry: '/v/browser-commands/index.js', spawn: fake.spawn });
  return { calls: fake.calls, writer: createWriteRunner(runner), commands: () => fake.calls.map(command) };
}

const input = (platform: WriteCommentInput['platform'], url: string, over: Partial<WriteCommentInput> = {}): WriteCommentInput => ({
  platform,
  url,
  text: 'Thử Rustlings nhé',
  idempotencyKey: IDS.key,
  account: 'alice',
  ...over,
});
const signal = () => new AbortController().signal;
const rejection = async (p: Promise<unknown>): Promise<unknown> => p.then(() => new Error('expected a rejection'), (e: unknown) => e);

describe('plugin platforms (facebook, threads, instagram)', () => {
  const FB = 'https://www.facebook.com/groups/1/posts/2/';
  const IG = 'https://www.instagram.com/p/DAbCdEfGhIj/';

  const cleanups: (() => void)[] = [];
  afterEach(() => {
    for (const c of cleanups.splice(0)) c();
  });
  /** A fresh job folder, removed after the test. */
  function jobDir() {
    const t = tempDir();
    cleanups.push(t.cleanup);
    return t.dir;
  }

  /** An answer that first creates the armed marker named on the command line, as the plugin does before its submit. */
  const armedThen = (answer: SpawnResult) => (c: SpawnCall) => {
    const arg = c.args.find((a) => a.startsWith('--armed-file='));
    if (arg) writeFileSync(arg.slice('--armed-file='.length), '');
    return answer;
  };

  it('runs post-comment with every option as one --k=value token, --execute and the armed marker in the job folder', async () => {
    const dir = jobDir();
    const s = setup({ 'facebook post-comment': envelope([{ status: 'posted', comment_url: `${FB}?comment_id=9` }]) });
    const out = await s.writer.post(input('facebook', FB, { text: '--execute=false -f yaml' }), PROFILE, signal(), { jobDir: dir });
    expect(out).toEqual({ commentUrl: `${FB}?comment_id=9` });
    expect(s.calls[0]!.args.slice(2)).toEqual([
      'facebook',
      'post-comment',
      `--url=${FB}`,
      '--text=--execute=false -f yaml',
      '--account=alice',
      `--screenshot-dir=${dir}`,
      `--armed-file=${join(dir, `armed-${IDS.key}`)}`,
      '--execute=true',
      '-f',
      'json',
    ]);
  });

  it('refuses to run a post without a job folder, or with a marker already there', async () => {
    const none = setup({ 'facebook post-comment': envelope([{ status: 'posted' }]) });
    expect(await rejection(none.writer.post(input('facebook', FB), PROFILE, signal(), {}))).toMatchObject({ code: 'UPSTREAM_BROKEN' });
    const dir = jobDir();
    writeFileSync(join(dir, `armed-${IDS.key}`), '');
    const stale = setup({ 'facebook post-comment': envelope([{ status: 'posted' }]) });
    expect(await rejection(stale.writer.post(input('facebook', FB), PROFILE, signal(), { jobDir: dir }))).toBeInstanceOf(NotPostedError);
    expect(none.calls.length + stale.calls.length).toBe(0);
  });

  it('drops a comment URL that is not on the platform', async () => {
    const s = setup({ 'threads post-comment': envelope([{ status: 'posted', comment_url: 'https://evil.example/x' }]) });
    expect(await s.writer.post(input('threads', 'https://www.threads.com/@a/post/B1'), PROFILE, signal(), { jobDir: jobDir() })).toEqual({ commentUrl: null });
  });

  it('an SC_ refusal or a failure before the command ran is "not posted" while the marker is absent', async () => {
    for (const [code, expected] of [
      ['SC_DUPLICATE', 'DUPLICATE'],
      ['SC_FORBIDDEN', 'FORBIDDEN'],
      ['SC_NOT_FOUND', 'NOT_FOUND'],
      ['SC_NEED_LOGIN', 'NEED_LOGIN'],
      ['SC_UPSTREAM_BROKEN', 'UPSTREAM_BROKEN'],
      ['SC_BUSY', 'BUSY'],
      ['SC_NEED_SETUP', 'NEED_SETUP'],
      ['ARGUMENT', 'BAD_INPUT'],
    ] as const) {
      const exit = { SC_NEED_LOGIN: 77, SC_BUSY: 75, SC_NEED_SETUP: 78, ARGUMENT: 2 }[code as string] ?? 1;
      const s = setup({ 'instagram post-comment': failure(code, 'refused', exit) });
      const err = await rejection(s.writer.post(input('instagram', IG), PROFILE, signal(), { jobDir: jobDir() }));
      expect(err).toBeInstanceOf(NotPostedError);
      expect(err).toMatchObject({ code: expected });
    }
  });

  it('once the marker exists every failure is unknown, whatever code it carries', async () => {
    for (const answer of [failure('SC_RATE_LIMITED', 'limited'), failure('SC_NEED_LOGIN', 'logged out', 77), failure('SC_NEED_SETUP', 'no chrome', 78), failure('ARGUMENT', 'bad flag', 2)]) {
      const s = setup({ 'instagram post-comment': armedThen(answer) });
      expect(await rejection(s.writer.post(input('instagram', IG), PROFILE, signal(), { jobDir: jobDir() }))).not.toBeInstanceOf(NotPostedError);
    }
  });

  it('SC_WRITE_UNKNOWN, a timeout and a crash without a code are never "not posted", even unarmed', async () => {
    const crash: SpawnResult = { exitCode: 1, stdout: '', stderr: 'Segmentation fault', timedOut: false, aborted: false };
    for (const answer of [failure('SC_WRITE_UNKNOWN', 'failed after submitting'), failure('TIMEOUT', 'timed out', 75), crash]) {
      const s = setup({ 'facebook post-comment': answer });
      expect(await rejection(s.writer.post(input('facebook', FB), PROFILE, signal(), { jobDir: jobDir() }))).not.toBeInstanceOf(NotPostedError);
    }
  });

  it('a dry-run row after --execute is not taken as posted', async () => {
    const s = setup({ 'facebook post-comment': envelope([{ status: 'dry-run', comment_url: null }]) });
    const err = await rejection(s.writer.post(input('facebook', FB), PROFILE, signal(), { jobDir: jobDir() }));
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(NotPostedError);
  });

  it('verify runs find-comment without --execute or a marker and reports found / not found', async () => {
    const hit = setup({ 'facebook find-comment': envelope([{ found: true, comment_url: `${FB}?comment_id=9` }]) });
    expect(await hit.writer.verify(input('facebook', FB) as VerifyCommentInput, PROFILE, signal())).toEqual({ found: true, commentUrl: `${FB}?comment_id=9` });
    expect(hit.calls[0]!.args.some((a) => a.startsWith('--execute') || a.startsWith('--armed-file'))).toBe(false);
    const miss = setup({ 'facebook find-comment': envelope([{ found: false, comment_url: null }]) });
    expect(await miss.writer.verify(input('facebook', FB) as VerifyCommentInput, PROFILE, signal())).toEqual({ found: false, commentUrl: null });
    const broken = setup({ 'facebook find-comment': failure('SC_UPSTREAM_BROKEN', 'comments still loading') });
    expect(await rejection(broken.writer.verify(input('facebook', FB) as VerifyCommentInput, PROFILE, signal()))).toBeInstanceOf(Error);
  });
});

describe('replies under a comment (facebook, threads)', () => {
  const POST = 'https://www.facebook.com/groups/1/posts/2/';
  const COMMENT = `${POST}?comment_id=7`;
  const repliesInput = (over: Partial<ReadRepliesInput> = {}): ReadRepliesInput => ({ platform: 'facebook', url: POST, commentUrl: COMMENT, text: 'Thử Rustlings nhé', account: 'alice', ...over });

  function run(answer: SpawnResult, input = repliesInput()) {
    const fake = fakeSpawn(() => answer);
    const runner = createCommandRunner({ hostEntry: '/v/command-host.mjs', browsersDir: '/b', commandsEntry: '/v/browser-commands/index.js', spawn: fake.spawn });
    return { calls: fake.calls, out: createRepliesReader(runner)(input, PROFILE, signal()) };
  }

  it('runs `<site> comment-replies` with the post, the comment link, its text and the account; never anything that writes', async () => {
    const { calls, out } = run(envelope([{ state: 'ok', complete: true, replies: [] }]), repliesInput({ text: '--execute -f yaml' }));
    expect(await out).toEqual({ state: 'ok', complete: true, replies: [] });
    expect(calls.map((c) => c.args.slice(2))).toEqual([
      ['facebook', 'comment-replies', `--url=${POST}`, `--comment-url=${COMMENT}`, '--text=--execute -f yaml', '--account=alice', '-f', 'json'],
    ]);
    const th = run(envelope([{ state: 'comment_missing', complete: true, replies: [] }]), repliesInput({ platform: 'threads', url: 'https://www.threads.com/@a/post/X1', commentUrl: 'https://www.threads.com/@alice/post/X2' }));
    expect(await th.out).toEqual({ state: 'comment_missing', complete: true, replies: [] });
    expect(command(th.calls[0]!)).toBe('threads comment-replies');
  });

  it('keeps the contract bounds: drops replies without an author, nulls off-platform links and odd times, cuts long fields', async () => {
    const good = {
      nativeId: '501',
      author: 'Lan Tran',
      authorUrl: 'https://www.facebook.com/profile.php?id=100002',
      text: 'Cảm ơn bạn',
      url: `${COMMENT}&reply_comment_id=501`,
      publishedAt: '2026-11-25T03:00:00.000Z',
    };
    const { out } = run(
      envelope([
        {
          state: 'ok',
          complete: true,
          replies: [
            good,
            { ...good, author: '   ' },
            'not a reply',
            { ...good, nativeId: 'x'.repeat(201), authorUrl: 'https://evil.example/u', url: 'http://www.facebook.com/x', publishedAt: '3h', text: 'y'.repeat(6000), author: 'z'.repeat(300) },
            { ...good, nativeId: 'a\u0000b', author: `${'k'.repeat(199)}😀`, text: `x\u0000${'y'.repeat(4998)}😀` },
          ],
        },
      ]),
    );
    // What the reader returns must pass the contract the job checks.
    const result = ReadRepliesOutput.parse(await out);
    expect(result).toMatchObject({ state: 'ok', complete: true });
    expect(result.replies).toHaveLength(3);
    expect(result.replies[0]).toEqual(good);
    expect(result.replies[1]).toEqual({ nativeId: null, author: 'z'.repeat(200), authorUrl: null, text: 'y'.repeat(5000), url: null, publishedAt: null });
    // NUL dropped, and an emoji that would cross the bound is left out whole rather than split.
    expect(result.replies[2]).toMatchObject({ nativeId: null, author: 'k'.repeat(199), text: `x${'y'.repeat(4998)}` });
  });

  it('cuts text between code points, drops NUL and replaces a lone surrogate', () => {
    expect(clipText('ab😀c', 3)).toBe('ab');
    expect(clipText('ab😀c', 4)).toBe('ab😀');
    expect(clipText('a\u0000b', 5)).toBe('ab');
    expect(clipText('a\uD800b', 5)).toBe('a\uFFFDb');
  });

  it('past 100 replies keeps the newest 100 and says the list is not whole', async () => {
    const reply = (i: number) => ({ nativeId: `n${i}`, author: 'Lan', authorUrl: null, text: `t${i}`, url: null, publishedAt: null });
    const { out } = run(envelope([{ state: 'ok', complete: true, replies: Array.from({ length: 120 }, (_, i) => reply(i)) }]));
    const result = ReadRepliesOutput.parse(await out);
    expect(result.complete).toBe(false);
    expect(result.replies.map((r) => r.nativeId)).toEqual(Array.from({ length: 100 }, (_, i) => `n${i + 20}`));
  });

  it('a row without state, complete and replies, or no row, is an error (the job reports it as a failed read)', async () => {
    for (const data of [[], [{ state: 'gone', complete: true, replies: [] }], [{ state: 'ok', complete: 'yes', replies: [] }], [{ state: 'ok', complete: true }]]) {
      await expect(run(envelope(data)).out).rejects.toThrow(/comment-replies returned/);
    }
    const login = await rejection(run(failure('SC_NEED_LOGIN', 'log in')).out);
    expect(login).toMatchObject({ code: 'NEED_LOGIN' });
  });
});

describe('reddit', () => {
  const URL_ = 'https://www.reddit.com/r/rust/comments/1abc23/where_to_learn/';
  const whoami = (name = 'alice') => envelope([{ field: 'Username', value: `u/${name}` }]);
  const post = envelope([{ type: 'POST', author: 'someone', text: 'Where to learn?' }]);
  const post_ = post;
  const history = (rows: { url: string; body: string }[] = []) => (rows.length ? envelope(rows) : failure('EMPTY_RESULT', 'no data', 66));
  const mine = { url: 'https://www.reddit.com/r/rust/comments/1abc23/where_to_learn/oxyz9/', body: 'Thử Rustlings nhé' };

  it('checks account, post and history, then comments once with the text after "--"', async () => {
    let comments = 0;
    const s = setup({
      'reddit whoami': whoami('Alice'),
      'reddit read': post,
      'reddit user-comments': () => history(comments ? [mine] : []),
      'reddit comment': () => {
        comments++;
        return envelope([{ status: 'success', message: 'Comment posted on t3_1abc23' }]);
      },
    });
    const out = await s.writer.post(input('reddit', URL_, { text: '-1 is not a flag' }), PROFILE, signal());
    expect(s.commands()).toEqual(['reddit whoami', 'reddit read', 'reddit user-comments', 'reddit comment', 'reddit user-comments']);
    expect(positionals(s.calls[3]!)).toEqual(['1abc23', '-1 is not a flag']);
    expect(positionals(s.calls[2]!)).toEqual(['alice']);
    expect(comments).toBe(1);
    expect(out).toEqual({ commentUrl: null }); // the history row's text differs from the posted one
  });

  it('returns the comment link found in the account history after posting', async () => {
    let posted = false;
    const s = setup({
      'reddit whoami': whoami(),
      'reddit read': post,
      'reddit user-comments': () => history(posted ? [mine] : []),
      'reddit comment': () => {
        posted = true;
        return envelope([{ status: 'success', message: 'ok' }]);
      },
    });
    expect(await s.writer.post(input('reddit', URL_), PROFILE, signal())).toEqual({ commentUrl: mine.url });
  });

  it('never comments as another account, on a missing post, or a second time', async () => {
    const cases: [Answers, string][] = [
      [{ 'reddit whoami': whoami('someone') }, 'FORBIDDEN'],
      [{ 'reddit whoami': failure('AUTH_REQUIRED', 'Not logged in', 77) }, 'NEED_LOGIN'],
      [{ 'reddit whoami': whoami(), 'reddit read': failure('EMPTY_RESULT', 'gone', 66) }, 'NOT_FOUND'],
      [{ 'reddit whoami': whoami(), 'reddit read': post, 'reddit user-comments': history([{ url: mine.url, body: 'older' }]) }, 'DUPLICATE'],
    ];
    for (const [answers, code] of cases) {
      const s = setup(answers);
      const err = await rejection(s.writer.post(input('reddit', URL_), PROFILE, signal()));
      expect(err).toBeInstanceOf(NotPostedError);
      expect(err).toMatchObject({ code });
      expect(s.commands()).not.toContain('reddit comment');
    }
  });

  it('a "status: failed" row with exit 0 is a failure: refused by Reddit = not posted, otherwise unknown', async () => {
    const run = (message: string) => {
      const s = setup({
        'reddit whoami': whoami(),
        'reddit read': post,
        'reddit user-comments': history(),
        'reddit comment': envelope([{ status: 'failed', message }]),
      });
      return rejection(s.writer.post(input('reddit', URL_), PROFILE, signal()));
    };
    expect(await run('RATELIMIT: you are doing that too much. try again in 5 minutes.: ratelimit')).toMatchObject({ code: 'RATE_LIMITED' });
    expect(await run('THREAD_LOCKED: that thread is locked: parent')).toBeInstanceOf(NotPostedError);
    expect(await run('HTTP 403')).toMatchObject({ code: 'NEED_LOGIN' });
    for (const message of ['TypeError: Failed to fetch', 'HTTP 502']) {
      const err = await run(message);
      expect(err).toBeInstanceOf(Error);
      expect(err).not.toBeInstanceOf(NotPostedError);
    }
  });

  it('maps the API errors Reddit names', () => {
    expect(redditRefusal('USER_REQUIRED: Please log in to do that.: ')).toBe('NEED_LOGIN');
    expect(redditRefusal('TOO_OLD: that post is archived: parent')).toBe('NOT_FOUND');
    expect(redditRefusal('SUBREDDIT_NOTALLOWED: you are not allowed: ')).toBe('FORBIDDEN');
    expect(redditRefusal('HTTP 429')).toBe('RATE_LIMITED');
    expect(redditRefusal('SyntaxError: Unexpected token')).toBeNull();
  });

  it('only a known refusal code is "not posted": an unknown code or a network error may come after Reddit took it', async () => {
    expect(redditRefusal('ECONNRESET: socket hang up')).toBeNull();
    expect(redditRefusal('SOMETHING_NEW: who knows')).toBeNull();
    expect(redditRefusal('HTTP 400')).toBeNull();
    expect(redditRefusal('HTTP 408')).toBeNull();
    expect(redditRefusal('TOSTRING: x')).toBeNull();
  });

  it('verify finds any comment by the account on the post, even with edited text, and preferring the posted text', async () => {
    const edited = { url: 'https://www.reddit.com/r/rust/comments/1abc23/where_to_learn/oedit1/', body: 'edited later' };
    const other = { url: 'https://www.reddit.com/r/rust/comments/9zzz99/other/o1/', body: 'Thử Rustlings nhé' };
    const hit = setup({ 'reddit user-comments': history([edited, mine]) });
    expect(await hit.writer.verify(input('reddit', URL_) as VerifyCommentInput, PROFILE, signal())).toEqual({ found: true, commentUrl: mine.url });
    const changed = setup({ 'reddit user-comments': history([edited]) });
    expect(await changed.writer.verify(input('reddit', URL_) as VerifyCommentInput, PROFILE, signal())).toEqual({ found: true, commentUrl: edited.url });
    const miss = setup({ 'reddit user-comments': history([other]) });
    expect(await miss.writer.verify(input('reddit', URL_) as VerifyCommentInput, PROFILE, signal())).toEqual({ found: false, commentUrl: null });
  });

  it('a full page of history is no proof: verify and the duplicate check both fail instead of answering', async () => {
    const full = Array.from({ length: 100 }, (_, i) => ({ url: `https://www.reddit.com/r/x/comments/p${i}/t/c${i}/`, body: 'x' }));
    const verify = setup({ 'reddit user-comments': history(full) });
    const err = await rejection(verify.writer.verify(input('reddit', URL_) as VerifyCommentInput, PROFILE, signal()));
    expect(err).toBeInstanceOf(Error);
    const post = setup({ 'reddit whoami': whoami(), 'reddit read': post_, 'reddit user-comments': history(full) });
    const refused = await rejection(post.writer.post(input('reddit', URL_), PROFILE, signal()));
    expect(refused).toBeInstanceOf(NotPostedError);
    expect(refused).toMatchObject({ code: 'UPSTREAM_BROKEN' });
    expect(post.commands()).not.toContain('reddit comment');
  });
});

describe('x', () => {
  const URL_ = 'https://x.com/someone/status/1900000000000000001';
  const ID = '1900000000000000001';
  const me = (name = 'alice') => envelope([{ screen_name: name }]);
  const thread = (extra: Record<string, unknown>[] = []) =>
    envelope([{ id: ID, author: 'someone', text: 'Ai biết chỗ học Rust?', url: URL_ }, { id: '1900000000000000002', author: 'other', text: 'hi', url: 'https://x.com/other/status/1900000000000000002' }, ...extra]);
  const replyUrl = 'https://x.com/alice/status/1900000000000000009';

  it('checks the account and the conversation, then replies once', async () => {
    const s = setup({ 'twitter profile': me('Alice'), 'twitter thread': thread(), 'twitter reply': envelope([{ status: 'success', url: replyUrl }]) });
    expect(await s.writer.post(input('x', URL_), PROFILE, signal())).toEqual({ commentUrl: replyUrl });
    expect(s.commands()).toEqual(['twitter profile', 'twitter thread', 'twitter reply']);
    expect(positionals(s.calls[1]!)).toEqual([ID]);
    expect(positionals(s.calls[2]!)).toEqual([URL_, 'Thử Rustlings nhé']);
  });

  it('never replies as another account, to a missing post, or a second time', async () => {
    const cases: [Answers, string][] = [
      [{ 'twitter profile': me('someone') }, 'FORBIDDEN'],
      [{ 'twitter profile': me(), 'twitter thread': failure('EMPTY_RESULT', 'none', 66) }, 'NOT_FOUND'],
      [{ 'twitter profile': me(), 'twitter thread': thread([{ id: '1900000000000000003', author: 'alice', text: 'earlier', url: replyUrl }]) }, 'DUPLICATE'],
    ];
    for (const [answers, code] of cases) {
      const s = setup(answers);
      const err = await rejection(s.writer.post(input('x', URL_), PROFILE, signal()));
      expect(err).toMatchObject({ code });
      expect(s.commands()).not.toContain('twitter reply');
    }
  });

  it('a reply that stopped before the click is not posted; a timeout after it is unknown', async () => {
    const run = (answer: SpawnResult) => {
      const s = setup({ 'twitter profile': me(), 'twitter thread': thread(), 'twitter reply': answer });
      return rejection(s.writer.post(input('x', URL_), PROFILE, signal()));
    };
    expect(await run(failure('COMMAND_EXEC', 'Could not find the reply text area. Are you logged in?'))).toMatchObject({ code: 'NEED_LOGIN' });
    expect(await run(failure('COMMAND_EXEC', 'Reply button is disabled or not found.'))).toBeInstanceOf(NotPostedError);
    for (const answer of [failure('TIMEOUT', 'twitter reply timed out after 15s', 75), failure('COMMAND_EXEC', 'Something went wrong. Try again.')]) {
      expect(await run(answer)).not.toBeInstanceOf(NotPostedError);
    }
  });

  it('verify finds any reply by the account in the conversation, even with edited text', async () => {
    const hit = setup({ 'twitter thread': thread([{ id: '1900000000000000009', author: 'alice', text: 'Thử Rustlings nhé', url: replyUrl }]) });
    expect(await hit.writer.verify(input('x', URL_) as VerifyCommentInput, PROFILE, signal())).toEqual({ found: true, commentUrl: replyUrl });
    const edited = setup({ 'twitter thread': thread([{ id: '1900000000000000009', author: '@Alice', text: 'đã sửa', url: replyUrl }]) });
    expect(await edited.writer.verify(input('x', URL_) as VerifyCommentInput, PROFILE, signal())).toEqual({ found: true, commentUrl: replyUrl });
    const miss = setup({ 'twitter thread': thread() });
    expect(await miss.writer.verify(input('x', URL_) as VerifyCommentInput, PROFILE, signal())).toEqual({ found: false, commentUrl: null });
  });

  it('a conversation cut at its limit, or one missing the post, is no proof of absence', async () => {
    const many = Array.from({ length: 99 }, (_, i) => ({ id: `19000000000000001${String(i).padStart(2, '0')}`, author: 'other', text: 'hi', url: URL_ }));
    const cut = envelope([{ id: ID, author: 'someone', text: 'q', url: URL_ }, ...many]);
    const verify = setup({ 'twitter thread': cut });
    expect(await rejection(verify.writer.verify(input('x', URL_) as VerifyCommentInput, PROFILE, signal()))).toBeInstanceOf(Error);
    const post = setup({ 'twitter profile': me(), 'twitter thread': cut });
    const refused = await rejection(post.writer.post(input('x', URL_), PROFILE, signal()));
    expect(refused).toMatchObject({ code: 'UPSTREAM_BROKEN' });
    expect(post.commands()).not.toContain('twitter reply');
    const noTarget = setup({ 'twitter thread': envelope([{ id: '1900000000000000002', author: 'other', text: 'hi', url: URL_ }]) });
    expect(await rejection(noTarget.writer.verify(input('x', URL_) as VerifyCommentInput, PROFILE, signal()))).toBeInstanceOf(Error);
  });
});

describe('textMatches', () => {
  it('accepts the same text, a containing text and a truncated listing body', () => {
    expect(textMatches('  Thử  Rustlings nhé ', 'Thử Rustlings nhé')).toBe(true);
    expect(textMatches(`${'a'.repeat(300)}...`, 'a'.repeat(500))).toBe(true);
    expect(textMatches('Thử', 'Thử Rustlings nhé')).toBe(false);
  });
});
