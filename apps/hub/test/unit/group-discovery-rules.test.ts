import { describe, expect, it } from 'vitest';
import { fitIndustryIds, GROUP_QUERIES_MAX, GroupQueriesReply, groupFitMessages } from '../../src/modules/discovery/domain/group-prompts.ts';
import {
  canonicalGroupKey,
  groupKeyOf,
  nameFilterHit,
  nextProbeAfter,
  reviewVerdict,
  sampleVerdict,
} from '../../src/modules/discovery/domain/group-rules.ts';

describe('groupKeyOf', () => {
  it('reads the key of a group link on any subdomain, lower-cased', () => {
    expect(groupKeyOf('https://www.facebook.com/groups/NhaDatMau/posts/123/')).toBe('nhadatmau');
    expect(groupKeyOf('https://m.facebook.com/groups/1234567890?ref=share')).toBe('1234567890');
    expect(groupKeyOf('facebook.com/groups/cu.dan-q7_hcm')).toBe('cu.dan-q7_hcm');
  });

  it('takes a bare slug', () => {
    expect(groupKeyOf('  HoiDapQ7 ')).toBe('hoidapq7');
  });

  it('refuses pages of Facebook, other sites and keys the catalog would not accept', () => {
    expect(groupKeyOf('https://www.facebook.com/groups/discover')).toBeNull();
    expect(groupKeyOf('https://www.facebook.com/groups/feed/')).toBeNull();
    expect(groupKeyOf('https://example.com/groups/abc')).toBeNull();
    expect(groupKeyOf('https://notfacebook.com/groups/abc')).toBeNull();
    expect(groupKeyOf('https://www.facebook.com/groups/h%E1%BB%99i')).toBeNull();
    expect(groupKeyOf('https://www.facebook.com/groups/%E0%A4%A')).toBeNull();
    expect(groupKeyOf('a')).toBeNull();
    expect(groupKeyOf('..')).toBeNull();
    expect(groupKeyOf('https://www.facebook.com/profile.php?id=1')).toBeNull();
  });
});

describe('canonicalGroupKey', () => {
  it('is the key most post links agree on', () => {
    const urls = [
      'https://www.facebook.com/groups/123/posts/1/',
      'https://www.facebook.com/groups/123/posts/2/',
      'https://www.facebook.com/groups/vanity/posts/3/',
      'https://www.facebook.com/photo/?fbid=4',
    ];
    expect(canonicalGroupKey(urls)).toBe('123');
  });

  it('is null when no link names a group', () => {
    expect(canonicalGroupKey(['https://www.facebook.com/photo/?fbid=4'])).toBeNull();
  });
});

describe('nameFilterHit', () => {
  it('matches the filter terms with or without accents', () => {
    expect(nameFilterHit('TUYỂN DỤNG Hà Nội')).toBe('tuyển dụng');
    expect(nameFilterHit('Viec lam Q7')).toBe('việc làm');
    expect(nameFilterHit('Thanh lý đồ cũ')).toBe('thanh lý');
  });

  it('passes other names', () => {
    expect(nameFilterHit('Review nhà đất Q7')).toBeNull();
    expect(nameFilterHit(null)).toBeNull();
  });
});

describe('sampleVerdict', () => {
  it('keeps a group at 15% buyer posts', () => {
    expect(sampleVerdict(3, 20)).toBe('eligible');
    expect(sampleVerdict(2, 20)).toBe('rejected');
    expect(sampleVerdict(2, 13)).toBe('eligible');
  });

  it('does not judge fewer than 10 scored posts', () => {
    expect(sampleVerdict(9, 9)).toBe('not_judged');
  });
});

describe('nextProbeAfter', () => {
  const now = new Date('2026-12-03T00:00:00Z');
  const days = (d: Date | null) => (d ? (d.getTime() - now.getTime()) / 86_400_000 : null);

  it('retries a first failure after 7 days', () => {
    expect(days(nextProbeAfter('unreadable', 1, now))).toBe(7);
    expect(days(nextProbeAfter('too_few_posts', 1, now))).toBe(7);
  });

  it('then waits 90 days for an unreadable group and gives up on a quiet one', () => {
    expect(days(nextProbeAfter('unreadable', 2, now))).toBe(90);
    expect(nextProbeAfter('too_few_posts', 2, now)).toBeNull();
  });
});

describe('reviewVerdict', () => {
  it('retires a group whose reads all failed', () => {
    expect(reviewVerdict({ newPosts: 0, readsFailing: true, lastErrorCode: 'UPSTREAM_BROKEN' })).toEqual({
      verdict: 'retired',
      reason: 'reads failed for 7 days (UPSTREAM_BROKEN)',
    });
  });

  it('retires a group with fewer than 5 new posts', () => {
    expect(reviewVerdict({ newPosts: 4, readsFailing: false, lastErrorCode: null })).toEqual({ verdict: 'retired', reason: '4 new posts in 7 days' });
  });

  it('keeps a group with 5 new posts, whatever its buyer rate', () => {
    expect(reviewVerdict({ newPosts: 5, readsFailing: true, lastErrorCode: null })).toEqual({ verdict: 'kept', reason: '5 new posts in 7 days' });
  });
});

describe('discovery prompts', () => {
  const industries = [
    { id: 'a', nameEn: 'Interior design', leadDefinition: 'Asks for a designer.' },
    { id: 'b', nameEn: 'Moving', leadDefinition: 'Asks for movers.' },
    { id: 'c', nameEn: 'Cleaning', leadDefinition: 'Asks for cleaners.' },
  ];

  it('keeps known industry ids of a fit reply, each once, at most 2', () => {
    expect(fitIndustryIds({ industryIds: ['x', ' a', 'a', 'c', 'b'] }, industries)).toEqual(['a', 'c']);
  });

  it('gives the fit prompt the industries and at most 12 short posts', () => {
    const posts = Array.from({ length: 20 }, (_, n) => `post ${n} ${'x'.repeat(500)}`);
    const { user } = groupFitMessages('Hội cư dân', posts, industries);
    expect(user).toContain('- id b: Moving. Lead: Asks for movers.');
    expect(user).toContain('12. post 11');
    expect(user).not.toContain('13. post 12');
    expect(user.split('\n').every((line) => line.length < 450)).toBe(true);
  });

  it('cleans the queries of a reply', () => {
    const queries = ['  Review  Nội Thất ', 'review nội thất', 'ab', 'x'.repeat(81), ...Array.from({ length: 20 }, (_, n) => `hỏi đáp ${n}`)];
    const reply = GroupQueriesReply.parse({ queries });
    expect(reply.queries[0]).toBe('review nội thất');
    expect(reply.queries).toHaveLength(GROUP_QUERIES_MAX);
    expect(reply.queries).not.toContain('ab');
  });
});
