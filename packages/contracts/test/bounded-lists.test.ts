import { describe, expect, it } from 'vitest';
import {
  AgentList,
  AgentPage,
  AgentQuery,
  BooleanParam,
  InvitationQuery,
  LlmProviderList,
  LlmProviderPage,
  LlmProviderQuery,
  MemberPage,
  MemberQuery,
  OutreachBudgetList,
  OutreachBudgetPage,
  OutreachBudgetQuery,
  SocialAccountList,
  SocialAccountPage,
  SocialAccountQuery,
  SourceList,
  SourcePage,
  SourceQuery,
} from '../src/index.ts';

describe('bounded list queries', () => {
  it('leave page and sort out when the query names none', () => {
    expect(SourceQuery.parse({})).toEqual({ perPage: 50 });
    expect(AgentQuery.parse({ page: '2', perPage: '10' })).toEqual({ page: 2, perPage: 10 });
    expect(LlmProviderQuery.parse({ sort: 'name.asc' })).toEqual({ perPage: 50, sort: { field: 'name', dir: 'asc' } });
  });

  it('refuse a sort outside each allow-list, bad pages and unknown keys', () => {
    expect(SourceQuery.safeParse({ sort: 'label.asc' }).success).toBe(false);
    expect(SourceQuery.parse({ sort: 'itemCount.desc' }).sort).toEqual({ field: 'itemCount', dir: 'desc' });
    expect(SocialAccountQuery.safeParse({ sort: 'createdAt.asc' }).success).toBe(false);
    expect(AgentQuery.safeParse({ sort: 'version.asc' }).success).toBe(false);
    expect(OutreachBudgetQuery.parse({ sort: 'nextSlotAt.asc' }).sort).toEqual({ field: 'nextSlotAt', dir: 'asc' });
    expect(OutreachBudgetQuery.safeParse({ sort: 'usedLastHour.asc' }).success).toBe(false);
    expect(SourceQuery.safeParse({ page: '0' }).success).toBe(false);
    expect(SourceQuery.safeParse({ perPage: '101' }).success).toBe(false);
    expect(SourceQuery.safeParse({ cursor: 'x' }).success).toBe(false);
  });

  it('parse each endpoint filter', () => {
    expect(SourceQuery.parse({ q: ' nguon ', enabled: 'false', channel: 'facebook,reddit' })).toMatchObject({ q: 'nguon', enabled: false, channel: ['facebook', 'reddit'] });
    expect(SocialAccountQuery.parse({ platform: 'x', health: 'locked,ready', assigned: 'true' })).toMatchObject({ platform: ['x'], health: ['locked', 'ready'], assigned: true });
    expect(SocialAccountQuery.safeParse({ health: 'sick' }).success).toBe(false);
    expect(AgentQuery.parse({ status: 'online,revoked', writes: 'false' })).toMatchObject({ status: ['online', 'revoked'], writes: false });
    expect(LlmProviderQuery.parse({ kind: 'ollama' })).toMatchObject({ kind: ['ollama'] });
    expect(OutreachBudgetQuery.safeParse({ platform: 'myspace' }).success).toBe(false);
  });

  it('take yes/no filters as true or false only', () => {
    expect(BooleanParam.parse('true')).toBe(true);
    for (const bad of ['1', 'yes', 'TRUE', '']) expect(BooleanParam.safeParse(bad).success).toBe(false);
  });
});

describe('bounded list answers', () => {
  it('keep the list contract without paging keys, and add them in the page contract', () => {
    expect(SourceList.safeParse({ items: [], collecting: true, total: 0 }).success).toBe(false);
    expect(SourcePage.parse({ items: [], collecting: true, total: 0, page: 1, perPage: 50 })).toEqual({ items: [], collecting: true, total: 0, page: 1, perPage: 50 });
    expect(SourcePage.safeParse({ items: [], total: 0, page: 1, perPage: 50 }).success).toBe(false);
    expect(SocialAccountPage.parse({ items: [], total: 3, page: 1, perPage: 50 }).total).toBe(3);
    expect(SocialAccountList.safeParse({ items: [], page: 1 }).success).toBe(false);
    expect(AgentPage.parse({ items: [], minVersion: '0.2.0', total: 0, page: 1, perPage: 50 }).minVersion).toBe('0.2.0');
    expect(AgentList.safeParse({ items: [], minVersion: '0.2.0', total: 0 }).success).toBe(false);
    expect(LlmProviderPage.parse({ items: [], total: 0, page: 1, perPage: 50 }).total).toBe(0);
    expect(LlmProviderList.safeParse({ items: [], total: 0 }).success).toBe(false);
    expect(OutreachBudgetPage.parse({ items: [], total: 0, page: 1, perPage: 50 }).total).toBe(0);
    expect(OutreachBudgetList.safeParse({ items: [], perPage: 50 }).success).toBe(false);
  });
});

describe('members and invitations', () => {
  it('are always paged', () => {
    expect(MemberQuery.parse({})).toEqual({ page: 1, perPage: 50, sort: { field: 'createdAt', dir: 'asc' } });
    expect(MemberQuery.parse({ role: 'admin,viewer', q: 'an', sort: 'name.desc' })).toMatchObject({ role: ['admin', 'viewer'], q: 'an', sort: { field: 'name', dir: 'desc' } });
    expect(MemberQuery.safeParse({ role: 'king' }).success).toBe(false);
    expect(InvitationQuery.parse({})).toEqual({ page: 1, perPage: 50, sort: { field: 'expiresAt', dir: 'asc' } });
    expect(InvitationQuery.safeParse({ sort: 'email.asc' }).success).toBe(false);
    expect(MemberPage.safeParse({ items: [] }).success).toBe(false);
  });
});
