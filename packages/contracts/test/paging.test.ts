import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  AgentJobList,
  AgentJobQuery,
  ItemPage,
  ItemQuery,
  OutreachQuery,
  csvOf,
  pageOf,
  pageQuery,
} from '../src/index.ts';

describe('page queries', () => {
  const Query = pageQuery(['createdAt', 'name'], { field: 'createdAt', dir: 'desc' });

  it('defaults to the first page of 50 in the endpoint order', () => {
    expect(Query.parse({})).toEqual({ page: 1, perPage: 50, sort: { field: 'createdAt', dir: 'desc' } });
    expect(Query.parse({ page: '3', perPage: '100', sort: 'name.asc' })).toEqual({ page: 3, perPage: 100, sort: { field: 'name', dir: 'asc' } });
  });

  it('refuses pages below 1, more than 100 rows and fractions', () => {
    for (const bad of [{ page: '0' }, { page: '-1' }, { page: '1.5' }, { perPage: '0' }, { perPage: '101' }, { perPage: '9999' }, { page: 'x' }]) {
      expect(Query.safeParse(bad).success).toBe(false);
    }
  });

  it('refuses a sort outside the allow-list or in another shape', () => {
    for (const sort of ['id.desc', 'createdAt', 'createdAt.up', 'name.asc,createdAt.desc', 'createdAt.desc.asc', '', 'name.ASC', 'created_at.desc']) {
      expect(Query.safeParse({ sort }).success).toBe(false);
    }
  });

  it('refuses unknown keys, the old cursor paging included', () => {
    expect(Query.safeParse({ cursor: 'abc' }).success).toBe(false);
    expect(ItemQuery.safeParse({ limit: '50' }).success).toBe(false);
    expect(OutreachQuery.safeParse({ cursor: 'abc' }).success).toBe(false);
    expect(AgentJobQuery.safeParse({ limit: '50' }).success).toBe(false);
  });
});

describe('comma-separated filters', () => {
  const States = csvOf(z.enum(['a', 'b', 'c']));

  it('parses to a de-duplicated array of known values', () => {
    expect(States.parse('a')).toEqual(['a']);
    expect(States.parse('a,b, c,a')).toEqual(['a', 'b', 'c']);
  });

  it('refuses unknown and empty values', () => {
    for (const bad of ['', 'a,', 'a,,b', 'd', 'a,d']) expect(States.safeParse(bad).success).toBe(false);
  });

  it('takes at most 20 values', () => {
    const Ids = csvOf(z.string().regex(/^v\d+$/));
    const values = (n: number) => Array.from({ length: n }, (_, i) => `v${i}`).join(',');
    expect(Ids.parse(values(20))).toHaveLength(20);
    expect(Ids.safeParse(values(21)).success).toBe(false);
  });

  it('is wired into the endpoint queries', () => {
    expect(ItemQuery.parse({ channel: 'facebook,reddit', topic: 'ai' })).toMatchObject({ channel: ['facebook', 'reddit'], topic: ['ai'] });
    expect(ItemQuery.safeParse({ channel: 'bogus' }).success).toBe(false);
    expect(ItemQuery.parse({ sort: 'postedAt.asc' }).sort).toEqual({ field: 'postedAt', dir: 'asc' });
    expect(ItemQuery.safeParse({ q: 'x'.repeat(201) }).success).toBe(false);
    expect(OutreachQuery.parse({ state: 'posted,failed', sort: 'finishedAt.desc' })).toMatchObject({ state: ['posted', 'failed'], sort: { field: 'finishedAt', dir: 'desc' } });
    expect(AgentJobQuery.parse({ state: 'failed', kind: 'read.feed,write.comment' })).toMatchObject({ state: ['failed'], kind: ['read.feed', 'write.comment'] });
    expect(AgentJobQuery.safeParse({ kind: 'read.everything' }).success).toBe(false);
  });
});

describe('pages', () => {
  it('answers items with total, page and perPage, and nothing else', () => {
    const Page = pageOf(z.string());
    expect(Page.parse({ items: [], total: 7, page: 2, perPage: 50 })).toEqual({ items: [], total: 7, page: 2, perPage: 50 });
    expect(Page.safeParse({ items: [], total: 7, page: 2, perPage: 50, nextCursor: null }).success).toBe(false);
    expect(Page.safeParse({ items: [], page: 1, perPage: 50 }).success).toBe(false);
    expect(ItemPage.safeParse({ items: [], nextCursor: null }).success).toBe(false);
    expect(AgentJobList.parse({ items: [], total: 0, page: 1, perPage: 50 }).total).toBe(0);
  });
});
