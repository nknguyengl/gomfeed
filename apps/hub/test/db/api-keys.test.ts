import { Writable } from 'node:stream';
import { Controller, Get, Module, Req, type DynamicModule } from '@nestjs/common';
import type { ApiKeyList, CreatedApiKey } from '@gomfeed/contracts';
import type { Request } from 'express';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { main } from '../../src/cli.ts';
import { API_KEY_FAILURES_PER_MINUTE, API_KEY_REQUESTS_PER_MINUTE } from '../../src/modules/identity/app/api-key-access.ts';
import { createLogger } from '../../src/platform/logger.ts';
import { ApiKeyOnly } from '../../src/platform/nest/scope-decorators.ts';
import type { HubRequestFields, TenantInfo } from '../../src/platform/nest/tokens.ts';
import { Browser, createWorkspace, FakeMailer, mailLink, signUp, startTestHub, testPassword, type SignedUp, type TestHub } from './hub-client.ts';

/** Answers who the hub takes the caller for. */
@Controller('api/key-probe')
class KeyProbeController {
  @Get()
  @ApiKeyOnly()
  whoami(@Req() req: Request & HubRequestFields) {
    return req.tenant;
  }
}

@Module({})
class KeyProbeModule {
  static register(): DynamicModule {
    return { module: KeyProbeModule, controllers: [KeyProbeController] };
  }
}

let hub: TestHub;
let su: pg.Pool;
const logLines: string[] = [];

type Member = SignedUp & { memberId: string };

async function memberOf(ws: string, user: SignedUp): Promise<Member> {
  const { rows } = await su.query<{ id: string }>('select id from member where organization_id = $1 and user_id = $2', [ws, user.userId]);
  return { ...user, memberId: rows[0]!.id };
}

async function newWorkspace(label: string, at = hub): Promise<{ id: string; owner: Member }> {
  const owner = await signUp(at, label);
  const id = await createWorkspace(owner.browser, label);
  return { id, owner: await memberOf(id, owner) };
}

async function addMember(ws: { id: string; owner: Member }, label: string, role: string): Promise<Member> {
  const user = await signUp(hub, label);
  expect((await ws.owner.browser.post('/api/auth/organization/invite-member', { email: user.email, role, organizationId: ws.id })).status).toBe(200);
  const { rows } = await su.query<{ id: string }>(`select id from invitation where organization_id = $1 and email = $2 and status = 'pending'`, [ws.id, user.email]);
  expect((await user.browser.post('/api/auth/organization/accept-invitation', { invitationId: rows[0]!.id })).status).toBe(200);
  return memberOf(ws.id, user);
}

async function createKey(user: SignedUp, ws: string, input: Record<string, unknown> = {}): Promise<CreatedApiKey> {
  const res = await user.browser.post(`/api/w/${ws}/api-keys`, { name: 'Claude', expiresInDays: null, ...input });
  if (res.status !== 201) throw new Error(`create key → ${res.status}: ${await res.text()}`);
  return (await res.json()) as CreatedApiKey;
}

const probe = (key: string | undefined, headers: Record<string, string> = {}, at = hub) =>
  fetch(new URL('/api/key-probe', at.url), { headers: { ...(key === undefined ? {} : { authorization: `Bearer ${key}` }), ...headers } });

/** The refusal of a key that does not work: the same status and body whatever the reason. */
async function expectRefused(key: string | undefined, headers: Record<string, string> = {}): Promise<void> {
  const res = await probe(key, headers);
  expect(res.status).toBe(401);
  expect(await res.json()).toEqual({ error: { code: 'NEED_LOGIN', message: 'A valid API key is required' } });
}

const listKeys = (user: SignedUp, ws: string) => user.browser.getJson<ApiKeyList>(`/api/w/${ws}/api-keys`);
const revoke = (user: SignedUp, ws: string, id: string) => user.browser.request(`/api/w/${ws}/api-keys/${id}`, { method: 'DELETE' });

async function audits(ws: string) {
  const { rows } = await su.query<{ action: string; actor_id: string; target: string; metadata: Record<string, unknown> }>(
    `select action, actor_id, target, metadata from audit_log where workspace_id = $1 and action like 'api_key.%' order by at, id`,
    [ws],
  );
  return rows;
}

beforeAll(async () => {
  su = new pg.Pool({ connectionString: inject('superUrl'), max: 3 });
  const destination = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      logLines.push(chunk.toString());
      callback();
    },
  });
  hub = await startTestHub({ modules: [KeyProbeModule.register()], logger: createLogger({ level: 'info', destination }) });
});

afterAll(async () => {
  await hub?.close();
  await su?.end();
});

describe('refused keys', () => {
  it('answers the same 401 for a missing, malformed, unknown or wrong key', async () => {
    const ws = await newWorkspace('key-wrong');
    const { secret } = await createKey(ws.owner, ws.id);
    await expectRefused(undefined);
    await expectRefused('gfk_nonsense');
    await expectRefused(`gfk_${'0'.repeat(32)}_${'a'.repeat(64)}`);
    await expectRefused(`${secret.slice(0, -1)}${secret.endsWith('0') ? '1' : '0'}`);
  });

  it('refuses an expired and a revoked key at once', async () => {
    const ws = await newWorkspace('key-dead');
    const expiring = await createKey(ws.owner, ws.id, { expiresInDays: 1 });
    expect((await probe(expiring.secret)).status).toBe(200);
    await su.query(`update api_keys set expires_at = now() - interval '1 second' where id = $1`, [expiring.key.id]);
    await expectRefused(expiring.secret);

    const revoked = await createKey(ws.owner, ws.id);
    expect((await probe(revoked.secret)).status).toBe(200);
    expect((await revoke(ws.owner, ws.id, revoked.key.id)).status).toBe(204);
    await expectRefused(revoked.secret);
    expect((await revoke(ws.owner, ws.id, revoked.key.id)).status).toBe(404);
  });

  it('refuses the key of a member who left and of a deleted workspace', async () => {
    const ws = await newWorkspace('key-left');
    const operator = await addMember(ws, 'key-left-operator', 'operator');
    const theirs = await createKey(operator, ws.id);
    const mine = await createKey(ws.owner, ws.id);
    const removed = await ws.owner.browser.post('/api/auth/organization/remove-member', { memberIdOrEmail: operator.memberId, organizationId: ws.id });
    expect(removed.status).toBe(200);
    await expectRefused(theirs.secret);
    expect((await probe(mine.secret)).status).toBe(200);
    await su.query('update organization set deleted_at = now() where id = $1', [ws.id]);
    await expectRefused(mine.secret);
  });

  it('a session cookie does not open a key route, and a key does not open a session route', async () => {
    const ws = await newWorkspace('key-cookie');
    const { secret } = await createKey(ws.owner, ws.id);
    expect((await ws.owner.browser.request('/api/key-probe')).status).toBe(401);
    const asSession = await fetch(new URL(`/api/w/${ws.id}/api-keys`, hub.url), { headers: { authorization: `Bearer ${secret}` } });
    expect(asSession.status).toBe(401);
  });
});

describe('a working key', () => {
  it('acts as its member in its workspace, with the role they have now', async () => {
    const ws = await newWorkspace('key-role');
    const operator = await addMember(ws, 'key-role-operator', 'operator');
    const { key, secret } = await createKey(operator, ws.id, { scopes: ['read', 'draft'] });
    const who = (await (await probe(secret)).json()) as TenantInfo;
    expect(who).toEqual({
      workspaceId: ws.id,
      source: 'api-key',
      apiKey: { id: key.id, scopes: ['read', 'draft'] },
      userId: operator.userId,
      memberId: operator.memberId,
      role: 'operator',
    });
    const change = await ws.owner.browser.post('/api/auth/organization/update-member-role', { memberId: operator.memberId, role: 'viewer', organizationId: ws.id });
    expect(change.status).toBe(200);
    expect(((await (await probe(secret)).json()) as TenantInfo).role).toBe('viewer');
  });

  it('notes its last use at most once a minute', async () => {
    const ws = await newWorkspace('key-used');
    const { key, secret } = await createKey(ws.owner, ws.id);
    const lastUsed = async () => (await listKeys(ws.owner, ws.id)).items.find((k) => k.id === key.id)!.lastUsedAt;
    expect(await lastUsed()).toBeNull();
    await probe(secret);
    const first = await lastUsed();
    expect(first).not.toBeNull();
    await probe(secret);
    expect(await lastUsed()).toBe(first);
    await su.query(`update api_keys set last_used_at = now() - interval '2 minutes' where id = $1`, [key.id]);
    await probe(secret);
    expect(Date.parse((await lastUsed())!)).toBeGreaterThanOrEqual(Date.parse(first!));
  });

  it('is never logged, audited or stored in clear', async () => {
    const ws = await newWorkspace('key-quiet');
    const { key, secret } = await createKey(ws.owner, ws.id, { name: 'Laptop' });
    await probe(secret);
    await probe(`${secret.slice(0, -2)}zz`);
    const random = secret.split('_')[2]!;
    expect(logLines.join('')).toContain('/api/key-probe');
    expect(logLines.join('')).not.toContain(random.slice(0, 16));
    const { rows } = await su.query<{ row: string }>('select k::text as row from api_keys k where id = $1', [key.id]);
    expect(rows[0]!.row).not.toContain(random);
    const trail = await audits(ws.id);
    expect(trail).toEqual([{ action: 'api_key.created', actor_id: ws.owner.userId, target: key.id, metadata: { name: 'Laptop', scopes: ['read'], expiresInDays: null } }]);
  });
});

describe('managing keys', () => {
  it('shows members their own keys and owners and admins every key', async () => {
    const ws = await newWorkspace('key-list');
    const admin = await addMember(ws, 'key-list-admin', 'admin');
    const viewer = await addMember(ws, 'key-list-viewer', 'viewer');
    const theirs = await createKey(viewer, ws.id, { name: 'viewer key' });
    const mine = await createKey(ws.owner, ws.id, { name: 'owner key' });
    expect((await listKeys(viewer, ws.id)).items.map((k) => [k.name, k.mine])).toEqual([['viewer key', true]]);
    expect((await listKeys(admin, ws.id)).items.map((k) => [k.name, k.mine, k.memberId])).toEqual([
      ['owner key', false, ws.owner.memberId],
      ['viewer key', false, viewer.memberId],
    ]);
    expect(JSON.stringify(await listKeys(admin, ws.id))).not.toContain(mine.secret.split('_')[2]);

    expect((await revoke(viewer, ws.id, mine.key.id)).status).toBe(404);
    expect((await probe(mine.secret)).status).toBe(200);
    expect((await revoke(admin, ws.id, theirs.key.id)).status).toBe(204);
    await expectRefused(theirs.secret);
    expect((await audits(ws.id)).at(-1)).toEqual({
      action: 'api_key.revoked',
      actor_id: admin.userId,
      target: theirs.key.id,
      metadata: { name: 'viewer key', memberId: viewer.memberId },
    });
  });

  it('keeps ten working keys per member, also when two are created at once', async () => {
    const ws = await newWorkspace('key-cap');
    const keys = [];
    for (let i = 0; i < 9; i++) keys.push(await createKey(ws.owner, ws.id, { name: `k${i}` }));
    const both = await Promise.all([1, 2].map(() => ws.owner.browser.post(`/api/w/${ws.id}/api-keys`, { name: 'last', expiresInDays: null })));
    expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
    // An expired key takes no place.
    await su.query(`update api_keys set expires_at = now() - interval '1 day' where id = $1`, [keys[0]!.key.id]);
    expect((await ws.owner.browser.post(`/api/w/${ws.id}/api-keys`, { name: 'next', expiresInDays: 30 })).status).toBe(201);
  });

  it('refuses scopes without read and a malformed id', async () => {
    const ws = await newWorkspace('key-input');
    expect((await ws.owner.browser.post(`/api/w/${ws.id}/api-keys`, { name: 'x', scopes: ['mark'], expiresInDays: null })).status).toBe(400);
    expect((await revoke(ws.owner, ws.id, 'nope')).status).toBe(400);
  });
});

describe('password reset', () => {
  it('through the operator link revokes the keys of the user in every workspace, and only theirs', async () => {
    const a = await newWorkspace('key-reset-a');
    const operator = await addMember(a, 'key-reset-operator', 'operator');
    const b = await createWorkspace(operator.browser, 'key-reset-b');
    const inA = await createKey(operator, a.id);
    const inB = await createKey(operator, b);
    const other = await createKey(a.owner, a.id);

    const out: string[] = [];
    const code = await main(['system', 'users', 'reset-link', operator.userId, '--actor', 'cli:key-test'], {
      env: { SYSTEM_DATABASE_URL: inject('systemUrl'), BETTER_AUTH_SECRET: hub.config.BETTER_AUTH_SECRET, BETTER_AUTH_URL: hub.config.BETTER_AUTH_URL },
      logger: createLogger({ level: 'fatal' }),
      stdout: (line) => out.push(line),
      stderr: () => undefined,
    });
    expect(code).toBe(0);
    const { token } = JSON.parse(out[0]!) as { token: string };
    expect((await new Browser(hub).post('/api/auth/reset-password', { newPassword: testPassword(), token })).status).toBe(200);

    await expectRefused(inA.secret);
    await expectRefused(inB.secret);
    expect((await probe(other.secret)).status).toBe(200);
    for (const [ws, key] of [[a.id, inA], [b, inB]] as const) {
      expect((await audits(ws)).at(-1)).toMatchObject({ action: 'api_key.revoked', actor_id: operator.userId, target: key.key.id, metadata: { reason: 'password_reset' } });
    }
  });

  it('through the mailed link revokes them too', async () => {
    const mailer = new FakeMailer();
    const mailHub = await startTestHub({ modules: [KeyProbeModule.register()], mailer });
    try {
      const ws = await newWorkspace('key-reset-mail', mailHub);
      const { secret } = await createKey(ws.owner, ws.id);
      expect((await probe(secret, {}, mailHub)).status).toBe(200);
      expect((await new Browser(mailHub).post('/api/auth/request-password-reset', { email: ws.owner.email, redirectTo: '/reset-password' })).status).toBe(200);
      const link = mailLink(await mailer.waitFor(ws.owner.email, /./));
      const token = new URL(link, 'http://x').searchParams.get('token')!;
      expect((await new Browser(mailHub).post('/api/auth/reset-password', { newPassword: testPassword(), token })).status).toBe(200);
      expect((await probe(secret, {}, mailHub)).status).toBe(401);
    } finally {
      await mailHub.close();
    }
  });
});

describe('password change', () => {
  it('by the signed-in user revokes their keys; a refused change leaves them', async () => {
    const ws = await newWorkspace('key-change');
    const { key, secret } = await createKey(ws.owner, ws.id);
    const change = (currentPassword: string) => ws.owner.browser.post('/api/auth/change-password', { currentPassword, newPassword: testPassword() });

    expect((await change(testPassword())).status).toBe(400);
    expect((await probe(secret)).status).toBe(200);

    expect((await change(ws.owner.password)).status).toBe(200);
    await expectRefused(secret);
    expect((await audits(ws.id)).at(-1)).toMatchObject({ action: 'api_key.revoked', actor_id: ws.owner.userId, target: key.id, metadata: { reason: 'password_changed' } });
  });
});

describe('limits', () => {
  it('caps the requests of one key, and the refused keys of one address', async () => {
    const limited = await startTestHub({ modules: [KeyProbeModule.register()] });
    try {
      const ws = await newWorkspace('key-limits', limited);
      const first = await createKey(ws.owner, ws.id);
      const second = await createKey(ws.owner, ws.id);
      const statuses: number[] = [];
      for (let i = 0; i < API_KEY_REQUESTS_PER_MINUTE + 5; i++) statuses.push((await probe(first.secret, {}, limited)).status);
      expect(statuses.slice(0, API_KEY_REQUESTS_PER_MINUTE).every((s) => s === 200)).toBe(true);
      expect(statuses).toContain(429);
      expect((await probe(second.secret, {}, limited)).status).toBe(200);

      const refused: number[] = [];
      for (let i = 0; i < API_KEY_FAILURES_PER_MINUTE + 5; i++) refused.push((await probe('gfk_bad', {}, limited)).status);
      expect(refused[0]).toBe(401);
      expect(refused.at(-1)).toBe(429);
    } finally {
      await limited.close();
    }
  });
});

describe('row security', () => {
  it('hides the keys of another workspace, and the lookup answers only what the check needs', async () => {
    const a = await newWorkspace('key-rls-a');
    const b = await newWorkspace('key-rls-b');
    const { key } = await createKey(a.owner, a.id);
    expect((await revoke(b.owner, b.id, key.id)).status).toBe(404);
    const app = new pg.Pool({ connectionString: inject('appUrl'), max: 1 });
    try {
      expect((await app.query('select 1 from api_keys where id = $1', [key.id])).rows).toEqual([]);
      const looked = await app.query('select * from lookup.api_key_auth($1)', [key.id]);
      expect(looked.fields.map((f) => f.name)).toEqual(['workspace_id', 'member_id', 'user_id', 'role', 'scopes', 'secret_hash', 'stale']);
    } finally {
      await app.end();
    }
  });
});
