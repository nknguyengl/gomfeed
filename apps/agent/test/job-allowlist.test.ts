import { describe, expect, it } from 'vitest';
import { ReadFeedInput } from '@gomfeed/contracts/agent';
import { admitJob, isAllowedPostUrl, planReadFeed } from '../src/job-allowlist.ts';
import { PROFILE, readJob, repliesJob, writeJob } from './helpers.ts';

const plan = (feed: unknown, limit: number) => planReadFeed(ReadFeedInput.parse({ feed, limit }));

describe('feed allowlist', () => {
  it('maps each feed source to one browser command and caps the limit', () => {
    expect(plan({ source: 'facebook.group', group: '123' }, 99)).toEqual({ site: 'facebook', command: 'group-feed', args: { group: '123', limit: 50 } });
    expect(plan({ source: 'facebook.feed' }, 99)).toEqual({ site: 'facebook', command: 'home-feed', args: { limit: 50 } });
    expect(plan({ source: 'threads.feed' }, 99)).toEqual({ site: 'threads', command: 'home-feed', args: { limit: 50 } });
    expect(plan({ source: 'reddit.feed' }, 100)).toEqual({ site: 'reddit', command: 'home-feed', args: { limit: 100 } });
    expect(plan({ source: 'instagram.explore' }, 70)).toEqual({ site: 'instagram', command: 'explore-feed', args: { limit: 50, details: 10 } });
    expect(plan({ source: 'x.feed' }, 100)).toEqual({ site: 'twitter', command: 'timeline', args: { type: 'for-you', limit: 100 } });
    expect(plan({ source: 'x.feed', type: 'following' }, 5).args).toEqual({ type: 'following', limit: 5 });
    expect(plan({ source: 'tiktok.search', q: ' sơn nhà ' }, 100)).toEqual({ site: 'tiktok', command: 'search-comments', args: { q: 'sơn nhà', limit: 100 } });
  });

  it('accepts only https URLs on the platform hosts, without port or credentials', () => {
    expect(isAllowedPostUrl('facebook', 'https://m.facebook.com/x')).toBe(true);
    expect(isAllowedPostUrl('x', 'https://twitter.com/a/status/1')).toBe(true);
    expect(isAllowedPostUrl('threads', 'https://www.threads.com/@a/post/1')).toBe(true);
    for (const bad of ['http://facebook.com/x', 'https://facebook.com:8443/x', 'https://u:p@facebook.com/x', 'https://facebook.com.evil.io/x', 'https://reddit.com/x', 'nope']) {
      expect(isAllowedPostUrl('facebook', bad)).toBe(false);
    }
  });
});

describe('admitJob', () => {
  const refused = (raw: unknown) => {
    const a = admitJob(raw, [PROFILE]);
    if (a.ok) throw new Error('expected a refusal');
    return a;
  };

  it('admits a valid read for an enrolled profile', () => {
    expect(admitJob(readJob(), [PROFILE]).ok).toBe(true);
  });

  it('refuses unknown kinds, extra fields, unenrolled profiles and foreign hosts, keeping a ref to report', () => {
    for (const raw of [
      readJob({ kind: 'shell.exec' }),
      readJob({ argv: ['--eval'] }),
      readJob({ input: { feed: { source: 'facebook.feed', command: 'eval' }, limit: 5 } }),
      readJob({ profile: 'Other' }),
      writeJob({ input: { ...writeJob().input, url: 'https://evil.example/p' } }),
    ]) {
      const a = refused(raw);
      expect(a.error).toMatchObject({ code: 'BAD_INPUT', retryable: false });
      expect(a.ref).not.toBeNull();
    }
  });

  it('admits read.replies with posting off, and refuses it when the post or the comment link is off the platform', () => {
    expect(admitJob(repliesJob(), [PROFILE]).ok).toBe(true);
    expect(admitJob(repliesJob({ input: { ...repliesJob().input, platform: 'threads', url: 'https://www.threads.com/@a/post/X1', commentUrl: 'https://www.threads.com/@alice/post/X2' } }), [PROFILE]).ok).toBe(true);
    for (const over of [{ url: 'https://evil.example/p' }, { commentUrl: 'https://evil.example/p?comment_id=7' }, { commentUrl: 'https://www.threads.com/@alice/post/X2' }]) {
      const a = refused(repliesJob({ input: { ...repliesJob().input, ...over } }));
      expect(a.error).toMatchObject({ code: 'BAD_INPUT', retryable: false });
      expect(a.kind).toBe('read.replies');
    }
  });

  it('admits a TikTok search read, and refuses a TikTok write or verify before anything runs', () => {
    expect(admitJob(readJob({ input: { feed: { source: 'tiktok.search', q: 'sơn nhà' }, limit: 50 } }), [PROFILE]).ok).toBe(true);
    for (const kind of ['write.comment', 'verify.comment']) {
      const a = admitJob(writeJob({ kind, input: { ...writeJob().input, platform: 'tiktok', url: 'https://www.tiktok.com/@a/video/1' } }), [PROFILE], true);
      if (a.ok) throw new Error('expected a refusal');
      expect(a.error).toMatchObject({ code: 'BAD_INPUT', retryable: false });
    }
  });

  it('admits write.comment and verify.comment on the platform\'s own hosts when posting is on', () => {
    for (const raw of [writeJob(), writeJob({ kind: 'verify.comment' })]) {
      expect(admitJob(raw, [PROFILE], true).ok).toBe(true);
    }
  });

  it('with posting off refuses write.comment as WRITES_OFF, never retried, and still admits reads and verifies', () => {
    for (const writes of [false, undefined]) {
      const a = admitJob(writeJob(), [PROFILE], writes);
      if (a.ok) throw new Error('expected a refusal');
      expect(a.error).toMatchObject({ code: 'WRITES_OFF', retryable: false });
      expect(a.ref).toMatchObject({ id: writeJob().id, leaseToken: writeJob().leaseToken });
      expect(a.kind).toBe('write.comment');
      expect(admitJob(writeJob({ kind: 'verify.comment' }), [PROFILE], writes).ok).toBe(true);
      expect(admitJob(readJob(), [PROFILE], writes).ok).toBe(true);
    }
  });

  it('a malformed write is still BAD_INPUT, whatever the switch says', () => {
    const a = admitJob(writeJob({ input: { ...writeJob().input, url: 'https://evil.example/p' } }), [PROFILE], false);
    expect(a).toMatchObject({ ok: false, error: { code: 'BAD_INPUT' } });
  });

  it('has no ref to report when the job cannot even be identified', () => {
    expect(refused({ kind: 'read.feed' }).ref).toBeNull();
    expect(refused('garbage').ref).toBeNull();
  });
});
