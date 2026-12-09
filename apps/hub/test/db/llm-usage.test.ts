import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { llmUsage } from '../../src/modules/llm/app/llm-usage.ts';
import { createTenantDb, type TenantDb } from '../../src/platform/db/with-tenant.ts';
import { seedWorkspace } from './helpers.ts';

const A = randomUUID();
const B = randomUUID();
let appPool: pg.Pool;
let systemPool: pg.Pool;
let tenant: TenantDb;

async function call(workspaceId: string, task: string, at: string, options: { providerId?: string; ok?: boolean } = {}) {
  await systemPool.query(
    `insert into llm_calls (workspace_id, task, provider_id, model, prompt_version, input_sha256, latency_ms, ok, created_at)
     values ($1, $2, $3, 'm', 'v1', 'x', 1, $4, $5)`,
    [workspaceId, task, options.providerId ?? null, options.ok ?? true, at],
  );
}

beforeAll(async () => {
  appPool = new pg.Pool({ connectionString: inject('appUrl'), max: 2 });
  systemPool = new pg.Pool({ connectionString: inject('systemUrl'), max: 2 });
  tenant = createTenantDb(appPool);
  await seedWorkspace(systemPool, A, 'UsageA');
  await seedWorkspace(systemPool, B, 'UsageB');
  // Asia/Ho_Chi_Minh is UTC+7: 2026-11-30T17:00Z is already 1 December there.
  await call(A, 'classify', '2026-10-31T17:30:00Z');
  await call(A, 'classify', '2026-11-30T16:59:00Z', { ok: false });
  await call(A, 'classify', '2026-11-30T17:00:00Z');
  await call(A, 'detect', '2026-11-30T17:10:00Z');
  await call(A, 'score', '2026-11-30T17:10:00Z');
  await call(A, 'draft', '2026-11-30T17:10:00Z');
  await call(A, 'suggest_industry', '2026-11-30T17:10:00Z');
  await call(A, 'test', '2026-11-30T17:10:00Z');
  await call(A, 'classify', '2026-11-30T17:10:00Z', { providerId: randomUUID() });
  await call(B, 'classify', '2026-11-30T17:10:00Z');
});

afterAll(async () => {
  await Promise.all([appPool?.end(), systemPool?.end()]);
});

describe('llmUsage', () => {
  it('counts the current month in the workspace time zone, per group, failed calls included', async () => {
    const november = await tenant.withTenant(A, (tx) => llmUsage(tx, A, 'Asia/Ho_Chi_Minh', new Date('2026-11-30T16:00:00Z')));
    expect(november).toEqual({
      classify: 2,
      lead: 0,
      countedFrom: new Date('2026-10-31T17:00:00Z'),
      resetsAt: new Date('2026-11-30T17:00:00Z'),
    });
  });

  it('reads a zone name browsers report but the database does not know (Asia/Saigon)', async () => {
    const usage = await tenant.withTenant(A, (tx) => llmUsage(tx, A, 'Asia/Saigon', new Date('2026-11-30T16:00:00Z')));
    expect(usage).toMatchObject({ classify: 2, countedFrom: new Date('2026-10-31T17:00:00Z'), resetsAt: new Date('2026-11-30T17:00:00Z') });
  });

  it('starts over at the local month boundary and skips the connection test and own providers', async () => {
    const december = await tenant.withTenant(A, (tx) => llmUsage(tx, A, 'Asia/Ho_Chi_Minh', new Date('2026-11-30T18:00:00Z')));
    // The industry suggestion counts in the classify group.
    expect(december).toMatchObject({ classify: 2, lead: 3, resetsAt: new Date('2026-12-31T17:00:00Z') });
  });

  it('counts only the named workspace', async () => {
    const usage = await tenant.withTenant(B, (tx) => llmUsage(tx, B, 'UTC', new Date('2026-11-30T18:00:00Z')));
    expect(usage).toMatchObject({ classify: 1, lead: 0 });
  });

  it('reports zero for a workspace without calls', async () => {
    const empty = randomUUID();
    await seedWorkspace(systemPool, empty, 'UsageEmpty');
    const usage = await tenant.withTenant(empty, (tx) => llmUsage(tx, empty, 'UTC', new Date('2026-11-30T18:00:00Z')));
    expect(usage).toMatchObject({ classify: 0, lead: 0, countedFrom: new Date('2026-11-01T00:00:00Z') });
  });
});
