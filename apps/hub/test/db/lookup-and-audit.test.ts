import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { recordAudit } from '../../src/platform/audit.ts';
import { createSystemDb, type SystemDb } from '../../src/platform/db/with-system.ts';
import { createTenantDb, type TenantDb } from '../../src/platform/db/with-tenant.ts';
import { expectSqlState, seedWorkspace } from './helpers.ts';

const A = randomUUID();

let appPool: pg.Pool;
let systemPool: pg.Pool;
let su: pg.Client;
let tenant: TenantDb;
let system: SystemDb;

beforeAll(async () => {
  appPool = new pg.Pool({ connectionString: inject('appUrl'), max: 2 });
  systemPool = new pg.Pool({ connectionString: inject('systemUrl'), max: 2 });
  su = new pg.Client({ connectionString: inject('superUrl') });
  await su.connect();
  tenant = createTenantDb(appPool);
  system = createSystemDb(systemPool);
  await seedWorkspace(systemPool, A, 'Lookup');
});

afterAll(async () => {
  await Promise.all([appPool?.end(), systemPool?.end(), su?.end()]);
});

describe('lookup functions', () => {
  it('hub_app gets only the declared column without a tenant context', async () => {
    const result = await appPool.query('select * from lookup.workspace_timezone($1)', [A]);
    expect(result.fields.map((field) => field.name)).toEqual(['timezone']);
    expect(result.rows).toEqual([{ timezone: 'Asia/Ho_Chi_Minh' }]);
  });

  it('hub_app still cannot read the table behind it without a tenant', async () => {
    const { rows } = await appPool.query('select count(*)::int as n from workspace_settings where workspace_id = $1', [A]);
    expect(rows[0]?.n).toBe(0);
  });

  it('hub_lookup holds SELECT on the declared columns only', async () => {
    await su.query('begin');
    try {
      await su.query('set local role hub_lookup');
      await expectSqlState(su.query('select updated_at from public.workspace_settings'), '42501');
    } finally {
      await su.query('rollback');
    }
  });

  it('hub_app cannot create functions in lookup', async () => {
    await expectSqlState(
      appPool.query(`create function lookup.evil() returns int language sql as 'select 1'`),
      '42501',
    );
  });
});

describe('audit_log is append-only', () => {
  it('hub_app can append inside its workspace', async () => {
    await tenant.withTenant(A, (tx) =>
      recordAudit(tx, { workspaceId: A, actor: { type: 'user', id: 'u1' }, action: 'test.appended' }),
    );
    const { rows } = await systemPool.query(`select count(*)::int as n from audit_log where action = 'test.appended'`);
    expect(rows[0]?.n).toBe(1);
  });

  for (const role of ['hub_app', 'hub_system'] as const) {
    it(`${role} cannot UPDATE, DELETE or TRUNCATE audit_log, llm_calls or lead_events`, async () => {
      const pool = role === 'hub_app' ? appPool : systemPool;
      for (const statement of [
        `update audit_log set action = 'x.y'`,
        'delete from audit_log',
        'truncate audit_log',
        `update llm_calls set ok = true`,
        'delete from llm_calls',
        'truncate llm_calls',
        `update lead_events set actor_member_id = null`,
        'delete from lead_events',
        'truncate lead_events',
      ]) {
        const client = await pool.connect();
        try {
          await client.query('begin');
          await client.query(`select set_config('app.workspace_id', $1, true)`, [A]);
          await expectSqlState(client.query(statement), '42501');
        } finally {
          await client.query('rollback');
          client.release();
        }
      }
    });
  }
});

describe('withSystem', () => {
  it('requires a reason', async () => {
    await expect(system.withSystem('  ', async () => 1)).rejects.toThrow(TypeError);
  });

  it('audits writes with the reason and skips the audit for read-only work', async () => {
    const before = await systemPool.query(`select count(*)::int as n from audit_log where action = 'system.write'`);
    await system.withSystem('read workspace settings', (tx) => tx.execute(sql`select count(*) from workspace_settings`));
    await system.withSystem('touch test settings', (tx) => tx.execute(sql`update workspace_settings set updated_at = now() where workspace_id = ${A}`), {
      actor: 'tester',
      workspaceId: A,
    });
    const { rows } = await systemPool.query<{ n: number; reason: string; actor_id: string }>(
      `select count(*) over ()::int as n, metadata->>'reason' as reason, actor_id
         from audit_log where action = 'system.write' order by at desc limit 1`,
    );
    expect(rows[0]?.n).toBe((before.rows[0]?.n ?? 0) + 1);
    expect(rows[0]).toMatchObject({ reason: 'touch test settings', actor_id: 'tester' });
  });
});
