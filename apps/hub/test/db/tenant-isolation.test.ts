import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { workspaceSettings } from '../../src/modules/identity/schema.ts';
import { secrets as secretsTable } from '../../src/platform/db/platform-schema.ts';
import { assertConnectionRole } from '../../src/platform/db/pool.ts';
import { createTenantDb, type TenantDb } from '../../src/platform/db/with-tenant.ts';
import { createSecrets } from '../../src/platform/secrets.ts';
import { expectSqlState, seedWorkspace } from './helpers.ts';

const A = randomUUID();
const B = randomUUID();
const actor = { type: 'user' as const, id: 'tester' };

let appPool: pg.Pool;
let systemPool: pg.Pool;
let ownerPool: pg.Pool;
let tenant: TenantDb;

beforeAll(async () => {
  appPool = new pg.Pool({ connectionString: inject('appUrl'), max: 3 });
  systemPool = new pg.Pool({ connectionString: inject('systemUrl'), max: 2 });
  ownerPool = new pg.Pool({ connectionString: inject('ownerUrl'), max: 1 });
  tenant = createTenantDb(appPool);
  await seedWorkspace(systemPool, A, 'Alpha');
  await seedWorkspace(systemPool, B, 'Beta');
  await systemPool.query(
    `insert into secrets (workspace_id, name, ciphertext, iv, tag, key_version, last4)
     values ($1, 'isolation', 'c', 'i', 't', 1, 'aaaa'), ($2, 'isolation', 'c', 'i', 't', 1, 'bbbb')`,
    [A, B],
  );
});

afterAll(async () => {
  await Promise.all([appPool?.end(), systemPool?.end(), ownerPool?.end()]);
});

describe('runtime roles', () => {
  it('app pool is hub_app: no superuser, no BYPASSRLS, owns nothing', async () => {
    expect(await assertConnectionRole(appPool, { bypassRls: false })).toBe('hub_app');
  });

  it('system pool is hub_system with BYPASSRLS', async () => {
    expect(await assertConnectionRole(systemPool, { bypassRls: true })).toBe('hub_system');
  });

  it('the startup guard rejects the owner DSN', async () => {
    await expect(assertConnectionRole(ownerPool, { bypassRls: false })).rejects.toThrow(/owns tables/);
  });
});

describe('cross-tenant isolation', () => {
  it('reads only the current workspace', async () => {
    const rows = await tenant.withTenant(B, (tx) => tx.select().from(workspaceSettings));
    expect(rows.map((r) => r.workspaceId)).toEqual([B]);
    const targeted = await tenant.withTenant(B, (tx) =>
      tx.select().from(workspaceSettings).where(eq(workspaceSettings.workspaceId, A)),
    );
    expect(targeted).toHaveLength(0);
  });

  it('rejects inserting a row for another workspace (42501)', async () => {
    await expectSqlState(
      tenant.withTenant(B, (tx) =>
        tx.insert(secretsTable).values({
          workspaceId: A,
          name: 'x',
          ciphertext: 'c',
          iv: 'i',
          tag: 't',
          keyVersion: 1,
          last4: '',
        }),
      ),
      '42501',
    );
  });

  it('updates and deletes of another workspace touch 0 rows', async () => {
    const updated = await tenant.withTenant(B, (tx) =>
      tx.update(secretsTable).set({ last4: 'zzzz' }).where(eq(secretsTable.workspaceId, A)).returning(),
    );
    expect(updated).toHaveLength(0);
    const deleted = await tenant.withTenant(B, (tx) =>
      tx.delete(secretsTable).where(eq(secretsTable.workspaceId, A)).returning(),
    );
    expect(deleted).toHaveLength(0);
    const { rows } = await systemPool.query(`select last4 from secrets where workspace_id = $1 and name = 'isolation'`, [A]);
    expect(rows[0]?.last4).toBe('aaaa');
  });

  it('moving a row to another workspace is rejected by WITH CHECK', async () => {
    await expectSqlState(
      tenant.withTenant(B, (tx) => tx.update(secretsTable).set({ workspaceId: A }).where(eq(secretsTable.workspaceId, B))),
      '42501',
    );
  });

  it('sees nothing outside withTenant', async () => {
    const { rows } = await appPool.query('select count(*)::int as n from workspace_settings');
    expect(rows[0]?.n).toBe(0);
  });

  it('the workspace setting does not leak to the next transaction on the same connection', async () => {
    const client = await appPool.connect();
    try {
      await client.query('begin');
      await client.query(`select set_config('app.workspace_id', $1, true)`, [A]);
      await client.query('commit');
      const { rows } = await client.query('select count(*)::int as n from workspace_settings');
      expect(rows[0]?.n).toBe(0);
    } finally {
      client.release();
    }
  });

  it('rejects a non-uuid workspace id before touching the database', async () => {
    await expect(tenant.withTenant(`${A}' or true --`, async () => 1)).rejects.toThrow(TypeError);
  });

  it('owner sees 0 rows too (FORCE RLS)', async () => {
    const { rows } = await ownerPool.query('select count(*)::int as n from workspace_settings');
    expect(rows[0]?.n).toBe(0);
  });
});

describe('secrets on the real tables', () => {
  it('stores ciphertext only and reads it back in the same workspace, not in another', async () => {
    const secrets = createSecrets(Buffer.alloc(32, 7));
    await tenant.withTenant(A, (tx) => secrets.put(tx, { workspaceId: A, name: 'llm.key', value: 'throwaway-1234', actor }));
    const raw = await systemPool.query(`select ciphertext, last4 from secrets where workspace_id = $1 and name = 'llm.key'`, [A]);
    expect(raw.rows[0]?.ciphertext).not.toContain('throwaway');
    expect(raw.rows[0]?.last4).toBe('1234');
    expect(await tenant.withTenant(A, (tx) => secrets.get(tx, { workspaceId: A, name: 'llm.key', actor }))).toBe(
      'throwaway-1234',
    );
    // Under B the row is invisible, so a read with A's id from B's context finds nothing.
    expect(await tenant.withTenant(B, (tx) => secrets.get(tx, { workspaceId: A, name: 'llm.key', actor }))).toBeNull();
    const reads = await systemPool.query(
      `select count(*)::int as n from audit_log where workspace_id = $1 and action = 'secret.read'`,
      [A],
    );
    expect(reads.rows[0]?.n).toBe(1);
  });

  it('a tenant transaction can read its own setting', async () => {
    const current = await tenant.withTenant(A, (tx) =>
      tx.execute<{ ws: string }>(sql`select current_setting('app.workspace_id', true) as ws`),
    );
    expect(current.rows[0]?.ws).toBe(A);
  });
});
