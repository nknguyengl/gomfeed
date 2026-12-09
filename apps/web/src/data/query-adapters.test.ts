import { describe, expect, it } from 'vitest';

import { FIXTURE_NOW } from '@/test/fixtures/workspace';
import { LEADS_PAGE_SIZE, type LeadsSearch, toItemsHubQuery, toLeadQuery } from './query-adapters';

const LEADS_DEFAULT: LeadsSearch = { status: null, assignee: null, minScore: null, channel: null, since: 'all' };
const HOUR = 3_600_000;

describe('toItemsHubQuery', () => {
  const base = { page: 2, perPage: 50, sort: 'postedAt.desc', channel: 'reddit' };

  it('turns the since preset into a cut-off measured from now', () => {
    expect(toItemsHubQuery({ ...base, since: '24h' }, FIXTURE_NOW)).toEqual({ ...base, since: new Date(FIXTURE_NOW - 24 * HOUR).toISOString() });
    expect(toItemsHubQuery({ ...base, since: '7d' }, FIXTURE_NOW).since).toBe(new Date(FIXTURE_NOW - 7 * 24 * HOUR).toISOString());
  });

  it('leaves a query without a preset as it is', () => {
    expect(toItemsHubQuery(base, FIXTURE_NOW)).toEqual(base);
    expect(toItemsHubQuery({ ...base, since: 'all' }, FIXTURE_NOW)).toEqual(base);
  });
});

describe('toLeadQuery', () => {
  it('sends only the page size for the default search', () => {
    expect(toLeadQuery(LEADS_DEFAULT, null, FIXTURE_NOW)).toEqual({ limit: LEADS_PAGE_SIZE });
  });

  it('passes status, assignee, minimum score and the cursor', () => {
    expect(toLeadQuery({ ...LEADS_DEFAULT, status: 'drafted', assignee: 'me', minScore: 0.6 }, 'abc', FIXTURE_NOW)).toEqual({
      limit: LEADS_PAGE_SIZE,
      status: 'drafted',
      assignee: 'me',
      minScore: 0.6,
      cursor: 'abc',
    });
  });

  it('sends the shared pool and a member id as they are, and a zero minimum', () => {
    const member = 'e0000000-0000-4000-8000-000000000002';
    expect(toLeadQuery({ ...LEADS_DEFAULT, assignee: 'none', minScore: 0 }, null, FIXTURE_NOW)).toEqual({ limit: LEADS_PAGE_SIZE, assignee: 'none', minScore: 0 });
    expect(toLeadQuery({ ...LEADS_DEFAULT, assignee: member }, null, FIXTURE_NOW).assignee).toBe(member);
  });

  it('passes the channel and turns the since preset into a cut-off measured from now', () => {
    expect(toLeadQuery({ ...LEADS_DEFAULT, channel: 'facebook', since: '24h' }, null, FIXTURE_NOW)).toEqual({
      limit: LEADS_PAGE_SIZE,
      channel: 'facebook',
      since: new Date(FIXTURE_NOW - 24 * HOUR).toISOString(),
    });
  });
});
