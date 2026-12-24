import { describe, expect, it } from 'vitest';
import { COMMENT_COUNT_MAX, commentCountOf, withCommentCount, type CommentCount } from '../../src/modules/collect/domain/comment-counts.ts';
import { mapFeedRows, mapRsshubItems } from '../../src/modules/collect/domain/item-mapping.ts';

const T0 = Date.parse('2026-12-01T00:00:00.000Z');
const at = (minutes: number): Date => new Date(T0 + minutes * 60_000);
const mark = (count: number, minutes: number): CommentCount => [count, at(minutes).toISOString()];

describe('the comment counts of a post', () => {
  it('notes a look when the last one is half an hour old, even with the same number', () => {
    expect(withCommentCount([], 2, at(0))).toEqual([mark(2, 0)]);
    expect(withCommentCount([mark(2, 0)], 9, at(29))).toBeNull();
    expect(withCommentCount([mark(2, 0)], 2, at(30))).toEqual([mark(2, 0), mark(2, 30)]);
  });

  it('writes nothing when the feed shows no number', () => {
    expect(withCommentCount([mark(2, 0)], null, at(60))).toBeNull();
    expect(withCommentCount([], undefined, at(0))).toBeNull();
  });

  it('keeps the looks of the last six hours, twelve at most', () => {
    expect(withCommentCount([mark(1, 0), mark(2, 60)], 5, at(361))).toEqual([mark(2, 60), mark(5, 361)]);
    let marks: CommentCount[] = [];
    for (let i = 0; i < 20; i++) marks = withCommentCount(marks, i, at(i * 30)) ?? marks;
    expect(marks).toHaveLength(COMMENT_COUNT_MAX);
    expect(marks.at(-1)).toEqual(mark(19, 570));
  });

  it('takes whole numbers only', () => {
    expect([0, 7, '12', ' 3 '].map(commentCountOf)).toEqual([0, 7, 12, 3]);
    for (const bad of [null, undefined, '', '1,2K', -1, 1.5, Number.NaN, {}]) expect(commentCountOf(bad)).toBeNull();
  });
});

describe('the comment count of a feed entry', () => {
  const countOf = (channel: 'facebook' | 'x' | 'reddit', row: Record<string, unknown>) => mapFeedRows(channel, [{ text: 't', ...row }]).items[0]!.comments;

  it('comes from the row of each channel that shows one, and is null for an agent that does not send it', () => {
    const url = 'https://www.facebook.com/groups/g/posts/1/';
    expect(countOf('facebook', { url, comments: 12 })).toBe(12);
    expect(countOf('facebook', { url })).toBeNull();
    expect(countOf('reddit', { id: 't3_a', url: 'https://www.reddit.com/a', comments: 3 })).toBe(3);
    expect(countOf('x', { id: '1', url: 'https://x.com/u/status/1', replies: 4 })).toBe(4);
  });

  it('comes from RSSHub when the route fills its field', () => {
    const item = { guid: 'facebook:1', link: 'https://www.facebook.com/groups/g/posts/1/', title: 't' };
    expect(mapRsshubItems('facebook', [{ ...item, comments: 5 }, { ...item, guid: 'facebook:2' }]).items.map((i) => i.comments)).toEqual([5, null]);
  });
});
