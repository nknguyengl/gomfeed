import { describe, expect, it } from 'vitest';
import {
  CATALOG_SOURCE_KINDS,
  CHANNEL_CATALOG,
  Channel,
  FeedSource,
  FORUM_SITES,
  feedOfSource,
  isWritePlatform,
  SOCIAL_PLATFORMS,
  SUGGESTED_SOURCE_KINDS,
  WRITE_PLATFORMS,
  WriteCommentInput,
  type ActionSpec,
} from '../src/index.ts';

describe('channel catalog', () => {
  it('reads a forum board by site and board number, publicly', () => {
    const board: ActionSpec = CHANNEL_CATALOG.forum.board;
    expect(board.systemOnly).toBe(true);
    expect(board.backends).toEqual(['public']);
    expect(board.params.map((p) => [p.name, p.type, p.required])).toEqual([
      ['site', 'enum', true],
      ['board', 'string', true],
    ]);
    expect(board.params[0]!.options).toEqual(FORUM_SITES);
  });

  it('lets members add a YouTube channel but keeps YouTube search to the back office', () => {
    const channel: ActionSpec = CHANNEL_CATALOG.youtube.channel;
    const search: ActionSpec = CHANNEL_CATALOG.youtube.search;
    expect(channel.systemOnly).toBe(true);
    expect(search.systemOnly).toBe(true);
    expect(Channel.parse('youtube')).toBe('youtube');
  });

  it('reads TikTok search by a keyword through a member account, never publicly', () => {
    const search: ActionSpec = CHANNEL_CATALOG.tiktok.search;
    expect(search.systemOnly).toBeUndefined();
    expect(search.backends).toEqual(['account']);
    expect(search.params.map((p) => [p.name, p.type, p.required])).toEqual([['q', 'string', true]]);
    expect(Channel.parse('tiktok')).toBe('tiktok');
    expect(Object.keys(CHANNEL_CATALOG.tiktok)).toEqual(['search']);
  });

  it('keeps TikTok out of the industry catalog; agents read it but never post on it', () => {
    expect(CATALOG_SOURCE_KINDS as readonly string[]).not.toContain('tiktok.search');
    expect(SOCIAL_PLATFORMS).toContain('tiktok');
    expect(WRITE_PLATFORMS as readonly string[]).not.toContain('tiktok');
    expect(isWritePlatform('tiktok')).toBe(false);
    expect(isWritePlatform('facebook')).toBe(true);
  });

  it('maps a TikTok search source to the agent feed', () => {
    expect(feedOfSource('tiktok', 'search', { q: 'son nhà' })).toEqual({ source: 'tiktok.search', q: 'son nhà' });
    expect(feedOfSource('tiktok', 'search', {})).toBeNull();
    expect(feedOfSource('tiktok', 'search', { q: 'x'.repeat(101) })).toBeNull();
  });

  it('checks the TikTok query of a feed and refuses a TikTok write', () => {
    expect(FeedSource.parse({ source: 'tiktok.search', q: '  sơn nhà ' })).toEqual({ source: 'tiktok.search', q: 'sơn nhà' });
    expect(FeedSource.safeParse({ source: 'tiktok.search', q: '   ' }).success).toBe(false);
    expect(FeedSource.safeParse({ source: 'tiktok.search', q: 'a\nb' }).success).toBe(false);
    expect(FeedSource.safeParse({ source: 'tiktok.search', q: 'x'.repeat(101) }).success).toBe(false);
    const write = { platform: 'tiktok', url: 'https://www.tiktok.com/@a/video/1', text: 'hi', idempotencyKey: crypto.randomUUID(), account: 'me' };
    expect(WriteCommentInput.safeParse(write).success).toBe(false);
    expect(WriteCommentInput.safeParse({ ...write, platform: 'facebook' }).success).toBe(true);
  });

  it('never lets the model suggest the new channels', () => {
    expect(SUGGESTED_SOURCE_KINDS.some((k) => k.startsWith('forum.') || k.startsWith('youtube.') || k.startsWith('tiktok.'))).toBe(false);
  });
});
