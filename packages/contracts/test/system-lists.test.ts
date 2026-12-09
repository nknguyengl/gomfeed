import { describe, expect, it } from 'vitest';
import {
  PoolFeedQuery,
  SYSTEM_AUDIT_RANGE_DAYS,
  SystemAuditQuery,
  SystemIndustryQuery,
  SystemIndustrySourceQuery,
  SystemUserQuery,
  SystemWorkspaceQuery,
} from '../src/index.ts';

const ws = '0a0a0a0a-0000-4000-8000-00000000000a';
const DAY_MS = 86_400_000;

describe('system list queries', () => {
  it('defaults each list to its usual order', () => {
    expect(SystemWorkspaceQuery.parse({})).toMatchObject({ page: 1, perPage: 50, sort: { field: 'createdAt', dir: 'desc' } });
    expect(SystemUserQuery.parse({}).sort).toEqual({ field: 'createdAt', dir: 'asc' });
    expect(SystemIndustryQuery.parse({}).sort).toEqual({ field: 'createdAt', dir: 'desc' });
    expect(SystemIndustrySourceQuery.parse({}).sort).toEqual({ field: 'createdAt', dir: 'asc' });
    expect(PoolFeedQuery.parse({}).sort).toEqual({ field: 'nextRunAt', dir: 'asc' });
  });

  it('takes only the sort fields of its allow-list', () => {
    expect(SystemWorkspaceQuery.parse({ sort: 'name.asc' }).sort).toEqual({ field: 'name', dir: 'asc' });
    expect(SystemWorkspaceQuery.safeParse({ sort: 'trialEndsAt.asc' }).success).toBe(false);
    expect(SystemUserQuery.parse({ sort: 'email.desc' }).sort).toEqual({ field: 'email', dir: 'desc' });
    expect(PoolFeedQuery.parse({ sort: 'postCount.desc' }).sort).toEqual({ field: 'postCount', dir: 'desc' });
    expect(SystemWorkspaceQuery.safeParse({ sort: 'memberCount.asc' }).success).toBe(false);
    expect(SystemUserQuery.safeParse({ sort: 'name.asc' }).success).toBe(false);
    expect(SystemAuditQuery.safeParse({ workspaceId: ws, sort: 'action.asc' }).success).toBe(false);
  });

  it('refuses unknown parameters and pages over 100 rows', () => {
    expect(SystemWorkspaceQuery.safeParse({ owner: 'x' }).success).toBe(false);
    expect(SystemUserQuery.safeParse({ perPage: '101' }).success).toBe(false);
  });

  it('parses the filters', () => {
    expect(SystemWorkspaceQuery.parse({ state: 'deleted', q: ' acme ' })).toMatchObject({ state: 'deleted', q: 'acme' });
    expect(SystemWorkspaceQuery.safeParse({ industryId: 'spa' }).success).toBe(false);
    expect(SystemUserQuery.parse({ q: ' an ' }).q).toBe('an');
    expect(SystemUserQuery.safeParse({ verified: 'false' }).success).toBe(false);
    expect(SystemIndustryQuery.safeParse({ status: 'archived' }).success).toBe(false);
    expect(SystemIndustrySourceQuery.parse({ channel: 'facebook', enabled: 'true' })).toMatchObject({ channel: 'facebook', enabled: true });
  });
});

describe('system audit query', () => {
  const now = Date.now();
  const iso = (ms: number) => new Date(ms).toISOString();

  it('reads one workspace over any span', () => {
    expect(SystemAuditQuery.safeParse({ workspaceId: ws }).success).toBe(true);
    expect(SystemAuditQuery.safeParse({ workspaceId: ws, from: iso(now - 400 * DAY_MS) }).success).toBe(true);
  });

  it('needs `from` and a bounded span without a workspace', () => {
    expect(SystemAuditQuery.safeParse({}).success).toBe(false);
    expect(SystemAuditQuery.safeParse({ scope: 'system' }).success).toBe(false);
    expect(SystemAuditQuery.safeParse({ scope: 'system', from: iso(now - DAY_MS) }).success).toBe(true);
    expect(SystemAuditQuery.safeParse({ from: iso(now - (SYSTEM_AUDIT_RANGE_DAYS + 1) * DAY_MS) }).success).toBe(false);
    const from = now - 90 * DAY_MS;
    expect(SystemAuditQuery.safeParse({ from: iso(from), to: iso(from + SYSTEM_AUDIT_RANGE_DAYS * DAY_MS) }).success).toBe(true);
    expect(SystemAuditQuery.safeParse({ from: iso(from), to: iso(from + (SYSTEM_AUDIT_RANGE_DAYS + 1) * DAY_MS) }).success).toBe(false);
  });

  it('refuses contradictions', () => {
    expect(SystemAuditQuery.safeParse({ scope: 'system', workspaceId: ws }).success).toBe(false);
    expect(SystemAuditQuery.safeParse({ workspaceId: ws, from: iso(now), to: iso(now - DAY_MS) }).success).toBe(false);
    expect(SystemAuditQuery.safeParse({ workspaceId: ws, actorType: 'robot' }).success).toBe(false);
    expect(SystemAuditQuery.parse({ workspaceId: ws, action: 'user.listed,workspace.viewed' }).action).toEqual(['user.listed', 'workspace.viewed']);
  });
});
