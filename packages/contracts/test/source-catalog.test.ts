import { describe, expect, it } from 'vitest';
import { CATALOG_SOURCE_KINDS, CHANNEL_CATALOG, Channel, FORUM_SITES, SOCIAL_PLATFORMS, SUGGESTED_SOURCE_KINDS, type ActionSpec } from '../src/index.ts';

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

  it('keeps TikTok search to the back office, read publicly by a keyword', () => {
    const search: ActionSpec = CHANNEL_CATALOG.tiktok.search;
    expect(search.systemOnly).toBe(true);
    expect(search.backends).toEqual(['public']);
    expect(search.params.map((p) => [p.name, p.type, p.required])).toEqual([['q', 'string', true]]);
    expect(Channel.parse('tiktok')).toBe('tiktok');
    expect(Object.keys(CHANNEL_CATALOG.tiktok)).toEqual(['search']);
  });

  it('lists TikTok search in the catalog, but no agent reads TikTok', () => {
    expect(CATALOG_SOURCE_KINDS).toContain('tiktok.search');
    expect((SOCIAL_PLATFORMS as readonly string[]).includes('tiktok')).toBe(false);
  });

  it('never lets the model suggest the new channels', () => {
    expect(SUGGESTED_SOURCE_KINDS.some((k) => k.startsWith('forum.') || k.startsWith('youtube.') || k.startsWith('tiktok.'))).toBe(false);
  });
});
