import { randomBytes, randomUUID } from 'node:crypto';
import { Writable } from 'node:stream';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it, onTestFinished } from 'vitest';
import { createLogger } from '../../src/platform/logger.ts';
import { Browser, createWorkspace, HUB_ORIGIN, signUp, startTestHub, type SignedUp, type TestHub } from './hub-client.ts';

/** Both hubs share the database and the auth secret, so a session of one is valid on the other. */
const secret = randomBytes(32).toString('hex');
const tag = randomUUID().slice(0, 8);

let plain: TestHub;
let admins: TestHub;
let admin: SignedUp;
/** A second admin for the catalog, so the whole file stays under one admin's write rate. */
let catalogAdmin: SignedUp;
/** The admin the writes below are made as. */
let acting: SignedUp;
let user: SignedUp;
let systemPool: pg.Pool;
/** Every line the admins' hub logged, at every level. */
const logLines: string[] = [];
let ws: string;
let otherWs: string;

/** The same signed-in browser, pointed at another hub. */
function on(hub: TestHub, from: SignedUp): Browser {
  const browser = new Browser(hub);
  (browser as unknown as { cookies: Map<string, string> }).cookies = (from.browser as unknown as { cookies: Map<string, string> }).cookies;
  return browser;
}

const asAdmin = () => on(admins, acting);

function write(path: string, method: string, json: Record<string, unknown>, browser = asAdmin()): Promise<Response> {
  return browser.request(path, { method, json });
}

/** A body confirmed by the admin, with a reason. */
const confirmed = (extra: Record<string, unknown> = {}, reason = 'support ticket 42') => ({ ...extra, reason });

async function auditRows(action: string, target?: { workspaceId?: string; target?: string }) {
  const { rows } = await systemPool.query<{ actor_type: string; actor_id: string; metadata: Record<string, unknown> }>(
    `select actor_type, actor_id, metadata from audit_log
      where action = $1 and ($2::uuid is null or workspace_id = $2) and ($3::text is null or target = $3)
      order by at`,
    [action, target?.workspaceId ?? null, target?.target ?? null],
  );
  return rows;
}

async function seedIndustry(name: string, status = 'approved'): Promise<string> {
  const { rows } = await systemPool.query<{ id: string }>(
    `insert into industries (name_vi, name_en, lead_definition, score_criteria, default_keywords, default_service_profile, status)
     values ($1, $1, 'Buyers.', '{"realClient":"a","budgetOrDeadline":"b","serviceMatch":"c","detail":"d"}', '{}', '{"services":[],"tone":"","notes":""}', $2)
     returning id`,
    [name, status],
  );
  return rows[0]!.id;
}

async function setIndustry(workspaceId: string, industryId: string): Promise<void> {
  await systemPool.query(
    `insert into lead_settings (workspace_id, industry_id, keywords, min_score, stale_after_hours, service_profile)
     values ($1, $2, '{}', 0.5, 72, '{"services":[],"tone":"","notes":""}')
     on conflict (workspace_id) do update set industry_id = excluded.industry_id`,
    [workspaceId, industryId],
  );
}

beforeAll(async () => {
  systemPool = new pg.Pool({ connectionString: inject('systemUrl'), max: 2 });
  plain = await startTestHub({ env: { BETTER_AUTH_SECRET: secret } });
  admin = await signUp(plain, 'writeadmin');
  catalogAdmin = await signUp(plain, 'catalogadmin');
  acting = admin;
  user = await signUp(plain, 'writeuser');
  ws = await createWorkspace(admin.browser, `Write ${tag}`);
  otherWs = await createWorkspace(admin.browser, `Other ${tag}`);
  const logger = createLogger({
    level: 'trace',
    destination: new Writable({
      write(chunk, _encoding, callback) {
        logLines.push(String(chunk));
        callback();
      },
    }),
  });
  admins = await startTestHub({ env: { BETTER_AUTH_SECRET: secret, HUB_SYSTEM_ADMINS: `${admin.userId},${catalogAdmin.userId}` }, logger });
});

afterAll(async () => {
  await admins?.close();
  await plain?.close();
  await systemPool?.end();
});

describe('back office writes on a workspace', () => {
  it('refuses to restore a workspace that is not deleted with 409', async () => {
    const res = await write(`/api/system/workspaces/${ws}/restore`, 'POST', confirmed());
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: { code: 'CONFLICT' } });
  });

  it('restores a deleted workspace', async () => {
    await systemPool.query(`update organization set deleted_at = now() where id = $1`, [otherWs]);
    const res = await write(`/api/system/workspaces/${otherWs}/restore`, 'POST', confirmed());
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ workspaceId: otherWs, deletedAt: expect.any(String) });
    expect(await auditRows('workspace.restored', { workspaceId: otherWs })).toHaveLength(1);
  });
});

describe('what every back office write requires', () => {
  /** A deleted workspace the refused restores below must leave deleted. */
  let gone: string;
  const before = async () => (await systemPool.query(`select deleted_at from organization where id = $1`, [gone])).rows[0];

  beforeAll(async () => {
    gone = await createWorkspace(admin.browser, `Gone ${tag}`);
    await systemPool.query(`update organization set deleted_at = now() where id = $1`, [gone]);
  });

  it('answers 400 without a reason, with a short one or with fields it does not take, and changes nothing', async () => {
    const state = await before();
    const path = `/api/system/workspaces/${gone}/restore`;
    for (const body of [{}, { reason: ' ab ' }, { ...confirmed(), password: 'no longer asked' }, { ...confirmed(), actor: 'web:someone-else' }]) {
      const res = await write(path, 'POST', body);
      expect(res.status, JSON.stringify(body)).toBe(400);
    }
    expect(await before()).toEqual(state);
  });

  it('answers 404 to a user outside the admin list and changes nothing', async () => {
    const state = await before();
    const res = await write(`/api/system/workspaces/${gone}/restore`, 'POST', { reason: 'not mine' }, on(admins, user));
    expect(res.status).toBe(404);
    expect(await before()).toEqual(state);
  });

  it('answers 403 to a write from a foreign origin', async () => {
    const res = await asAdmin().request(`/api/system/workspaces/${gone}/restore`, {
      method: 'POST',
      json: confirmed(),
      headers: { origin: 'https://evil.example' },
    });
    expect(res.status).toBe(403);
    expect(HUB_ORIGIN).not.toBe('https://evil.example');
  });

  it('takes a reason of 400 characters behind the longest purpose', async () => {
    const industry = await seedIndustry(`Long ${tag}`);
    await systemPool.query(`insert into industry_sources (industry_id, channel, action, params, created_by) values ($1, 'threads', 'search', $2, 'test')`, [
      industry,
      { q: `long ${tag}` },
    ]);
    const res = await write(`/api/system/industries/${industry}/sources/sync`, 'POST', confirmed({}, 'x'.repeat(400)));
    expect(res.status).toBe(200);
  });
});

describe('back office writes on the industry catalog', () => {
  beforeAll(() => {
    acting = catalogAdmin;
  });
  afterAll(() => {
    acting = admin;
  });

  it('reviews a pending industry once; a second review is a conflict and a missing one 404', async () => {
    const pending = await seedIndustry(`Pending ${tag}`, 'pending');
    const res = await write(`/api/system/industries/${pending}/review`, 'POST', confirmed({ decision: 'approved' }));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ id: pending, status: 'approved', reviewedBy: `web:${catalogAdmin.userId}` });
    expect((await write(`/api/system/industries/${pending}/review`, 'POST', confirmed({ decision: 'rejected' }))).status).toBe(409);
    expect((await write(`/api/system/industries/${randomUUID()}/review`, 'POST', confirmed({ decision: 'approved' }))).status).toBe(404);
  });

  it('updates the profile and names the fields that changed', async () => {
    const industry = await seedIndustry(`Edit ${tag}`);
    const profile = {
      nameVi: `Sửa ${tag}`,
      nameEn: `Edit ${tag}`,
      leadDefinition: 'People asking for a quote.',
      scoreCriteria: { realClient: 'a', budgetOrDeadline: 'b', serviceMatch: 'c', detail: 'd' },
      defaultKeywords: [],
      defaultServiceProfile: { services: [], tone: 'friendly', notes: '' },
    };
    const res = await write(`/api/system/industries/${industry}`, 'PATCH', confirmed({ profile }));
    expect(res.status, await res.clone().text()).toBe(200);
    const body = (await res.json()) as { industry: { nameVi: string }; changed: string[] };
    expect(body.industry.nameVi).toBe(`Sửa ${tag}`);
    expect(body.changed).toEqual(expect.arrayContaining(['nameVi', 'leadDefinition']));
    expect(await auditRows('industry.updated', { target: `industry:${industry}` })).toEqual([expect.objectContaining({ actor_id: `web:${catalogAdmin.userId}` })]);
  });

  it('makes an approved industry priority once, and refuses one that is not approved', async () => {
    const industry = await seedIndustry(`Priority ${tag}`);
    // Other files share the database: a priority industry left behind would be searched, read and labelled there.
    onTestFinished(async () => { await systemPool.query('update industries set priority = false where id = $1', [industry]); });
    // Proposed by a workspace: the flag is the operator's, so nothing lands in that workspace's audit log.
    await systemPool.query('update industries set created_by_workspace_id = $1 where id = $2', [ws, industry]);
    const before = (await systemPool.query<{ n: number }>('select count(*)::int as n from audit_log where workspace_id = $1', [ws])).rows[0]!.n;
    const res = await write(`/api/system/industries/${industry}/priority`, 'PATCH', confirmed({ priority: true }));
    expect(res.status, await res.clone().text()).toBe(200);
    expect(await res.json()).toMatchObject({ industry: { id: industry, priority: true }, changed: ['priority'] });
    const again = await write(`/api/system/industries/${industry}/priority`, 'PATCH', confirmed({ priority: true }));
    expect(await again.json()).toMatchObject({ industry: { priority: true }, changed: [] });
    expect(await auditRows('industry.updated', { target: `industry:${industry}` })).toEqual([
      expect.objectContaining({ actor_id: `web:${catalogAdmin.userId}`, metadata: expect.objectContaining({ changed: ['priority'], priority: true }) }),
    ]);
    expect((await systemPool.query<{ n: number }>('select count(*)::int as n from audit_log where workspace_id = $1', [ws])).rows[0]!.n).toBe(before);
    const pending = await seedIndustry(`Priority pending ${tag}`, 'pending');
    expect((await write(`/api/system/industries/${pending}/priority`, 'PATCH', confirmed({ priority: true }))).status).toBe(409);
  });

  it('retires an industry and moves its workspaces; moving to itself is invalid', async () => {
    const from = await seedIndustry(`From ${tag}`);
    const to = await seedIndustry(`To ${tag}`);
    await setIndustry(ws, from);
    const self = await write(`/api/system/industries/${from}/retire`, 'POST', confirmed({ moveTo: from }));
    expect(self.status).toBe(400);
    expect(await self.json()).toMatchObject({ error: { code: 'BAD_INPUT', message: 'moveTo names the industry being retired' } });
    const res = await write(`/api/system/industries/${from}/retire`, 'POST', confirmed({ moveTo: to }));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ industry: { id: from, status: 'retired' }, moved: 1 });
    expect((await systemPool.query(`select industry_id from lead_settings where workspace_id = $1`, [ws])).rows[0].industry_id).toBe(to);
    expect((await write(`/api/system/industries/${from}/retire`, 'POST', confirmed())).status).toBe(409);
  });

  it('adds, disables and removes a catalog source; a bad spec is 400 and a duplicate 409', async () => {
    const industry = await seedIndustry(`Sources ${tag}`);
    const spec = { channel: 'threads', action: 'search', params: { q: `cần thợ ${tag}` } };
    const added = await write(`/api/system/industries/${industry}/sources`, 'POST', confirmed(spec));
    expect(added.status).toBe(201);
    const source = (await added.json()) as { id: string; enabled: boolean; createdBy: string };
    expect(source).toMatchObject({ enabled: true, createdBy: `web:${catalogAdmin.userId}` });
    expect((await write(`/api/system/industries/${industry}/sources`, 'POST', confirmed(spec))).status).toBe(409);
    expect((await write(`/api/system/industries/${industry}/sources`, 'POST', confirmed({ ...spec, channel: 'x' }))).status).toBe(400);

    const disabled = await write(`/api/system/industry-sources/${source.id}`, 'PATCH', confirmed({ enabled: false }));
    expect(disabled.status).toBe(200);
    expect(await disabled.json()).toMatchObject({ id: source.id, enabled: false });
    expect((await write(`/api/system/industry-sources/${source.id}/remove`, 'POST', confirmed())).status).toBe(200);
    expect((await write(`/api/system/industry-sources/${source.id}/remove`, 'POST', confirmed())).status).toBe(404);
  });

  it('answers how many workspaces the catalog of an industry serves', async () => {
    const industry = await seedIndustry(`Sync ${tag}`);
    await setIndustry(ws, industry);
    await systemPool.query(`insert into industry_sources (industry_id, channel, action, params, created_by) values ($1, 'threads', 'search', $2, 'test')`, [
      industry,
      { q: `sync ${tag}` },
    ]);
    const res = await write(`/api/system/industries/${industry}/sources/sync`, 'POST', confirmed());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ industryId: industry, workspaces: 1 });
  });

  it('refuses a retirement while another runs on the industry, and still answers reads and syncs', async () => {
    const industry = await seedIndustry(`Busy ${tag}`);
    await systemPool.query(`insert into industry_sources (industry_id, channel, action, params, created_by) values ($1, 'threads', 'search', $2, 'test')`, [
      industry,
      { q: `busy ${tag}` },
    ]);
    const holder = await systemPool.connect();
    try {
      // Holds the lock a running sync or retirement of this industry takes.
      await holder.query(`select pg_advisory_lock(hashtext('industry-run'), hashtext($1))`, [industry]);
      const [retire, read, sync] = await Promise.all([
        write(`/api/system/industries/${industry}/retire`, 'POST', confirmed()),
        asAdmin().request(`/api/system/industries/${industry}`),
        write(`/api/system/industries/${industry}/sources/sync`, 'POST', confirmed()),
      ]);
      expect(retire.status).toBe(409);
      expect(await retire.json()).toMatchObject({ error: { code: 'CONFLICT' } });
      expect(read.status).toBe(200);
      // A sync only counts: it writes nothing and takes no lock.
      expect(sync.status).toBe(200);
    } finally {
      await holder.query(`select pg_advisory_unlock(hashtext('industry-run'), hashtext($1))`, [industry]);
      holder.release();
    }
    expect((await write(`/api/system/industries/${industry}/sources/sync`, 'POST', confirmed())).status).toBe(200);
  });
});

describe('back office write logs', () => {
  it('never carries a password', () => {
    expect(logLines.length).toBeGreaterThan(0);
    const all = logLines.join('\n');
    expect(all).not.toContain(admin.password);
    expect(all).not.toContain(catalogAdmin.password);
    expect(all).not.toContain(user.password);
  });
});
