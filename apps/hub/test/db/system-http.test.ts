import { randomBytes, randomUUID } from 'node:crypto';
import { Writable } from 'node:stream';
import type { SystemWorkspaceDetail } from '@gomfeed/contracts';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { SYSTEM_ADMIN, SYSTEM_READS } from '../../src/modules/identity/adapters/http/identity-tokens.ts';
import { IdentityModule } from '../../src/modules/identity/index.ts';
import { createLogger } from '../../src/platform/logger.ts';
import { Browser, createWorkspace, signUp, startTestHub, type SignedUp, type TestHub } from './hub-client.ts';

/** Both hubs share the database and the auth secret, so a session of one is valid on the other. */
const secret = randomBytes(32).toString('hex');

let plain: TestHub;
let admins: TestHub;
let admin: SignedUp;
let user: SignedUp;
let systemPool: pg.Pool;
const warnings: Record<string, unknown>[] = [];
/** System connections open after the hub without admins answered a back-office request, before the other hub boots. */
let connectionsWithoutAdmins: number;

/** The same signed-in browser, pointed at another hub. */
function on(hub: TestHub, from: SignedUp): Browser {
  const browser = new Browser(hub);
  (browser as unknown as { cookies: Map<string, string> }).cookies = (from.browser as unknown as { cookies: Map<string, string> }).cookies;
  return browser;
}

async function systemAdminConnections(): Promise<number> {
  const { rows } = await systemPool.query<{ n: number }>(`select count(*)::int as n from pg_stat_activity where application_name = 'hub-system-admin'`);
  return rows[0]!.n;
}

beforeAll(async () => {
  systemPool = new pg.Pool({ connectionString: inject('systemUrl'), max: 1 });
  plain = await startTestHub({ env: { BETTER_AUTH_SECRET: secret } });
  admin = await signUp(plain, 'sysadmin');
  user = await signUp(plain, 'sysuser');
  expect((await admin.browser.request('/api/system/me')).status).toBe(404);
  connectionsWithoutAdmins = await systemAdminConnections();
  const logger = createLogger({
    level: 'warn',
    destination: new Writable({
      write(chunk, _encoding, callback) {
        warnings.push(JSON.parse(String(chunk)) as Record<string, unknown>);
        callback();
      },
    }),
  });
  admins = await startTestHub({ env: { BETTER_AUTH_SECRET: secret, HUB_SYSTEM_ADMINS: admin.userId }, logger });
});

afterAll(async () => {
  await admins?.close();
  await plain?.close();
  await systemPool?.end();
});

describe('system back office scope', () => {
  it('answers 404 to everyone, admin included, while no admin is configured, and opens no system connection', async () => {
    expect((await admin.browser.request('/api/system/me')).status).toBe(404);
    expect((await new Browser(plain).request('/api/system/me')).status).toBe(404);
    expect(connectionsWithoutAdmins).toBe(0);
    expect(await admin.browser.getJson('/api/me')).not.toHaveProperty('systemAdmin');
  });

  it('answers the listed admin with who they are', async () => {
    const res = await on(admins, admin).request('/api/system/me');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ user: { id: admin.userId, email: admin.email, name: 'sysadmin' } });
  });

  it('answers 404, with the shape of any missing route, to a user outside the list and to a signed-out visitor', async () => {
    const outsider = await on(admins, user).request('/api/system/me');
    expect(outsider.status).toBe(404);
    expect(await outsider.json()).toEqual({ error: { code: 'NOT_FOUND', message: 'Not found' } });
    expect((await new Browser(admins).request('/api/system/me')).status).toBe(404);
    expect(warnings).toContainEqual(expect.objectContaining({ userId: user.userId, cause: 'not-admin', path: '/api/system/me' }));
  });

  it('answers 404 to the admin on a path that is not the exact lower-case prefix', async () => {
    expect((await on(admins, admin).request('/api/System/me')).status).toBe(404);
  });

  it('marks only the admin as such in /api/me', async () => {
    expect(await on(admins, admin).getJson('/api/me')).toMatchObject({ systemAdmin: true });
    expect(await on(admins, user).getJson('/api/me')).not.toHaveProperty('systemAdmin');
  });

  it('refuses to boot when the system DSN does not bypass RLS', async () => {
    await expect(
      startTestHub({
        env: { BETTER_AUTH_SECRET: secret, HUB_SYSTEM_ADMINS: admin.userId, SYSTEM_DATABASE_URL: inject('appUrl') },
        logger: createLogger({ level: 'fatal' }),
      }),
    ).rejects.toThrow(/SYSTEM_DATABASE_URL/);
  });

  it('never exports the system admin service from the identity module (exports become global)', () => {
    expect(IdentityModule.register().exports ?? []).not.toContain(SYSTEM_ADMIN);
  });
});

/** Seeds of the back-office reads: two workspaces of the admin with their own industry and model calls. */
const tag = randomUUID().slice(0, 8);
let wsA: string;
let wsB: string;
let industryA: string;
let industryB: string;

async function seedIndustry(name: string): Promise<string> {
  const { rows } = await systemPool.query<{ id: string }>(
    `insert into industries (name_vi, name_en, lead_definition, score_criteria, default_keywords, default_service_profile, status)
     values ($1, $1, 'Buyers.', '{"realClient":"a","budgetOrDeadline":"b","serviceMatch":"c","detail":"d"}', '{}', '{"services":[],"tone":"","notes":""}', 'approved')
     returning id`,
    [name],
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

async function addCalls(workspaceId: string, task: string, n: number): Promise<void> {
  await systemPool.query(
    `insert into llm_calls (workspace_id, task, model, prompt_version, input_sha256, latency_ms, ok)
     select $1, $2, 'm', 'v1', 'x', 1, true from generate_series(1, $3::int)`,
    [workspaceId, task, n],
  );
}

/** Audit rows the admin's back-office requests left, by action. */
async function auditByAdmin(action?: string): Promise<number> {
  const { rows } = await systemPool.query<{ n: number }>(
    `select count(*)::int as n from audit_log where actor_id = $1 and ($2::text is null or action = $2)`,
    [`web:${admin.userId}`, action ?? null],
  );
  return rows[0]!.n;
}

const dayAgo = () => new Date(Date.now() - 86_400_000).toISOString();

describe('back office reads', () => {
  beforeAll(async () => {
    wsA = await createWorkspace(admin.browser, `Acme ${tag}`);
    wsB = await createWorkspace(admin.browser, `Beta ${tag}`);
    industryA = await seedIndustry(`Spa ${tag}`);
    industryB = await seedIndustry(`Nội thất ${tag}`);
    await setIndustry(wsA, industryA);
    await setIndustry(wsB, industryB);
    await addCalls(wsA, 'classify', 3);
    await addCalls(wsA, 'detect', 1);
    await addCalls(wsB, 'classify', 5);
    await systemPool.query(`insert into industry_sources (industry_id, channel, action, params, created_by) values ($1, 'facebook', 'group', $2, 'test')`, [
      industryA,
      { group: `grp${tag}` },
    ]);
    await systemPool.query(`insert into pool_feeds (channel, action, params) values ('facebook', 'group', $1)`, [{ group: `grp${tag}` }]);
  });

  const listRoutes = () => [
    '/api/system/workspaces',
    '/api/system/users',
    '/api/system/industries',
    `/api/system/industries/${industryA}/sources`,
    '/api/system/pool-feeds',
    `/api/system/audit?from=${encodeURIComponent(dayAgo())}`,
  ];
  const detailRoutes = () => [`/api/system/workspaces/${wsA}`, `/api/system/industries/${industryA}`];

  it('answers every read route to the admin and 404 to a user outside the list', async () => {
    for (const route of [...listRoutes(), ...detailRoutes()]) {
      expect((await on(admins, admin).request(route)).status, route).toBe(200);
      expect((await on(admins, user).request(route)).status, route).toBe(404);
    }
  });

  it('answers 400 to an unknown parameter and to a page over 100 rows', async () => {
    for (const route of listRoutes()) {
      const sep = route.includes('?') ? '&' : '?';
      expect((await on(admins, admin).request(`${route}${sep}bogus=1`)).status, route).toBe(400);
      expect((await on(admins, admin).request(`${route}${sep}perPage=101`)).status, route).toBe(400);
    }
    expect((await on(admins, admin).request('/api/system/audit')).status).toBe(400);
  });

  it('answers 404 to a workspace or an industry that does not exist', async () => {
    const missing = randomUUID();
    for (const route of [`/api/system/workspaces/${missing}`, '/api/system/workspaces/not-an-id', `/api/system/industries/${missing}`, `/api/system/industries/${missing}/sources`]) {
      const res = await on(admins, admin).request(route);
      expect(res.status, route).toBe(404);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe('NOT_FOUND');
    }
  });

  it('shows each workspace only its own model calls and industry', async () => {
    const a = await on(admins, admin).getJson<SystemWorkspaceDetail>(`/api/system/workspaces/${wsA}`);
    const b = await on(admins, admin).getJson<SystemWorkspaceDetail>(`/api/system/workspaces/${wsB}`);
    expect(a.usage).toMatchObject({ classify: 3, lead: 1 });
    expect(a.industry?.id).toBe(industryA);
    expect(a.owners).toEqual([{ id: admin.userId, name: 'sysadmin', email: admin.email }]);
    expect(b.usage).toMatchObject({ classify: 5, lead: 0 });
    expect(b.industry?.id).toBe(industryB);
  });

  it('lists the workspaces with their members, filtered and paged', async () => {
    const page = await on(admins, admin).getJson<{ items: { id: string; memberCount: number }[]; total: number }>(`/api/system/workspaces?q=${tag}`);
    expect(page.total).toBe(page.items.length);
    expect(page.items.find((row) => row.id === wsB)).toMatchObject({ memberCount: 1 });
    const byIndustry = await on(admins, admin).getJson<{ items: { id: string }[]; total: number }>(`/api/system/workspaces?industryId=${industryA}`);
    expect(byIndustry.items.map((row) => row.id)).toEqual([wsA]);
    const past = await on(admins, admin).getJson<{ items: unknown[]; total: number }>(`/api/system/workspaces?q=${tag}&page=9`);
    expect(past).toMatchObject({ items: [], total: 2 });
  });

  it('lists accounts without any secret column', async () => {
    const page = await on(admins, admin).getJson<{ items: Record<string, unknown>[]; total: number }>(`/api/system/users?q=${encodeURIComponent(admin.email)}`);
    expect(page.total).toBe(1);
    expect(Object.keys(page.items[0]!).sort()).toEqual(['createdAt', 'email', 'id', 'name', 'providers', 'workspaceCount']);
    expect(page.items[0]).toMatchObject({ id: admin.userId, providers: ['credential'], workspaceCount: 2 });
    expect(JSON.stringify(page)).not.toContain(admin.password);
  });

  it('takes no filter on email verification or creation time', async () => {
    for (const query of ['verified=false', `createdBefore=${encodeURIComponent(new Date().toISOString())}`]) {
      expect((await on(admins, admin).request(`/api/system/users?${query}`)).status, query).toBe(400);
    }
  });

  it('audits one row per request of the two reads that show emails, and nothing for the others', async () => {
    const read = (route: string) => on(admins, admin).getJson(route);
    for (const [route, action] of [
      ['/api/system/users', 'user.listed'],
      [`/api/system/workspaces/${wsA}`, 'workspace.viewed'],
    ] as const) {
      const before = await auditByAdmin(action);
      await read(route);
      expect(await auditByAdmin(action), route).toBe(before + 1);
    }
    const { rows } = await systemPool.query(`select workspace_id from audit_log where actor_id = $1 and action = 'workspace.viewed'`, [`web:${admin.userId}`]);
    expect(rows.every((row) => row.workspace_id === wsA || row.workspace_id === wsB)).toBe(true);
    const before = await auditByAdmin();
    for (const route of [...listRoutes().filter((r) => !r.includes('/users')), `/api/system/industries/${industryA}`]) await read(route);
    expect(await auditByAdmin()).toBe(before);
  });

  it('reads the trail of one workspace or of none', async () => {
    await on(admins, admin).getJson(`/api/system/workspaces/${wsA}`);
    const one = await on(admins, admin).getJson<{ items: { workspaceId: string; workspaceName: string; action: string }[] }>(
      `/api/system/audit?workspaceId=${wsA}&action=workspace.viewed`,
    );
    expect(one.items.length).toBeGreaterThan(0);
    expect(one.items.every((row) => row.workspaceId === wsA && row.workspaceName === `Acme ${tag}`)).toBe(true);
    const none = await on(admins, admin).getJson<{ items: { workspaceId: string | null; action: string }[] }>(
      `/api/system/audit?scope=system&from=${encodeURIComponent(dayAgo())}&action=user.listed`,
    );
    expect(none.items.length).toBeGreaterThan(0);
    expect(none.items.every((row) => row.workspaceId === null)).toBe(true);
  });

  it('names the admin behind a back-office row', async () => {
    await on(admins, admin).getJson('/api/system/users');
    const page = await on(admins, admin).getJson<{ items: { actorType: string; actorId: string; actorName: string | null }[] }>(
      `/api/system/audit?scope=system&from=${encodeURIComponent(dayAgo())}&action=user.listed`,
    );
    const mine = page.items.filter((row) => row.actorId === `web:${admin.userId}`);
    expect(mine.length).toBeGreaterThan(0);
    expect(mine.every((row) => row.actorType === 'system' && row.actorName !== null)).toBe(true);
  });

  it('filters the pool feeds by the industries that read them', async () => {
    const page = await on(admins, admin).getJson<{ items: { params: { group?: string }; industryIds: string[] }[] }>(`/api/system/pool-feeds?industryId=${industryA}`);
    expect(page.items).toEqual([expect.objectContaining({ params: { group: `grp${tag}` }, industryIds: [industryA] })]);
    const sources = await on(admins, admin).getJson<{ items: { industryId: string }[]; total: number }>(`/api/system/industries/${industryA}/sources?channel=facebook`);
    expect(sources.total).toBe(1);
  });

  it('never exports the back-office reads from the identity module', () => {
    expect(IdentityModule.register().exports ?? []).not.toContain(SYSTEM_READS);
  });
});
