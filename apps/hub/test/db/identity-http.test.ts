import { randomUUID } from 'node:crypto';
import { InvitationPage, MemberPage } from '@gomfeed/contracts';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { IDENTITY_EVENTS, type IdentityEvents, type MemberRemovedEvent } from '../../src/modules/identity/index.ts';
import { Browser, createWorkspace, HUB_ORIGIN, signUp, startTestHub, testEmail, type SignedUp, type TestHub } from './hub-client.ts';

let hub: TestHub;
let systemPool: pg.Pool;
const removedEvents: MemberRemovedEvent[] = [];

async function invite(browser: Browser, workspaceId: string, email: string, role: string) {
  return browser.post('/api/auth/organization/invite-member', { email, role, organizationId: workspaceId });
}

async function invitationId(workspaceId: string, address: string): Promise<string> {
  const { rows } = await systemPool.query<{ id: string }>(
    `select id from invitation where organization_id = $1 and email = $2 and status = 'pending'`,
    [workspaceId, address],
  );
  return rows[0]!.id;
}

const accept = (browser: Browser, id: string) => browser.post('/api/auth/organization/accept-invitation', { invitationId: id });

/** Invite `label` with `role` and accept. */
async function addMember(owner: Browser, workspaceId: string, label: string, role: string): Promise<SignedUp> {
  const member = await signUp(hub, label);
  expect((await invite(owner, workspaceId, member.email, role)).status).toBe(200);
  expect((await accept(member.browser, await invitationId(workspaceId, member.email))).status).toBe(200);
  return member;
}

async function memberRow(workspaceId: string, userId: string) {
  const { rows } = await systemPool.query<{ id: string; role: string }>(
    'select id, role from member where organization_id = $1 and user_id = $2',
    [workspaceId, userId],
  );
  return rows[0];
}

async function auditRows(workspaceId: string) {
  const { rows } = await systemPool.query<{ action: string; actor_id: string | null; metadata: Record<string, unknown> }>(
    'select action, actor_id, metadata from audit_log where workspace_id = $1 order by at',
    [workspaceId],
  );
  return rows;
}

beforeAll(async () => {
  systemPool = new pg.Pool({ connectionString: inject('systemUrl'), max: 2 });
  hub = await startTestHub();
  hub.app.get<IdentityEvents>(IDENTITY_EVENTS).onMemberRemoved(async (event) => {
    removedEvents.push(event);
  });
});

afterAll(async () => {
  await hub?.close();
  await systemPool?.end();
});

describe('hub routes without a session', () => {
  it('answers /api/me with 401 NEED_LOGIN', async () => {
    const res = await new Browser(hub).request('/api/me');
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: { code: 'NEED_LOGIN', message: 'Sign in first' } });
  });

  it('keeps 401 on organization endpoints when there is no session', async () => {
    const res = await new Browser(hub).post('/api/auth/organization/remove-member', {
      memberIdOrEmail: randomUUID(),
      organizationId: randomUUID(),
    });
    expect(res.status).toBe(401);
  });

  it('mounts better-auth under /api/auth', async () => {
    expect((await new Browser(hub).request('/api/auth/get-session')).status).toBe(200);
  });

  it('gives better-auth the socket peer as the client address, not a forged X-Forwarded-For', async () => {
    const browser = new Browser(hub);
    const res = await browser.post(
      '/api/auth/sign-up/email',
      { name: 'forged-xff', email: testEmail('forged-xff'), password: randomUUID() },
      { 'x-forwarded-for': '203.0.113.9' },
    );
    expect(res.status).toBe(200);
    const { user } = (await res.json()) as { user: { id: string } };
    const { rows } = await systemPool.query<{ ip_address: string | null }>('select ip_address from session where user_id = $1', [user.id]);
    expect(rows.map((row) => row.ip_address)).toEqual(['127.0.0.1']);
  });

  it('rejects a cookie-carrying write from another origin before better-auth runs', async () => {
    const user = await signUp(hub, 'csrf');
    const res = await user.browser.post('/api/auth/organization/create', { name: 'X', slug: `x-${randomUUID()}` }, { origin: 'https://evil.test' });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: { code: 'FORBIDDEN', message: 'Forbidden' } });
  });
});

describe('me and workspaces', () => {
  it('provisions settings, a DEK and an audit row, and lists the workspace with permissions', async () => {
    const owner = await signUp(hub, 'owner');
    const workspaceId = await createWorkspace(owner.browser, 'Provisioned', 'Europe/Berlin');

    const settings = await systemPool.query('select timezone from workspace_settings where workspace_id = $1', [workspaceId]);
    expect(settings.rows).toEqual([{ timezone: 'Europe/Berlin' }]);
    const keys = await systemPool.query('select count(*)::int as n from workspace_keys where workspace_id = $1', [workspaceId]);
    expect(keys.rows[0].n).toBe(1);
    expect(await auditRows(workspaceId)).toContainEqual(expect.objectContaining({ action: 'workspace.created', actor_id: owner.userId }));

    const me = await owner.browser.getJson<{ user: { id: string }; workspaces: { id: string; role: string; permissions: string[] }[]; defaultWorkspaceId: string; workspaceLlm: boolean }>('/api/me');
    expect(me.user.id).toBe(owner.userId);
    expect(me.workspaces).toHaveLength(1);
    expect(me.workspaces[0]).toMatchObject({ id: workspaceId, role: 'owner' });
    expect(me.workspaces[0]!.permissions).toEqual(expect.arrayContaining(['member:create', 'organization:delete', 'audit:read']));
    expect(me.defaultWorkspaceId).toBe(workspaceId);
    // HUB_WORKSPACE_LLM defaults to off: every workspace runs on the hub's provider.
    expect(me.workspaceLlm).toBe(false);

    const list = await owner.browser.getJson<{ workspaces: unknown[] }>('/api/workspaces');
    expect(list.workspaces).toEqual([expect.objectContaining({ id: workspaceId, name: 'Provisioned', role: 'owner' })]);
  });

  it('rejects an invalid workspace id with 400 and a foreign workspace with 403', async () => {
    const a = await signUp(hub, 'a');
    const b = await signUp(hub, 'b');
    const foreign = await createWorkspace(b.browser, 'Foreign');

    const invalid = await a.browser.request('/api/w/not-a-uuid/settings/workspace');
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toMatchObject({ error: { code: 'BAD_INPUT' } });
    const denied = await a.browser.request(`/api/w/${foreign}/settings/workspace`);
    expect(denied.status).toBe(403);
    expect(await denied.json()).toMatchObject({ error: { code: 'FORBIDDEN' } });
  });

  it('stops granting a workspace as soon as the membership is gone', async () => {
    const owner = await signUp(hub, 'owner2');
    const workspaceId = await createWorkspace(owner.browser, 'Removed');
    const viewer = await addMember(owner.browser, workspaceId, 'leaver', 'viewer');
    expect((await viewer.browser.request(`/api/w/${workspaceId}/settings/workspace`)).status).toBe(200);

    await systemPool.query('delete from member where organization_id = $1 and user_id = $2', [workspaceId, viewer.userId]);
    expect((await viewer.browser.request(`/api/w/${workspaceId}/settings/workspace`)).status).toBe(403);
    expect((await viewer.browser.getJson<{ workspaces: unknown[] }>('/api/me')).workspaces).toEqual([]);
  });
});

describe('settings', () => {
  it('updates name and time zone with an audit row, for owner and admin only', async () => {
    const owner = await signUp(hub, 'settings');
    const workspaceId = await createWorkspace(owner.browser, 'Before');
    const operator = await addMember(owner.browser, workspaceId, 'op', 'operator');
    const path = `/api/w/${workspaceId}/settings/workspace`;

    expect(await operator.browser.getJson(path)).toMatchObject({ id: workspaceId, name: 'Before', timezone: 'Asia/Ho_Chi_Minh' });
    const denied = await operator.browser.request(path, { method: 'PATCH', json: { name: 'Hijacked' } });
    expect(denied.status).toBe(403);

    const res = await owner.browser.request(path, { method: 'PATCH', json: { name: 'After', timezone: 'Europe/Paris' } });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ name: 'After', timezone: 'Europe/Paris' });
    expect(await auditRows(workspaceId)).toContainEqual({
      action: 'workspace.settings_updated',
      actor_id: owner.userId,
      metadata: { name: { from: 'Before', to: 'After' }, timezone: { from: 'Asia/Ho_Chi_Minh', to: 'Europe/Paris' } },
    });
  });

  it.each([
    ['an empty patch', {}],
    ['an unknown time zone', { timezone: 'Mars/Olympus' }],
    ['an unknown field', { name: 'Ok', bogus: 'x' }],
  ])('rejects %s with 400 BAD_INPUT', async (_label, body) => {
    const owner = await signUp(hub, 'bad');
    const workspaceId = await createWorkspace(owner.browser, 'Bad');
    const res = await owner.browser.request(`/api/w/${workspaceId}/settings/workspace`, { method: 'PATCH', json: body });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: { code: 'BAD_INPUT' } });
  });
});

describe('audit', () => {
  it('pages newest first with a total, filters by action and time, and stays in the workspace', async () => {
    const owner = await signUp(hub, 'auditor');
    const workspaceId = await createWorkspace(owner.browser, 'Audited');
    const other = await signUp(hub, 'other');
    const otherId = await createWorkspace(other.browser, 'Other');
    for (const name of ['One', 'Two', 'Three']) {
      await owner.browser.request(`/api/w/${workspaceId}/settings/workspace`, { method: 'PATCH', json: { name } });
    }

    type Page = { items: { action: string; at: string; actorName: string | null; metadata: { name?: { to: string } } }[]; total: number; page: number; perPage: number };
    const audit = (query: string) => owner.browser.getJson<Page>(`/api/w/${workspaceId}/audit${query}`);
    const first = await audit('?perPage=2');
    expect(first).toMatchObject({ total: 5, page: 1, perPage: 2 });
    expect(first.items.map((i) => i.metadata.name?.to)).toEqual(['Three', 'Two']);
    expect(first.items[0]!.actorName).toBe('auditor');
    // The creation rows share one transaction timestamp, so the id breaks the tie: no row twice or lost.
    const rest = [...(await audit('?perPage=2&page=2')).items, ...(await audit('?perPage=2&page=3')).items];
    expect(rest[0]!.metadata.name?.to).toBe('One');
    expect(rest.slice(1).map((i) => i.action).sort()).toEqual(['secret.key_created', 'workspace.created']);
    expect(await audit('?perPage=2&page=4')).toEqual({ items: [], total: 5, page: 4, perPage: 2 });
    const oldestFirst = await audit('?sort=at.asc');
    expect(oldestFirst.items.map((i) => i.metadata.name?.to).filter(Boolean)).toEqual(['One', 'Two', 'Three']);

    expect(await audit('?action=workspace.created')).toMatchObject({ items: [expect.objectContaining({ action: 'workspace.created' })], total: 1 });
    expect((await audit('?action=workspace.created,workspace.settings_updated')).total).toBe(4);
    const renamedAt = first.items.map((i) => i.at);
    expect((await audit(`?from=${encodeURIComponent(renamedAt[1]!)}`)).items.map((i) => i.metadata.name?.to)).toEqual(['Three', 'Two']);
    expect((await audit(`?to=${encodeURIComponent(renamedAt[1]!)}`)).items.map((i) => i.metadata.name?.to)).not.toContain('Two');
    expect((await other.browser.getJson<Page>(`/api/w/${otherId}/audit`)).total).toBe(2);
    for (const query of ['cursor=garbage', 'limit=2', 'sort=action.asc', 'perPage=101', 'action=DROP%20TABLE', 'from=yesterday']) {
      expect((await owner.browser.request(`/api/w/${workspaceId}/audit?${query}`)).status).toBe(400);
    }
  });

  it('shows a source row written under a reader name with the value sources carry now', async () => {
    const owner = await signUp(hub, 'audit-legacy');
    const workspaceId = await createWorkspace(owner.browser, 'Legacy rows');
    await systemPool.query(
      `insert into audit_log (workspace_id, actor_type, actor_id, action, target, metadata)
       values ($1, 'system', 'import', 'source.created', 'source:old-public', '{"backend":"rsshub","channel":"threads"}'),
              ($1, 'system', 'import', 'source.created', 'source:old-account', '{"backend":"opencli","channel":"facebook"}')`,
      [workspaceId],
    );
    const page = await owner.browser.getJson<{ items: { target: string; metadata: Record<string, unknown> }[] }>(`/api/w/${workspaceId}/audit?action=source.created`);
    expect(Object.fromEntries(page.items.map((item) => [item.target, item.metadata]))).toEqual({
      'source:old-public': { backend: 'public', channel: 'threads' },
      'source:old-account': { backend: 'account', channel: 'facebook' },
    });
  });

  it('names each target for people, from today’s rows or the name it was written with', async () => {
    const owner = await signUp(hub, 'audit-names');
    const workspaceId = await createWorkspace(owner.browser, 'Named targets');
    const mate = await addMember(owner.browser, workspaceId, 'audit-mate', 'member');
    const gone = await signUp(hub, 'audit-gone');
    const { rows: agentRows } = await systemPool.query<{ id: string }>(
      `insert into agents (workspace_id, owner_user_id, hostname, os, version, secret_hash, writes) values ($1, $2, 'office-mac', 'darwin', '1.0.0', 'x', true) returning id`,
      [workspaceId, owner.userId],
    );
    const { rows: sourceRows } = await systemPool.query<{ id: string }>(
      `insert into sources (workspace_id, channel, action, params, backend, every_minutes, label)
       values ($1, 'facebook', 'group', '{"group":"named"}', 'public', 60, 'Hội mua nhà') returning id`,
      [workspaceId],
    );
    const unknownId = randomUUID();
    await systemPool.query(
      `insert into audit_log (workspace_id, actor_type, actor_id, action, target, metadata)
       values ($1, 'system', null, 'agent.revoked', $2, '{}'),
              ($1, 'system', null, 'source.updated', $3, '{}'),
              ($1, 'system', null, 'social_account.deleted', $4, '{"platform":"facebook","handle":"shop.page"}'),
              ($1, 'system', null, 'member.removed', $4, $5),
              ($1, 'system', null, 'llm.provider_deleted', $4, '{"kind":"openai","name":"My AI"}'),
              ($1, 'system', null, 'lead.approved', $4, '{}'),
              ($1, 'system', null, 'agent.deleted', 'not-a-uuid', '{}')`,
      [workspaceId, agentRows[0]!.id, sourceRows[0]!.id, unknownId, { userId: gone.userId, role: 'member' }],
    );

    type Page = { items: { action: string; target: string | null; targetName: string | null }[] };
    const page = await owner.browser.getJson<Page>(`/api/w/${workspaceId}/audit?perPage=100`);
    const nameOf = (action: string) => page.items.find((i) => i.action === action)?.targetName;
    expect(nameOf('member.invited')).toBe(mate.email);
    expect(nameOf('invitation.accepted')).toBe('audit-mate');
    expect(nameOf('agent.revoked')).toBe('office-mac');
    expect(nameOf('source.updated')).toBe('Hội mua nhà');
    expect(nameOf('social_account.deleted')).toBe('shop.page');
    expect(nameOf('member.removed')).toBe('audit-gone');
    expect(nameOf('llm.provider_deleted')).toBe('My AI');
    expect(nameOf('lead.approved')).toBeNull();
    expect(nameOf('agent.deleted')).toBeNull();
    expect(nameOf('workspace.created')).toBeNull();
  });

  it('refuses operators', async () => {
    const owner = await signUp(hub, 'audit-owner');
    const workspaceId = await createWorkspace(owner.browser, 'Closed');
    const operator = await addMember(owner.browser, workspaceId, 'audit-op', 'operator');
    expect((await operator.browser.request(`/api/w/${workspaceId}/audit`)).status).toBe(403);
  });
});

describe('invitations and roles through better-auth', () => {
  it('runs the invite flow end to end and audits it', async () => {
    const owner = await signUp(hub, 'inviter');
    const workspaceId = await createWorkspace(owner.browser, 'Invites');
    const guest = await addMember(owner.browser, workspaceId, 'guest', 'operator');
    expect((await memberRow(workspaceId, guest.userId))?.role).toBe('operator');
    const actions = (await auditRows(workspaceId)).map((r) => r.action);
    expect(actions).toEqual(expect.arrayContaining(['workspace.created', 'member.invited', 'invitation.accepted']));
  });

  it('lets only owner/admin invite, change roles and remove members, with the remover as actor', async () => {
    const owner = await signUp(hub, 'boss');
    const workspaceId = await createWorkspace(owner.browser, 'Roles');
    const admin = await addMember(owner.browser, workspaceId, 'admin', 'admin');
    const operator = await addMember(owner.browser, workspaceId, 'operator', 'operator');
    const viewer = await addMember(owner.browser, workspaceId, 'viewer', 'viewer');

    for (const who of [operator, viewer]) {
      expect((await invite(who.browser, workspaceId, testEmail('x'), 'viewer')).status).toBe(403);
    }
    expect((await invite(admin.browser, workspaceId, testEmail('by-admin'), 'viewer')).status).toBe(200);

    const viewerMember = (await memberRow(workspaceId, viewer.userId))!;
    const roleChange = { memberId: viewerMember.id, role: 'operator', organizationId: workspaceId };
    expect((await operator.browser.post('/api/auth/organization/update-member-role', roleChange)).status).toBe(403);
    expect((await owner.browser.post('/api/auth/organization/update-member-role', roleChange)).status).toBe(200);
    expect(await auditRows(workspaceId)).toContainEqual({
      action: 'member.role_changed',
      actor_id: owner.userId,
      metadata: expect.objectContaining({ from: 'viewer', to: 'operator' }),
    });

    const removal = { memberIdOrEmail: viewerMember.id, organizationId: workspaceId };
    const refused = await operator.browser.post('/api/auth/organization/remove-member', removal);
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({ code: 'YOU_ARE_NOT_ALLOWED_TO_DELETE_THIS_MEMBER' });
    expect(await memberRow(workspaceId, viewer.userId)).toBeDefined();

    const removed = await admin.browser.post('/api/auth/organization/remove-member', {
      memberIdOrEmail: viewerMember.id,
      organizationId: workspaceId,
    });
    expect(removed.status).toBe(200);
    expect(await memberRow(workspaceId, viewer.userId)).toBeUndefined();
    expect(await auditRows(workspaceId)).toContainEqual(expect.objectContaining({ action: 'member.removed', actor_id: admin.userId }));
    expect(removedEvents).toContainEqual({ workspaceId, memberId: viewerMember.id, userId: viewer.userId });
  });

  it('does not let a user accept an invitation addressed to someone else', async () => {
    const owner = await signUp(hub, 'host');
    const workspaceId = await createWorkspace(owner.browser, 'Addressed');
    const intended = testEmail('intended');
    expect((await invite(owner.browser, workspaceId, intended, 'viewer')).status).toBe(200);
    const intruder = await signUp(hub, 'intruder');
    const res = await accept(intruder.browser, await invitationId(workspaceId, intended));
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(await memberRow(workspaceId, intruder.userId)).toBeUndefined();
  });
});

describe('member and invitation lists', () => {
  it('pages, sorts and filters the members and live invitations of one workspace only', async () => {
    const owner = await signUp(hub, 'list-owner');
    const workspaceId = await createWorkspace(owner.browser, 'Members A');
    const admin = await addMember(owner.browser, workspaceId, 'admin-a', 'admin');
    const operator = await addMember(owner.browser, workspaceId, 'operator-a', 'operator');
    const viewer = await addMember(owner.browser, workspaceId, 'viewer-a', 'viewer');
    const rename = (who: SignedUp, name: string) => systemPool.query('update "user" set name = $2 where id = $1', [who.userId, name]);
    await rename(owner, 'Chủ nhà');
    await rename(viewer, 'Đặng viewer');
    const otherOwner = await signUp(hub, 'other-owner');
    const otherId = await createWorkspace(otherOwner.browser, 'Members B');

    const liveEmail = testEmail('live-invite');
    const expiredEmail = testEmail('expired-invite');
    const otherEmail = testEmail('other-invite');
    expect((await invite(owner.browser, workspaceId, liveEmail, 'operator')).status).toBe(200);
    expect((await invite(owner.browser, workspaceId, expiredEmail, 'viewer')).status).toBe(200);
    expect((await invite(otherOwner.browser, otherId, otherEmail, 'viewer')).status).toBe(200);
    await systemPool.query(`update invitation set expires_at = now() - interval '1 minute' where email = $1`, [expiredEmail]);

    const get = async (who: SignedUp, ws: string, path: string) => {
      const res = await who.browser.request(`/api/w/${ws}${path}`);
      return { status: res.status, body: (await res.json()) as unknown };
    };
    const members = async (who: SignedUp, ws: string, query = '') => MemberPage.parse((await get(who, ws, `/members${query}`)).body);
    const names = (page: MemberPage) => page.items.map((m) => m.name);

    const all = await members(owner, workspaceId);
    expect(all).toMatchObject({ total: 4, page: 1, perPage: 50 });
    expect(names(all)).toEqual(['Chủ nhà', 'admin-a', 'operator-a', 'Đặng viewer']);
    expect(all.items[0]).toMatchObject({ userId: owner.userId, email: owner.email, role: 'owner' });
    expect(await members(otherOwner, otherId)).toMatchObject({ total: 1, items: [expect.objectContaining({ name: 'other-owner' })] });
    // Vietnamese order: Đ right after D, before O.
    expect(names(await members(viewer, workspaceId, '?page=2&perPage=2&sort=name.asc'))).toEqual(['Đặng viewer', 'operator-a']);
    expect(await members(viewer, workspaceId, '?page=2&perPage=2&sort=name.asc')).toMatchObject({ total: 4, page: 2, perPage: 2 });
    expect(names(await members(operator, workspaceId, '?role=viewer,operator'))).toEqual(['operator-a', 'Đặng viewer']);
    expect(await members(owner, workspaceId, '?q=dang')).toMatchObject({ total: 1, items: [expect.objectContaining({ userId: viewer.userId })] });

    const invitations = InvitationPage.parse((await get(owner, workspaceId, '/invitations')).body);
    expect(invitations).toMatchObject({ total: 1, page: 1, perPage: 50 });
    expect(invitations.items).toEqual([expect.objectContaining({ email: liveEmail, role: 'operator' })]);
    expect(InvitationPage.parse((await get(admin, workspaceId, '/invitations?role=viewer')).body)).toMatchObject({ total: 0, items: [] });
    expect(InvitationPage.parse((await get(otherOwner, otherId, '/invitations')).body).items.map((i) => i.email)).toEqual([otherEmail]);

    for (const who of [viewer, operator]) expect((await get(who, workspaceId, '/invitations')).status).toBe(403);
    expect((await get(otherOwner, workspaceId, '/members')).status).toBe(403);
    expect((await get(otherOwner, workspaceId, '/invitations')).status).toBe(403);
    for (const bad of ['/members?sort=email.asc', '/members?role=guest', '/invitations?sort=email.asc', '/members?perPage=101']) {
      expect((await get(owner, workspaceId, bad)).status, bad).toBe(400);
    }
  });
});

describe('sign in and out', () => {
  it('signs out, refuses a wrong password and signs back in', async () => {
    const user = await signUp(hub, 'login');
    expect((await user.browser.post('/api/auth/sign-out')).status).toBe(200);
    expect((await user.browser.request('/api/me')).status).toBe(401);
    const wrong = await user.browser.post('/api/auth/sign-in/email', { email: user.email, password: 'not-the-password' });
    expect(wrong.status).toBe(401);
    expect((await user.browser.post('/api/auth/sign-in/email', { email: user.email, password: user.password })).status).toBe(200);
    expect((await user.browser.request('/api/me')).status).toBe(200);
  });

  it('keeps the hub origin as the only trusted one by default', () => {
    expect(hub.config.HUB_TRUSTED_ORIGINS).toEqual([HUB_ORIGIN]);
  });
});
