import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { findIndustry, workspaceIndustry } from '../../src/modules/leads/app/industry-catalog.ts';
import { createTenantDb, type TenantDb } from '../../src/platform/db/with-tenant.ts';
import { expectSqlState, seedWorkspace } from './helpers.ts';

const A = randomUUID();
const B = randomUUID();
let appPool: pg.Pool;
let systemPool: pg.Pool;
let tenant: TenantDb;

const PROFILE = {
  lead_definition: 'People who need someone to do this work for them.',
  score_criteria: JSON.stringify({ realClient: 'a', budgetOrDeadline: 'b', serviceMatch: 'c', detail: 'd' }),
  default_service_profile: JSON.stringify({ services: [], tone: 'polite', notes: '' }),
};

/** Inserted as hub_system, which reviews the catalog. */
async function industry(name: string, status: string, createdBy: string | null): Promise<string> {
  const { rows } = await systemPool.query<{ id: string }>(
    `insert into industries (name_vi, name_en, lead_definition, score_criteria, default_keywords, default_service_profile, status, created_by_workspace_id)
     values ($1, $1, $2, $3, '{}', $4, $5, $6) returning id`,
    [name, PROFILE.lead_definition, PROFILE.score_criteria, PROFILE.default_service_profile, status, createdBy],
  );
  return rows[0]!.id;
}

/** One statement as hub_app in workspace `ws`, rolled back. */
async function asApp(ws: string, statement: string, params: unknown[] = []) {
  const client = await appPool.connect();
  try {
    await client.query('begin');
    await client.query(`select set_config('app.workspace_id', $1, true)`, [ws]);
    return await client.query(statement, params);
  } finally {
    await client.query('rollback');
    client.release();
  }
}

let approved: string;
let pendingOfB: string;
let rejectedOfA: string;

beforeAll(async () => {
  appPool = new pg.Pool({ connectionString: inject('appUrl'), max: 2 });
  systemPool = new pg.Pool({ connectionString: inject('systemUrl'), max: 2 });
  tenant = createTenantDb(appPool);
  await seedWorkspace(systemPool, A, 'IndustryA');
  await seedWorkspace(systemPool, B, 'IndustryB');
  approved = await industry('Approved', 'approved', B);
  pendingOfB = await industry('Pending of B', 'pending', B);
  rejectedOfA = await industry('Rejected of A', 'rejected', A);
});

afterAll(async () => {
  await Promise.all([appPool?.end(), systemPool?.end()]);
});

describe('industries catalog', () => {
  it('shows a workspace the approved industries and its own, never another workspace’s pending ones', async () => {
    const seen = async (ws: string) => (await asApp(ws, 'select id from industries where id = any($1)', [[approved, pendingOfB, rejectedOfA]])).rows.map((r) => r.id).sort();
    expect(await seen(A)).toEqual([approved, rejectedOfA].sort());
    expect(await seen(B)).toEqual([approved, pendingOfB].sort());
    expect(await tenant.withTenant(A, (tx) => findIndustry(tx, pendingOfB))).toBeNull();
    expect(await tenant.withTenant(A, (tx) => findIndustry(tx, approved))).toMatchObject({ id: approved, status: 'approved', nameEn: 'Approved' });
    // Without a tenant only approved industries show.
    expect((await appPool.query('select id from industries where id = any($1)', [[approved, pendingOfB, rejectedOfA]])).rows.map((r) => r.id)).toEqual([approved]);
  });

  it('lets a workspace add an industry of its own only as approved by the hub', async () => {
    const insert = `insert into industries (name_vi, name_en, lead_definition, score_criteria, default_keywords, default_service_profile, status, created_by_workspace_id, reviewed_by)
                    values ('x', 'x', $1, $2, '{}', $3, $4, $5, $6)`;
    const values = (status: string, ws: string, reviewedBy: string | null) => [PROFILE.lead_definition, PROFILE.score_criteria, PROFILE.default_service_profile, status, ws, reviewedBy];
    expect((await asApp(A, insert, values('approved', A, 'auto'))).rowCount).toBe(1);
    await expectSqlState(asApp(A, insert, values('pending', A, null)), '42501');
    await expectSqlState(asApp(A, insert, values('approved', A, null)), '42501');
    await expectSqlState(asApp(A, insert, values('approved', A, 'someone')), '42501');
    await expectSqlState(asApp(A, insert, values('retired', A, 'auto')), '42501');
    await expectSqlState(asApp(A, insert, values('approved', B, 'auto')), '42501');
    // Priority is the operator's: a workspace cannot add an industry already kept warm.
    const priority = insert.replace('reviewed_by)', 'reviewed_by, priority)').replace('$6)', '$6, true)');
    await expectSqlState(asApp(A, priority, values('approved', A, 'auto')), '42501');
  });

  it('shows a retired industry only to the workspaces that still use it', async () => {
    const retired = await industry('Retired', 'retired', null);
    const settings = `insert into lead_settings (workspace_id, industry_id, keywords, min_score, stale_after_hours, service_profile)
                      values ($1, $2, '{}', 0.6, 72, '{"services":[],"tone":"x","notes":""}')
                      on conflict (workspace_id) do update set industry_id = excluded.industry_id`;
    const seen = async (ws: string) => (await asApp(ws, 'select id from industries where id = $1', [retired])).rows.length;
    await systemPool.query(settings, [B, retired]);
    try {
      expect(await seen(B)).toBe(1);
      expect(await tenant.withTenant(B, (tx) => workspaceIndustry(tx))).toMatchObject({ id: retired, status: 'retired' });
      expect(await seen(A)).toBe(0);
      expect(await tenant.withTenant(A, (tx) => findIndustry(tx, retired))).toBeNull();
    } finally {
      await systemPool.query(`update lead_settings set industry_id = null where workspace_id = $1`, [B]);
    }
    expect(await seen(B)).toBe(0);
  });

  it('never lets a workspace change or remove an industry', async () => {
    for (const statement of [`update industries set status = 'approved' where id = '${rejectedOfA}'`, `delete from industries where id = '${rejectedOfA}'`, 'truncate industries']) {
      await expectSqlState(asApp(A, statement), '42501');
    }
  });

  it('reads the workspace industry through its lead settings, none when it is hidden', async () => {
    const settings = `insert into lead_settings (workspace_id, industry_id, keywords, min_score, stale_after_hours, service_profile)
                      values ($1, $2, '{}', 0.6, 72, '{"services":[],"tone":"x","notes":""}')
                      on conflict (workspace_id) do update set industry_id = excluded.industry_id`;
    await systemPool.query(settings, [A, approved]);
    expect(await tenant.withTenant(A, (tx) => workspaceIndustry(tx))).toMatchObject({ id: approved });
    // An industry the workspace cannot see (set behind its back) counts as none.
    await systemPool.query(settings, [A, pendingOfB]);
    expect(await tenant.withTenant(A, (tx) => workspaceIndustry(tx))).toBeNull();
    expect(await tenant.withTenant(B, (tx) => workspaceIndustry(tx))).toBeNull();
  });
});
