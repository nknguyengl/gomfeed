import { AgentJobQuery, AuditQuery, ItemQuery, OutreachQuery } from '@gomfeed/contracts';
import { describe, expect, it } from 'vitest';

import { hasHubFilters, type HubQueryMap, hubQueryFromUrl, type ParsedTableQuery, toHubPageQuery } from './data-table-hub-query';
import { AGENT_JOBS_TABLE, AUDIT_TABLE, ITEMS_TABLE, OUTREACH_HISTORY_TABLE } from './search-params';

const MAP: HubQueryMap<'createdAt' | 'finishedAt'> = {
  sortFields: ['createdAt', 'finishedAt'],
  defaultSort: { field: 'createdAt', dir: 'desc' },
  filters: {
    state: { kind: 'csv', values: ['queued', 'failed', 'succeeded'] },
    agentId: { kind: 'one', values: (value) => value.startsWith('agent-'), param: 'agent' },
    at: { kind: 'dateRange', from: 'from', to: 'to' },
  },
  extras: { q: { values: (value) => value.length <= 10 } },
};

const parsed = (over: Partial<ParsedTableQuery> = {}): ParsedTableQuery => ({ page: 1, perPage: 50, sorting: [], filters: [], ...over });

describe('toHubPageQuery', () => {
  it('always sends a page, a page size and the default sort', () => {
    expect(toHubPageQuery(parsed(), {}, MAP)).toEqual({ page: 1, perPage: 50, sort: 'createdAt.desc' });
  });

  it('sends the first sort level only, and the default for an unknown field', () => {
    const sorting = [
      { id: 'finishedAt', desc: false },
      { id: 'createdAt', desc: true },
    ];
    expect(toHubPageQuery(parsed({ sorting }), {}, MAP).sort).toBe('finishedAt.asc');
    expect(toHubPageQuery(parsed({ sorting: [{ id: 'hostname', desc: true }] }), {}, MAP).sort).toBe('createdAt.desc');
  });

  it('sends no sort without a default, so the endpoint keeps its usual order', () => {
    const map: HubQueryMap<'name'> = { sortFields: ['name'] };
    expect(toHubPageQuery(parsed(), {}, map)).toEqual({ page: 1, perPage: 50 });
    expect(toHubPageQuery(parsed({ sorting: [{ id: 'hostname', desc: false }] }), {}, map)).toEqual({ page: 1, perPage: 50 });
    expect(toHubPageQuery(parsed({ sorting: [{ id: 'name', desc: true }] }), {}, map).sort).toBe('name.desc');
  });

  it('encodes a screen key the way the hub spells it', () => {
    const map: HubQueryMap<'name'> = { sortFields: ['name'], extras: { enabled: { values: ['on', 'off'], encode: (value) => String(value === 'on') } } };
    expect(toHubPageQuery(parsed(), { enabled: 'off' }, map)).toEqual({ page: 1, perPage: 50, enabled: 'false' });
    expect(toHubPageQuery(parsed(), { enabled: 'any' }, map)).toEqual({ page: 1, perPage: 50 });
  });

  it('tells a narrowed query from paging alone', () => {
    expect(hasHubFilters({ page: 2, perPage: 10, sort: 'name.asc' })).toBe(false);
    expect(hasHubFilters({ page: 1, perPage: 50, q: 'nha' })).toBe(true);
  });

  it('reads a page below 1 as 1 and a page size outside 1-100 as the default', () => {
    expect(toHubPageQuery(parsed({ page: 0, perPage: 500 }), {}, MAP)).toMatchObject({ page: 1, perPage: 50 });
    expect(toHubPageQuery(parsed({ page: 3, perPage: 0 }), {}, MAP)).toMatchObject({ page: 3, perPage: 50 });
    expect(toHubPageQuery(parsed({ page: 3, perPage: 20 }), {}, MAP)).toMatchObject({ page: 3, perPage: 20 });
  });

  it('sends several values comma-separated, known ones only, without repeats, in a stable order', () => {
    const filters: ParsedTableQuery['filters'] = [{ id: 'state', value: ['succeeded', 'bogus', 'failed', 'failed'], variant: 'select', operator: 'inArray', filterId: 's' }];
    expect(toHubPageQuery(parsed({ filters }), {}, MAP).state).toBe('failed,succeeded');
  });

  it('leaves out a filter with only unknown values, or an operator the hub does not take', () => {
    expect(toHubPageQuery(parsed({ filters: [{ id: 'state', value: ['bogus'], variant: 'select', operator: 'inArray', filterId: 's' }] }), {}, MAP)).not.toHaveProperty('state');
    expect(toHubPageQuery(parsed({ filters: [{ id: 'state', value: ['failed'], variant: 'select', operator: 'notInArray', filterId: 's' }] }), {}, MAP)).not.toHaveProperty('state');
    expect(toHubPageQuery(parsed({ filters: [{ id: 'kind', value: ['x'], variant: 'select', operator: 'inArray', filterId: 'k' }] }), {}, MAP)).not.toHaveProperty('kind');
  });

  it('sends a one-value filter under the hub name, and drops it with more than one value', () => {
    const one = toHubPageQuery(parsed({ filters: [{ id: 'agentId', value: ['agent-1'], variant: 'select', operator: 'inArray', filterId: 'a' }] }), {}, MAP);
    expect(one).toMatchObject({ agent: 'agent-1' });
    const two = toHubPageQuery(parsed({ filters: [{ id: 'agentId', value: ['agent-1', 'agent-2'], variant: 'select', operator: 'inArray', filterId: 'a' }] }), {}, MAP);
    expect(two).not.toHaveProperty('agent');
  });

  it('turns calendar days into instants of the app time zone (UTC+7)', () => {
    const between = toHubPageQuery(parsed({ filters: [{ id: 'at', value: ['2026-12-01', '2026-12-02'], variant: 'date', operator: 'isBetween', filterId: 'd' }] }), {}, MAP);
    expect(between).toMatchObject({ from: '2026-11-30T17:00:00.000Z', to: '2026-12-02T17:00:00.000Z' });
    const day = toHubPageQuery(parsed({ filters: [{ id: 'at', value: '2026-12-03', variant: 'date', operator: 'eq', filterId: 'd' }] }), {}, MAP);
    expect(day).toMatchObject({ from: '2026-12-02T17:00:00.000Z', to: '2026-12-03T17:00:00.000Z' });
    const after = toHubPageQuery(parsed({ filters: [{ id: 'at', value: '2026-12-03', variant: 'date', operator: 'gte', filterId: 'd' }] }), {}, MAP);
    expect(after).toEqual({ page: 1, perPage: 50, sort: 'createdAt.desc', from: '2026-12-02T17:00:00.000Z' });
  });

  it('drops a day that is not a calendar day', () => {
    for (const value of ['2026-02-31', 'yesterday', '1764720000000']) {
      const query = toHubPageQuery(parsed({ filters: [{ id: 'at', value, variant: 'date', operator: 'eq', filterId: 'd' }] }), {}, MAP);
      expect(query).not.toHaveProperty('from');
    }
  });

  it('sends a screen key trimmed when it passes, and leaves out a blank or refused one', () => {
    expect(toHubPageQuery(parsed(), { q: '  nhà  ' }, MAP).q).toBe('nhà');
    expect(toHubPageQuery(parsed(), { q: '   ' }, MAP)).not.toHaveProperty('q');
    expect(toHubPageQuery(parsed(), { q: 'far too long text' }, MAP)).not.toHaveProperty('q');
    expect(toHubPageQuery(parsed(), { q: null }, MAP)).not.toHaveProperty('q');
  });
});

describe('hubQueryFromUrl', () => {
  it('reads an items link the way the hub expects it, and ignores what it does not know', () => {
    const query = hubQueryFromUrl(
      { page: '2', perPage: '20', sort: 'postedAt.desc', channel: 'inArray.reddit,bogus,x', topic: 'inArray.ai,tech', match: 'industry', since: '7d', source: 'nope', q: ' web ' },
      ITEMS_TABLE,
    );
    expect(query).toEqual({ page: 2, perPage: 20, sort: 'postedAt.desc', channel: 'reddit,x', match: 'industry', since: '7d', q: 'web' });
  });

  it('turns an old one-value link into the same filter', () => {
    expect(hubQueryFromUrl({ channel: 'reddit' }, ITEMS_TABLE)).toMatchObject({ channel: 'reddit' });
    expect(hubQueryFromUrl({ state: 'failed', accountId: 'E0000000-0000-4000-8000-000000000002' }, OUTREACH_HISTORY_TABLE)).toMatchObject({
      state: 'failed',
      accountId: 'E0000000-0000-4000-8000-000000000002',
    });
  });

  it('survives junk in every key with the default query', () => {
    const junk = { page: '-4', perPage: 'lots', sort: '{"oops"', channel: '%%%', topic: 'inArray.', since: 'forever', match: 'all', source: '1' };
    expect(hubQueryFromUrl(junk, ITEMS_TABLE)).toEqual({ page: 1, perPage: 50, sort: 'firstSeenAt.desc' });
  });

  it('keeps the job table keys under its jobs prefix', () => {
    const query = hubQueryFromUrl({ state: 'failed', 'jobs.state': 'inArray.failed,unknown', 'jobs.page': '3', 'jobs.sort': 'finishedAt.asc' }, AGENT_JOBS_TABLE);
    expect(query).toEqual({ page: 3, perPage: 50, sort: 'finishedAt.asc', state: 'failed,unknown' });
  });

  it('builds queries every hub contract accepts', () => {
    const items = hubQueryFromUrl({ sort: 'postedAt.asc', channel: 'inArray.reddit,x', match: 'industry', source: 'e0000000-0000-4000-8000-000000000002' }, ITEMS_TABLE);
    expect(ItemQuery.safeParse({ ...items, since: undefined }).success).toBe(true);
    const audit = hubQueryFromUrl({ action: 'inArray.source.create,member.remove', at: 'isBetween.2026-12-01,2026-12-03', sort: 'at.asc' }, AUDIT_TABLE);
    expect(audit).toMatchObject({ action: 'member.remove,source.create', from: '2026-11-30T17:00:00.000Z', to: '2026-12-03T17:00:00.000Z' });
    expect(AuditQuery.safeParse(audit).success).toBe(true);
    const outreach = hubQueryFromUrl({ state: 'inArray.posted,failed', sort: 'notBefore.asc' }, OUTREACH_HISTORY_TABLE);
    expect(OutreachQuery.safeParse(outreach).success).toBe(true);
    const jobs = hubQueryFromUrl({ 'jobs.kind': 'inArray.read.feed', 'jobs.agentId': 'e0000000-0000-4000-8000-000000000002' }, AGENT_JOBS_TABLE);
    expect(jobs).toMatchObject({ kind: 'read.feed', agentId: 'e0000000-0000-4000-8000-000000000002' });
    expect(AgentJobQuery.safeParse(jobs).success).toBe(true);
  });
});
