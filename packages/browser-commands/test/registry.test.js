// The package entry registers every command the agent runs, each saying whether it reads or writes.
import { describe, expect, it } from 'vitest';
import { commands } from '../index.js';
import { cli, Strategy } from '../registry.js';
import { ArgumentError, AuthRequiredError, CliError, EmptyResultError } from '../errors.js';

const EXPECTED = {
  'facebook/group-feed': 'read',
  'facebook/home-feed': 'read',
  'reddit/home-feed': 'read',
  'threads/home-feed': 'read',
  'instagram/explore-feed': 'read',
  'facebook/post-comment': 'write',
  'facebook/find-comment': 'read',
  'facebook/comment-replies': 'read',
  'threads/post-comment': 'write',
  'threads/find-comment': 'read',
  'threads/comment-replies': 'read',
  'instagram/post-comment': 'write',
  'instagram/find-comment': 'read',
  'twitter/timeline': 'read',
  'twitter/profile': 'read',
  'twitter/thread': 'read',
  'twitter/reply': 'write',
  'reddit/whoami': 'read',
  'reddit/read': 'read',
  'reddit/user-comments': 'read',
  'reddit/comment': 'write',
  'tiktok/search-comments': 'read',
};

describe('commands', () => {
  it('registers every command once, with its access and a func', () => {
    const got = Object.fromEntries(commands.map((c) => [`${c.site}/${c.name}`, c.access]));
    expect(got).toEqual(EXPECTED);
    expect(commands).toHaveLength(Object.keys(EXPECTED).length);
    for (const c of commands) {
      expect(typeof c.func).toBe('function');
      expect(Array.isArray(c.args)).toBe(true);
    }
  });

  it('never lets a write command open a page on its own before it runs', () => {
    for (const c of commands.filter((c) => c.access === 'write')) expect(c.navigateBefore).toBe(false);
  });
});

describe('cli', () => {
  const func = async () => [];

  it('refuses a command that does not say whether it reads or writes, or that is registered twice', () => {
    expect(() => cli({ site: 't', name: 'no-access', func })).toThrow(/must declare access/);
    cli({ site: 't', name: 'twice', access: 'read', func });
    expect(() => cli({ site: 't', name: 'twice', access: 'read', func })).toThrow(/registered twice/);
  });

  it('starts a cookie command on its domain unless it says otherwise', () => {
    expect(cli({ site: 't', name: 'cookie', access: 'read', domain: 'x.com', strategy: Strategy.COOKIE, func }).navigateBefore).toBe('https://x.com');
    expect(cli({ site: 't', name: 'default', access: 'read', domain: 'x.com', func }).navigateBefore).toBe('https://x.com');
    expect(cli({ site: 't', name: 'ui', access: 'read', domain: 'x.com', strategy: Strategy.UI, func }).navigateBefore).toBe(false);
    expect(cli({ site: 't', name: 'off', access: 'read', domain: 'x.com', navigateBefore: false, func }).navigateBefore).toBe(false);
  });
});

describe('errors', () => {
  it('carry the code and exit status the agent maps', () => {
    const cases = [
      [new ArgumentError('bad'), 'ARGUMENT', 2],
      [new AuthRequiredError('www.reddit.com'), 'AUTH_REQUIRED', 77],
      [new EmptyResultError('reddit home-feed'), 'EMPTY_RESULT', 66],
      [new CliError('SC_NEED_LOGIN', 'log in', undefined, 77), 'SC_NEED_LOGIN', 77],
    ];
    for (const [err, code, exitCode] of cases) {
      expect(err).toBeInstanceOf(CliError);
      expect(err).toMatchObject({ code, exitCode });
    }
    expect(new AuthRequiredError('www.reddit.com').message).toBe('Not logged in to www.reddit.com');
    expect(new EmptyResultError('reddit home-feed').name).toBe('EmptyResultError');
  });
});
