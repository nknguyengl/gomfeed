import { randomUUID } from 'node:crypto';
import { Writable } from 'node:stream';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { main } from '../../src/cli.ts';
import { hashDeviceSecret, newDeviceSecret } from '../../src/modules/agents/app/key-hashing.ts';
import { purgeDeletedWorkspaces } from '../../src/modules/identity/app/workspace-deletion.ts';
import { createTenantDb } from '../../src/platform/db/with-tenant.ts';
import { createLogger } from '../../src/platform/logger.ts';
import { Browser, createWorkspace, openEvents, signUp, type SignedUp, type TestHub, startTestHub } from './hub-client.ts';

const DAY_MS = 86_400_000;

let hub: TestHub;
let appPool: pg.Pool;
let systemPool: pg.Pool;

const silent = () => createLogger({ destination: new Writable({ write: (_chunk, _encoding, callback) => callback() }) });

const deleteWorkspace = (browser: Browser, workspaceId: string, body: unknown) => browser.post(`/api/w/${workspaceId}/delete`, body);

async function addMember(owner: Browser, workspaceId: string, label: string, role: string): Promise<SignedUp> {
  const member = await signUp(hub, label);
  expect((await owner.post('/api/auth/organization/invite-member', { email: member.email, role, organizationId: workspaceId })).status).toBe(200);
  const id = await pendingInvitation(workspaceId, member.email);
  expect((await member.browser.post('/api/auth/organization/accept-invitation', { invitationId: id })).status).toBe(200);
  return member;
}

async function pendingInvitation(workspaceId: string, email: string): Promise<string> {
  const { rows } = await systemPool.query<{ id: string }>(
    `select id from invitation where organization_id = $1 and email = $2 and status = 'pending'`,
    [workspaceId, email],
  );
  return rows[0]!.id;
}

async function pendingInvitationCount(workspaceId: string): Promise<number> {
  const { rows } = await systemPool.query(`select 1 from invitation where organization_id = $1 and status = 'pending'`, [workspaceId]);
  return rows.length;
}

async function auditActions(workspaceId: string): Promise<{ action: string; actor_type: string; metadata: Record<string, unknown> }[]> {
  const { rows } = await systemPool.query('select action, actor_type, metadata from audit_log where workspace_id = $1 order by at', [workspaceId]);
  return rows;
}

async function deletedAt(workspaceId: string): Promise<Date | null | undefined> {
  const { rows } = await systemPool.query<{ deleted_at: Date | null }>('select deleted_at from organization where id = $1', [workspaceId]);
  return rows[0]?.deleted_at;
}

/** Moves the deletion of a workspace `days` back in time, as if it was deleted then. */
async function backdate(workspaceId: string, days: number): Promise<void> {
  // An ISO string, not a Date: pg would write a Date in local time into the zone-less column.
  await systemPool.query('update organization set deleted_at = $2 where id = $1', [workspaceId, new Date(Date.now() - days * DAY_MS).toISOString()]);
}

/** An agent of the workspace with a secret the test knows, and its whoami call. */
async function agentOf(workspaceId: string, ownerUserId: string): Promise<{ id: string; whoami: () => Promise<Response> }> {
  const secret = newDeviceSecret();
  const { rows } = await systemPool.query<{ id: string }>(
    `insert into agents (workspace_id, owner_user_id, hostname, os, version, secret_hash)
     values ($1, $2, 'pc', 'win', '1.0.0', $3) returning id`,
    [workspaceId, ownerUserId, await hashDeviceSecret(secret)],
  );
  const id = rows[0]!.id;
  return { id, whoami: () => fetch(new URL('/agent/v1/whoami', hub.url), { headers: { authorization: `Bearer ${id}:${secret}` } }) };
}

async function ownerWithWorkspace(label: string): Promise<SignedUp & { workspaceId: string; name: string }> {
  const owner = await signUp(hub, label);
  const name = `Shop ${label}`;
  const workspaceId = await createWorkspace(owner.browser, name);
  return { ...owner, workspaceId, name };
}

async function cli(argv: string[]): Promise<{ code: number; stdout: string[]; stderr: string[] }> {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const code = await main(argv, {
    env: { SYSTEM_DATABASE_URL: inject('systemUrl'), USER: 'tester' },
    logger: createLogger({ name: 'cli-test', level: 'fatal' }),
    stdout: (line) => stdout.push(line),
    stderr: (line) => stderr.push(line),
  });
  return { code, stdout, stderr };
}

beforeAll(async () => {
  appPool = new pg.Pool({ connectionString: inject('appUrl'), max: 3 });
  systemPool = new pg.Pool({ connectionString: inject('systemUrl'), max: 2 });
  hub = await startTestHub();
});

afterAll(async () => {
  await hub?.close();
  await Promise.all([appPool?.end(), systemPool?.end()]);
});

describe('POST /api/w/:ws/delete', () => {
  it('refuses a member without organization:delete', async () => {
    const owner = await ownerWithWorkspace('del-admin');
    const admin = await addMember(owner.browser, owner.workspaceId, 'del-admin-member', 'admin');
    const res = await deleteWorkspace(admin.browser, owner.workspaceId, { name: owner.name });
    expect(res.status).toBe(403);
    expect(await deletedAt(owner.workspaceId)).toBeNull();
  });

  it('refuses a name that does not match, without deleting', async () => {
    const owner = await ownerWithWorkspace('del-name');
    const res = await deleteWorkspace(owner.browser, owner.workspaceId, { name: 'Other shop' });
    expect(res.status).toBe(400);
    expect((await res.json()) as unknown).toMatchObject({ error: { code: 'NAME_MISMATCH' } });
    expect(await deletedAt(owner.workspaceId)).toBeNull();
  });

  it('keeps the better-auth password check unreachable over HTTP', async () => {
    const owner = await ownerWithWorkspace('del-verify');
    expect((await owner.browser.post('/api/auth/verify-password', { password: 'guess' })).status).toBe(404);
  });

  it('marks the workspace deleted, ends live streams and locks every way in', async () => {
    const owner = await ownerWithWorkspace('del-ok');
    const ws = owner.workspaceId;
    const member = await addMember(owner.browser, ws, 'del-ok-member', 'member');
    const invitee = await signUp(hub, 'del-ok-invitee');
    expect((await owner.browser.post('/api/auth/organization/invite-member', { email: invitee.email, role: 'member', organizationId: ws })).status).toBe(200);
    const invitationId = await pendingInvitation(ws, invitee.email);
    await systemPool.query('update workspace_settings set cutover_done = true where workspace_id = $1', [ws]);
    const agent = await agentOf(ws, owner.userId);
    expect((await agent.whoami()).status).toBe(200);
    const collecting = async () => (await appPool.query<{ workspace_id: string }>('select workspace_id from lookup.collecting_workspaces()')).rows.map((r) => r.workspace_id);
    expect(await collecting()).toContain(ws);

    const stream = await openEvents(member.browser, ws);
    const res = await deleteWorkspace(owner.browser, ws, { name: `  ${owner.name}  ` });
    expect(res.status).toBe(204);

    // The member's open stream gets the event, then ends.
    let event = await stream.nextData<{ type: string }>();
    while (event && event.type !== 'workspace.deleted') event = await stream.nextData<{ type: string }>();
    expect(event).toEqual({ type: 'workspace.deleted', workspaceId: ws });
    expect(await stream.next()).toBeNull();

    expect(await deletedAt(ws)).toBeInstanceOf(Date);
    const audit = await auditActions(ws);
    expect(audit).toContainEqual(expect.objectContaining({ action: 'workspace.deleted', actor_type: 'user', metadata: { purgeAfter: expect.any(String) } }));

    // Gone for both members: not listed, and the workspace answers like one they never joined.
    for (const user of [owner, member]) {
      const me = await user.browser.getJson<{ workspaces: { id: string }[] }>('/api/me');
      expect(me.workspaces.map((w) => w.id)).not.toContain(ws);
      expect((await user.browser.request(`/api/w/${ws}/settings/workspace`)).status).toBe(403);
      expect((await user.browser.request(`/api/w/${ws}/events`, { headers: { accept: 'text/event-stream' } })).status).toBe(403);
    }
    expect((await deleteWorkspace(owner.browser, ws, { name: owner.name })).status).toBe(403);

    // better-auth's own organization routes refuse it, even with the id in hand.
    const { rows: invitations } = await systemPool.query<{ status: string }>('select status from invitation where id = $1', [invitationId]);
    expect(invitations[0]!.status).toBe('canceled');
    expect((await invitee.browser.post('/api/auth/organization/accept-invitation', { invitationId })).status).toBe(404);
    expect((await owner.browser.post('/api/auth/organization/set-active', { organizationId: ws })).status).toBe(404);
    expect((await owner.browser.post('/api/auth/organization/invite-member', { email: 'x@example.test', role: 'member', organizationId: ws })).status).toBe(404);
    // Postgres reads braces, upper case and missing hyphens as the same uuid: so does the check.
    for (const spelling of [`{${ws}}`, ws.replaceAll('-', ''), ws.toUpperCase()]) {
      expect((await owner.browser.post('/api/auth/organization/set-active', { organizationId: spelling })).status).toBe(404);
      expect((await owner.browser.post('/api/auth/organization/update', { organizationId: spelling, data: { name: 'renamed' } })).status).toBe(404);
    }
    const { rows: sessions } = await systemPool.query('select 1 from session where active_organization_id = $1', [ws]);
    expect(sessions).toHaveLength(0);
    // A set-active that raced the delete leaves it active: routes naming no workspace still refuse.
    await systemPool.query('update session set active_organization_id = $1 where user_id = $2', [ws, owner.userId]);
    expect((await owner.browser.post('/api/auth/organization/update', { data: { name: 'renamed' } })).status).toBe(404);
    expect((await owner.browser.post('/api/auth/organization/invite-member', { email: 'y@example.test', role: 'member' })).status).toBe(404);
    expect((await owner.browser.request('/api/auth/organization/get-full-organization')).status).toBe(404);
    const { rows: names } = await systemPool.query<{ name: string }>('select name from organization where id = $1', [ws]);
    expect(names[0]!.name).toBe(owner.name);
    expect(await pendingInvitationCount(ws)).toBe(0);

    // Schedulers and agents no longer reach it.
    expect(await collecting()).not.toContain(ws);
    // The agent waits (423, retried) instead of being told it is revoked: a restore lets it back.
    const locked = await agent.whoami();
    expect(locked.status).toBe(423);
    expect(await locked.json()).toMatchObject({ error: { code: 'WORKSPACE_DELETED' } });
  });

  it('keeps better-auth\'s own hard delete disabled', async () => {
    const owner = await ownerWithWorkspace('del-builtin');
    const res = await owner.browser.post('/api/auth/organization/delete', { organizationId: owner.workspaceId });
    expect(res.status).not.toBe(200);
    expect(await deletedAt(owner.workspaceId)).toBeNull();
  });
});

describe('purge after the retention period', () => {
  it('removes workspaces deleted more than 30 days ago with their data, keeps the audit and younger deletions', async () => {
    const old = await ownerWithWorkspace('purge-old');
    const young = await ownerWithWorkspace('purge-young');
    for (const w of [old, young]) {
      expect((await deleteWorkspace(w.browser, w.workspaceId, { name: w.name })).status).toBe(204);
    }
    await backdate(old.workspaceId, 31);
    await backdate(young.workspaceId, 1);

    const purgedJobs: string[] = [];
    const summary = await purgeDeletedWorkspaces({
      appPool,
      tenantDb: createTenantDb(appPool),
      logger: silent(),
      purgeJobs: async (workspaceId) => {
        purgedJobs.push(workspaceId);
        return 0;
      },
    });
    expect(summary.failed).toBe(0);
    expect(summary.purged).toBeGreaterThanOrEqual(1);
    expect(purgedJobs).toContain(old.workspaceId);
    expect(purgedJobs).not.toContain(young.workspaceId);

    expect(await deletedAt(old.workspaceId)).toBeUndefined();
    const settings = await systemPool.query('select 1 from workspace_settings where workspace_id = $1', [old.workspaceId]);
    expect(settings.rows).toHaveLength(0);
    const members = await systemPool.query('select 1 from member where organization_id = $1', [old.workspaceId]);
    expect(members.rows).toHaveLength(0);
    const actions = (await auditActions(old.workspaceId)).map((row) => row.action);
    expect(actions).toEqual(expect.arrayContaining(['workspace.deleted', 'workspace.purged']));

    expect(await deletedAt(young.workspaceId)).toBeInstanceOf(Date);
  });
});

describe('hub system restore-workspace', () => {
  it('lists a deleted workspace and restores it for its members', async () => {
    const owner = await ownerWithWorkspace('restore-ok');
    const agent = await agentOf(owner.workspaceId, owner.userId);
    expect((await deleteWorkspace(owner.browser, owner.workspaceId, { name: owner.name })).status).toBe(204);
    expect((await agent.whoami()).status).toBe(423);

    const listed = await cli(['system', 'deleted-workspaces']);
    expect(listed.code).toBe(0);
    const row = listed.stdout.map((line) => JSON.parse(line) as { id: string; purgeAfter: string }).find((r) => r.id === owner.workspaceId);
    expect(row).toBeDefined();
    expect(new Date(row!.purgeAfter).getTime()).toBeGreaterThan(Date.now() + 29 * DAY_MS);

    const restored = await cli(['system', 'restore-workspace', owner.workspaceId, '--reason', 'owner asked']);
    expect(restored.code).toBe(0);
    expect(await deletedAt(owner.workspaceId)).toBeNull();
    expect(await auditActions(owner.workspaceId)).toContainEqual(
      expect.objectContaining({ action: 'workspace.restored', actor_type: 'system', metadata: expect.objectContaining({ reason: 'owner asked' }) }),
    );
    const me = await owner.browser.getJson<{ workspaces: { id: string }[] }>('/api/me');
    expect(me.workspaces.map((w) => w.id)).toContain(owner.workspaceId);
    expect((await agent.whoami()).status).toBe(200);
  });

  it('refuses a workspace that is not deleted, or past its retention period', async () => {
    const live = await ownerWithWorkspace('restore-live');
    const notDeleted = await cli(['system', 'restore-workspace', live.workspaceId, '--reason', 'try']);
    expect(notDeleted.code).not.toBe(0);
    expect(notDeleted.stderr.join('\n')).toContain('not deleted');

    const late = await ownerWithWorkspace('restore-late');
    expect((await deleteWorkspace(late.browser, late.workspaceId, { name: late.name })).status).toBe(204);
    await backdate(late.workspaceId, 31);
    const tooLate = await cli(['system', 'restore-workspace', late.workspaceId, '--reason', 'try']);
    expect(tooLate.code).not.toBe(0);
    expect(tooLate.stderr.join('\n')).toContain('retention period over');
    expect(await deletedAt(late.workspaceId)).toBeInstanceOf(Date);
  });

  it('requires a reason', async () => {
    const run = await cli(['system', 'restore-workspace', randomUUID()]);
    expect(run.code).not.toBe(0);
  });
});
